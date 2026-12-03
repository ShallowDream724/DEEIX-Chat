import { replaceDraftRange, type DraftSelection } from "./draft-selection";

export interface VoiceInsertion {
  base: string;
  range: DraftSelection;
}

export function insertVoiceText({ base, range }: VoiceInsertion, words: string) {
  if (!words) return { text: base, caret: range.end };
  const newParagraph = range.start === range.end && range.end === base.length && base.length > 0 && !/\s$/.test(base);
  return replaceDraftRange(base, range, (newParagraph ? "\n" : "") + words);
}
