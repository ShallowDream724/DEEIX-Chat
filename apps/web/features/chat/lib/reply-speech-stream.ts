import { createSpeechSegmenter, type ReplySpeechSnapshot, type SpeechSegmentLimits } from "./speech-segments";

type ToolEvent = { eventID?: string; roundID?: string; eventType?: string; phase?: string; stage?: string; status?: string };
type ProcessUpdate = { block?: ToolEvent; trace?: { events?: ToolEvent[] } | null };

export function createReplySpeechStream(id: string) {
  let markdown = "";
  let done = false;
  let hasText = false;
  let finalText: string | undefined;
  let completedPlan: { limits: string; parts: string[] } | undefined;
  let discarded = false;
  let stopRequested = false;
  let hasExplicitBoundaries = false;
  const turnEnds: number[] = [];
  const legacyRounds = new Set<string>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const getTurn = (turn: number): ReplySpeechSnapshot => {
    const end = turnEnds[turn];
    return { markdown: markdown.slice(turnEnds[turn - 1] ?? 0, end), done: done || end !== undefined && end <= markdown.length, turn };
  };
  const addBoundary = (offset: number) => {
    if (offset <= (turnEnds.at(-1) ?? 0)) return;
    turnEnds.push(offset);
    changed();
  };
  const toolStarted = (textOffset?: number) => {
    if (done) return;
    if (textOffset !== undefined && Number.isSafeInteger(textOffset) && textOffset >= 0) {
      hasExplicitBoundaries = true;
      addBoundary(textOffset);
    } else {
      addBoundary(markdown.length);
    }
  };
  const finish = (content?: string) => {
    if (done) return;
    finalText = content;
    // A retained turn marker can arrive before its text checkpoint. When only
    // the terminal reply is available, finish the text we have at that boundary.
    if ((turnEnds.at(-1) ?? 0) > markdown.length) {
      while ((turnEnds.at(-1) ?? 0) > markdown.length) turnEnds.pop();
      if (markdown.length > (turnEnds.at(-1) ?? 0)) turnEnds.push(markdown.length);
    }
    if (content !== undefined) {
      const answerOffset = turnEnds.at(-1) ?? 0;
      // Older servers can stream a preamble without sending a boundary. Keep a
      // complete answer already present as the suffix of that visible text.
      if (answerOffset || !content || !markdown.endsWith(content)) {
        markdown = markdown.slice(0, answerOffset) + content;
      }
      hasText = Boolean(markdown.trim());
    }
    done = true;
    changed();
  };
  const discard = () => {
    if (discarded) return;
    discarded = true;
    completedPlan = undefined;
    markdown = "";
    hasText = false;
    done = true;
    changed();
  };
  return {
    id,
    get snapshot() { return { ...getTurn(turnEnds.length), done }; },
    get hasText() { return hasText; },
    get discarded() { return discarded; },
    matchesText(text: string) { return !discarded && done && text === (finalText ?? getTurn(turnEnds.length).markdown); },
    getTurn,
    getSavedReply(): ReplySpeechSnapshot {
      return { ...getTurn(turnEnds.length), markdown: finalText ?? getTurn(turnEnds.length).markdown };
    },
    readPlan(limits: string) { return completedPlan?.limits === limits ? completedPlan.parts : undefined; },
    savePlan(limits: string, parts: string[]) {
      if (!turnEnds.length && (finalText === undefined || finalText === markdown)) completedPlan = { limits, parts };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    append(delta: string) {
      if (done || !delta) return;
      markdown += delta;
      hasText ||= Boolean(delta.trim());
      changed();
    },
    replace(fullText: string) {
      if (done || markdown.startsWith(fullText)) return;
      markdown = fullText;
      hasText = Boolean(markdown.trim());
      changed();
    },
    toolStarted,
    process({ block, trace }: ProcessUpdate) {
      // Old servers signalled a live tool round through their trace block.
      // Completed trace snapshots can describe tools from much earlier.
      if (hasExplicitBoundaries || done) return;
      const event = block ?? trace?.events?.at(-1);
      if (!event || event.status !== "streaming" || !(event.stage === "tool" || event.phase === "tools" || event.eventType === "tool")) return;
      const key = event.roundID || event.eventID;
      if (!key || legacyRounds.has(key)) return;
      legacyRounds.add(key);
      toolStarted();
    },
    requestStop() { stopRequested = true; },
    settle(content?: string, stopped = stopRequested) {
      if (done) return;
      if (content !== undefined || stopped) finish(content);
      else discard();
    },
    finish,
    discard,
  };
}

export type ReplySpeechStream = ReturnType<typeof createReplySpeechStream>;

const recent = new Map<string, ReplySpeechStream>();
export function registerReplySpeechStream(id: string) {
  const source = createReplySpeechStream(id);
  recent.set(id, source);
  if (recent.size > 16) recent.delete(recent.keys().next().value!);
  return source;
}
export function findReplySpeechStream(id: string) { return recent.get(id); }

/** A single playback reads the head while at most one more segment is available to prefetch. */
export function createSpeechSegmentQueue(source: ReplySpeechStream, limits: SpeechSegmentLimits, signal: AbortSignal, onDiscard?: () => void, includePreambles = !source.snapshot.done) {
  const segment = createSpeechSegmenter(limits);
  const planKey = JSON.stringify([limits.maxWeightedCharacters, limits.maxTextBytes]);
  const replay = source.readPlan(planKey);
  const pending: string[] = replay?.slice() ?? [];
  const plan: string[] = [];
  let turn = 0;
  let error: unknown;
  let wake: (() => void) | undefined;
  let prefetch: (() => void) | undefined;
  const changed = () => {
    if (source.discarded) {
      pending.length = 0;
      wake?.();
      onDiscard?.();
      return;
    }
    try {
      if (includePreambles) {
        while (turn <= source.snapshot.turn) {
          const snapshot = source.getTurn(turn);
          const parts = segment(snapshot);
          pending.push(...parts);
          plan.push(...parts);
          if (!snapshot.done) break;
          turn++;
        }
      } else {
        const parts = segment(source.getSavedReply());
        pending.push(...parts);
        plan.push(...parts);
      }
      if (source.snapshot.done) source.savePlan(planKey, plan);
    } catch (failure) { error = failure; }
    wake?.();
    if (!error && !signal.aborted) prefetch?.();
  };
  const unsubscribe = source.subscribe(changed);
  const dispose = () => { unsubscribe(); wake?.(); signal.removeEventListener("abort", dispose); };
  signal.addEventListener("abort", dispose, { once: true });
  if (signal.aborted) dispose();
  else if (!replay) changed();
  return {
    peek: () => pending[0],
    onAvailable(listener: () => void) { prefetch = listener; listener(); },
    async next() {
      while (!pending.length && !source.snapshot.done && !error && !signal.aborted) {
        await new Promise<void>((resolve) => { wake = resolve; });
        wake = undefined;
      }
      if (error) throw error;
      return signal.aborted ? undefined : pending.shift();
    },
    dispose,
  };
}
