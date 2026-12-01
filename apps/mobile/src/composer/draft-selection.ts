export interface DraftSelection { start: number; end: number }
export interface ComposerTrigger extends DraftSelection { kind: "@" | "/"; query: string }

function canStartTrigger(value: string, index: number, trigger: "@" | "/") {
  if (index === 0) return true;
  const previous = value[index - 1] ?? "";
  if (/\s|[\u3400-\u9fff]|[[({<，。！？、：；,.!?;:]/.test(previous)) return true;
  return trigger === "@" ? !/[A-Za-z0-9._-]/.test(previous) : !/[A-Za-z0-9._~:/?#@!$&'()*+,;=%-]/.test(previous);
}

export function resolveComposerTrigger(value: string, selection: DraftSelection): ComposerTrigger | null {
  if (selection.start !== selection.end) return null;
  const end = Math.max(0, Math.min(selection.start, value.length));
  const prefix = value.slice(0, end);
  const start = Math.max(prefix.lastIndexOf("@"), prefix.lastIndexOf("/"));
  const kind = value[start];
  if ((kind !== "@" && kind !== "/") || !canStartTrigger(value, start, kind)) return null;
  const query = prefix.slice(start + 1);
  if (/\s/.test(query)) return null;
  return { kind, query: query.toLowerCase(), start, end };
}

export function replaceDraftRange(value: string, selection: DraftSelection, insertion: string) {
  const start = Math.max(0, Math.min(selection.start, value.length));
  const end = Math.max(start, Math.min(selection.end, value.length));
  return { text: value.slice(0, start) + insertion + value.slice(end), caret: start + insertion.length };
}

export function followDraftEdit(previous: string, next: string, selection: DraftSelection): DraftSelection {
  const before = previous.slice(0, selection.start);
  const after = previous.slice(selection.end);
  if (next.length >= before.length + after.length && next.startsWith(before) && next.endsWith(after)) {
    const caret = next.length - after.length;
    return { start: caret, end: caret };
  }
  let start = 0;
  while (start < next.length && start < previous.length && next[start] === previous[start]) start++;
  let suffix = 0;
  while (suffix < next.length - start && suffix < previous.length - start
    && next[next.length - suffix - 1] === previous[previous.length - suffix - 1]) suffix++;
  const caret = next.length - suffix;
  return { start: caret, end: caret };
}
