type EventKind = { stage?: string; phase?: string; eventType?: string };
type ReplyEvent = EventKind & { seq: number; contentMarkdown: string };

export function isAssistantTextEvent(event: EventKind) {
  return event.stage === "assistant_text" || event.eventType === "assistant_text" || event.phase === "assistant_text";
}

/** The saved content and generated attachments follow the ordered trace. Older records may only have aggregate trace blocks. */
export function splitReplyProcess({ status, hasProcess, events, content, hasAttachments }: {
  status: string; hasProcess: boolean; events?: readonly ReplyEvent[]; content: string; hasAttachments: boolean;
}) {
  if (status !== "success" || !hasProcess) return undefined;
  let lastProcessSeq = -1;
  for (const event of events ?? []) {
    if (!isAssistantTextEvent(event)) lastProcessSeq = Math.max(lastProcessSeq, event.seq);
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
