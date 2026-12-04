type EventKind = { stage?: string; phase?: string; eventType?: string };
type ReplyEvent = EventKind & { seq: number; contentMarkdown: string };
type Interval = { startedAt?: string; endedAt?: string };
type TraceInterval = Interval & { roundID?: string; parentEventID?: string };

export function isAssistantTextEvent(event: EventKind) {
  return event.stage === "assistant_text" || event.eventType === "assistant_text" || event.phase === "assistant_text";
}

export function agentTraceEventKind(event: EventKind): "think" | "tool" | undefined {
  if (event.stage === "think" || event.phase === "upstream_think" || event.eventType === "think") return "think";
  if (event.stage === "tool" || event.phase === "tools" || event.eventType === "tool") return "tool";
}

export function visibleAgentTraceEvents<T extends EventKind>(events: readonly T[], streaming: boolean) {
  return events.filter(event => agentTraceEventKind(event) || (!streaming && isAssistantTextEvent(event)));
}

export function isAgentTraceActive({ messageStreaming, hasActiveStep, autoCollapseReady }: {
  messageStreaming: boolean; hasActiveStep: boolean; autoCollapseReady: boolean;
}) {
  return messageStreaming && (hasActiveStep || !autoCollapseReady);
}

export function timelineDurationMS(intervals: Iterable<Interval>) {
  let first = Infinity;
  let last = -Infinity;
  for (const interval of intervals) {
    const start = Date.parse(interval.startedAt ?? "");
    const end = Date.parse(interval.endedAt ?? "");
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined;
    first = Math.min(first, start);
    last = Math.max(last, end);
  }
  return last > first ? last - first : undefined;
}

export function agentTraceDurationMS(events: readonly (EventKind & TraceInterval)[], thinking?: TraceInterval, tools?: TraceInterval) {
  const intervals = events.filter(event => agentTraceEventKind(event));
  function includeAggregate(block: TraceInterval | undefined, kind: "think" | "tool") {
    if (!block) return;
    const represented = intervals.some(event => {
      if (agentTraceEventKind(event) !== kind) return false;
      if (block.roundID) return event.roundID === block.roundID;
      return Boolean((block.startedAt && event.startedAt === block.startedAt) ||
        (block.parentEventID && event.parentEventID === block.parentEventID));
    });
    if (!represented) intervals.push(block);
  }
  includeAggregate(thinking, "think");
  includeAggregate(tools, "tool");
  return timelineDurationMS(intervals);
}

/** The saved content and generated attachments follow the ordered trace. Older records may only have aggregate trace blocks. */
export function splitReplyProcess({ status, hasProcess, events, content, hasAttachments }: {
  status: string; hasProcess: boolean; events?: readonly ReplyEvent[]; content: string; hasAttachments: boolean;
}) {
  if (status !== "success" || !hasProcess) return undefined;
  let lastProcessSeq = -1;
  for (const event of events ?? []) {
    if (agentTraceEventKind(event)) lastProcessSeq = Math.max(lastProcessSeq, event.seq);
  }
  const trailing = events?.filter(event => event.seq > lastProcessSeq && isAssistantTextEvent(event) && event.contentMarkdown.trim());
  const finalText = trailing?.length
    ? [...trailing.sort((a, b) => a.seq - b.seq).map(event => event.contentMarkdown), content].filter(Boolean).join("\n\n")
    : content;
  if (!hasAttachments && !finalText.trim()) return undefined;
  return { lastProcessSeq, finalText };
}

export function formatReplyProcessDuration(milliseconds?: number) {
  if (milliseconds === undefined || !Number.isFinite(milliseconds) || milliseconds <= 0) return "处理过程";
  const seconds = Math.floor(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days) return `用时 ${days}d ${hours % 24}h`;
  if (hours) return `用时 ${hours}h ${minutes % 60}m`;
  if (minutes) return `用时 ${minutes}m ${seconds % 60}s`;
  return `用时 ${seconds}s`;
}
