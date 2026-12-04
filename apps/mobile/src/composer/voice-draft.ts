import { replaceDraftRange, type DraftSelection } from "./draft-selection";

export interface VoiceInsertion {
  base: string;
  range: DraftSelection;
}

export interface ReleasedVoiceDraft {
  text: string;
  words: string;
  selection: DraftSelection;
}

export function insertVoiceText({ base, range }: VoiceInsertion, words: string) {
  if (!words) return { text: base, caret: range.end };
  const newParagraph = range.start === range.end && range.end === base.length && base.length > 0 && !/\s$/.test(base);
  return replaceDraftRange(base, range, (newParagraph ? "\n" : "") + words);
}

export function reviseVoiceText(insertion: VoiceInsertion, released: ReleasedVoiceDraft, words: string, current: DraftSelection) {
  const final = insertVoiceText(insertion, words);
  const start = Math.max(0, Math.min(insertion.range.start, insertion.base.length));
  const end = Math.max(start, Math.min(insertion.range.end, insertion.base.length));
  const newEnd = words ? final.caret : end;
  const draft = { text: final.text, words, selection: { start: words ? newEnd : start, end: newEnd } };
  if (current.start === released.selection.start && current.end === released.selection.end) {
    return { draft, selection: draft.selection };
  }
  const previousEnd = released.words ? released.selection.end : end;
  const move = (offset: number) => {
    if (offset >= previousEnd) return offset + newEnd - previousEnd;
    return offset <= start ? offset : Math.min(offset, newEnd);
  };
  return { draft, selection: { start: move(current.start), end: move(current.end) } };
}
