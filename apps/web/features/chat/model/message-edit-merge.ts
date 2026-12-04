type EditableMessage = { content: string; editedAt?: string | null };

function fractionalSeconds(timestamp: string): string {
  return (timestamp.match(/\.(\d{1,9})(?:Z|[+-]\d{2}:\d{2})$/)?.[1] ?? "").padEnd(9, "0");
}

export function preserveMessageEdit<T extends EditableMessage>(incoming: T, current: T | undefined): T {
  if (!current?.editedAt) return incoming;
  const currentTime = Date.parse(current.editedAt);
  if (!Number.isFinite(currentTime)) return incoming;
  const incomingEdit = incoming.editedAt;
  const incomingTime = incomingEdit ? Date.parse(incomingEdit) : Number.NaN;
  if (!Number.isFinite(incomingTime) || currentTime > incomingTime
    || (currentTime === incomingTime && incomingEdit && fractionalSeconds(current.editedAt) > fractionalSeconds(incomingEdit))) {
    return { ...incoming, content: current.content, editedAt: current.editedAt };
  }
  return incoming;
}
