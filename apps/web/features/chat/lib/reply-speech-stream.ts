import { createSpeechSegmenter, type ReplySpeechSnapshot, type SpeechSegmentLimits } from "./speech-segments";

type ToolEvent = { eventID?: string; roundID?: string; eventType?: string; phase?: string; stage?: string; type?: string };
type ProcessUpdate = { block?: ToolEvent; trace?: { events?: ToolEvent[] } | null };

export function createReplySpeechStream(id: string) {
  let snapshot: ReplySpeechSnapshot = { markdown: "", done: false, turn: 0 };
  let finalText: string | undefined;
  let completedPlan: { limits: string; parts: string[] } | undefined;
  let discarded = false;
  let stopRequested = false;
  let precedingText = "";
  const tools = new Set<string>();
  const listeners = new Set<() => void>();
  const update = (next: ReplySpeechSnapshot) => {
    if (snapshot.done) return;
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const toolStarted = () => {
    precedingText += snapshot.markdown;
    update({ markdown: "", done: false, turn: snapshot.turn + 1 });
  };
  const finish = (content?: string) => {
    if (snapshot.done) return;
    finalText = content;
    update({ ...snapshot, markdown: content ?? snapshot.markdown, done: true });
  };
  const discard = () => {
    if (discarded) return;
    discarded = true;
    completedPlan = undefined;
    snapshot = { ...snapshot, markdown: "", done: true };
    for (const listener of listeners) listener();
  };
  return {
    id,
    get snapshot() { return snapshot; },
    get discarded() { return discarded; },
    matchesText(text: string) { return !discarded && snapshot.done && text === (finalText ?? snapshot.markdown); },
    readPlan(limits: string) { return completedPlan?.limits === limits ? completedPlan.parts : undefined; },
    savePlan(limits: string, parts: string[]) {
      // A live playback may have queued text from earlier tool turns. Replay
      // projects the saved reply instead of reusing that playback's plan.
      if (snapshot.turn === 0) completedPlan = { limits, parts };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    append(delta: string) {
      update({ ...snapshot, markdown: snapshot.markdown + delta });
    },
    replace(fullText: string) {
      if (fullText.startsWith(precedingText)) update({ ...snapshot, markdown: fullText.slice(precedingText.length) });
    },
    toolStarted,
    process({ block, trace }: ProcessUpdate) {
      const events = trace?.events?.filter((event) => event.stage === "tool" || event.phase === "tools" || event.eventType === "tool") ?? [];
      if (!events.length && block && (block.stage === "tool" || block.type === "tools")) events.push(block);
      let started = false;
      for (const event of events) {
        const key = event.roundID || event.eventID;
        if (!key || tools.has(key)) continue;
        tools.add(key);
        started = true;
      }
      if (started) toolStarted();
    },
    requestStop() { stopRequested = true; },
    settle(content?: string, stopped = stopRequested) {
      if (snapshot.done) return;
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
export function createSpeechSegmentQueue(source: ReplySpeechStream, limits: SpeechSegmentLimits, signal: AbortSignal, onDiscard?: () => void) {
  const segment = createSpeechSegmenter(limits);
  const planKey = JSON.stringify([limits.maxWeightedCharacters, limits.maxTextBytes]);
  const replay = source.readPlan(planKey);
  const pending: string[] = replay?.slice() ?? [];
  const plan: string[] = [];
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
      const parts = segment(source.snapshot);
      pending.push(...parts);
      plan.push(...parts);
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
