import { Lexer } from "marked";
import { graphemeSegments } from "unicode-segmenter/grapheme";
import { isSpeechSourceHeading, normalizeSpeechContent } from "./speech-text";

export type SpeechSegmentLimits = { maxWeightedCharacters?: number; maxTextBytes?: number };
const maxReplyWeight = 100_000;
const maxReplyBytes = 256 * 1024;
const preambleWeight = 80;
const han = /\p{Script=Han}/u;
const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : undefined;
const words = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : undefined;

function size(text: string) {
  let weight = 0;
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    weight += han.test(character) ? 2 : 1;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
  }
  return { weight, bytes };
}

function cap(value: number | undefined, fallback: number) {
  return value && Number.isFinite(value) && value >= 1 ? Math.min(Math.floor(value), fallback) : fallback;
}

export function splitNormalizedSpeech(text: string, limits: SpeechSegmentLimits = {}, first = true) {
  const total = size(text);
  if (total.weight > maxReplyWeight || total.bytes > maxReplyBytes) throw new Error("tooLong");
  const maxWeight = cap(limits.maxWeightedCharacters, 1800);
  const maxBytes = cap(limits.maxTextBytes, 65536);
  const nearWeight = Math.max(1, Math.floor(maxWeight * 2 / 3));
  const nearBytes = Math.max(1, Math.floor(maxBytes * 2 / 3));
  const firstWeight = first && !/[。！？.!?，、；：,;:]/u.test(text.slice(0, maxWeight)) ? Math.min(160, maxWeight) : maxWeight;
  const parts: string[] = [];
  const wordEnds = new Set(words ? Array.from(words.segment(text), ({ index, segment }) => index + segment.length) : []);
  const numberTokens = Array.from(text.matchAll(/[vV]?\p{N}+(?:[.,]\p{N}+)+/gu), ({ index, 0: token }) => ({ start: index, end: index + token.length }));
  const clusters = graphemes?.segment(text) ?? graphemeSegments(text);
  const window: { end: number; weight: number; bytes: number; boundary: boolean; numericStart: boolean }[] = [];
  let numberIndex = 0;
  let start = 0;
  let offset = 0;
  let weight = 0;
  let bytes = 0;
  let consumed = 0;
  const emit = (end: number) => {
    if (text.slice(start, end).trim()) parts.push(text.slice(start, end));
    start = end;
    first = false;
  };
  for (const { segment } of clusters) {
    const next = size(segment);
    if (next.weight > maxWeight || next.bytes > maxBytes) throw new Error("tooLong");
    while (weight > 0 && (weight + next.weight > (first ? firstWeight : maxWeight) || bytes + next.bytes > maxBytes)) {
      let cut = window.length - 1;
      const last = window[cut];
      const number = numberTokens[numberIndex];
      const withinNumber = number && number.start < last.end && last.end < number.end;
      for (let candidate = cut; candidate >= consumed; candidate--) {
        const boundary = window[candidate];
        if ((withinNumber && boundary.numericStart) || boundary.boundary && last.weight - boundary.weight <= 12) { cut = candidate; break; }
        if (!withinNumber && last.weight - boundary.weight > 12) break;
      }
      const entry = window[cut];
      emit(entry.end);
      weight -= entry.weight - (window[consumed - 1]?.weight ?? 0);
      bytes -= entry.bytes - (window[consumed - 1]?.bytes ?? 0);
      consumed = cut + 1;
    }
    weight += next.weight;
    bytes += next.bytes;
    offset += segment.length;
    while (numberIndex < numberTokens.length && numberTokens[numberIndex].end <= offset) numberIndex++;
    const number = numberTokens[numberIndex];
    const inNumber = number && number.start < offset;
    const sentence = !inNumber && /[。！？.!?]/u.test(segment) && (!segment.includes(".") || !/[\p{L}\p{N}]/u.test(text[offset] ?? ""));
    const clause = !inNumber && /[，、；：,;:]/u.test(segment);
    const previous = window.at(-1);
    window.push({ end: offset, weight: (previous?.weight ?? 0) + next.weight, bytes: (previous?.bytes ?? 0) + next.bytes, boundary: !inNumber && (wordEnds.has(offset) || /\s/u.test(segment) || number?.start === offset || sentence || clause), numericStart: number?.start === offset });
    if (first && (sentence || clause) || sentence && (weight >= nearWeight || bytes >= nearBytes)) {
      emit(offset);
      weight = bytes = 0;
      consumed = window.length;
    }
  }
  emit(offset);
  return parts;
}

function stableMarkdownEnds(markdown: string) {
  const tokens = Lexer.lex(markdown, { gfm: true });
  const ends: number[] = [];
  let offset = 0;
  let previousWasHeading = false;
  let hasBlock = false;
  let mathEnd: string | undefined;
  for (const token of tokens) {
    const start = offset;
    offset += token.raw.length;
    if (token.type === "space") continue;
    const heading = token.type === "heading" || token.type === "paragraph" && isSpeechSourceHeading(token.raw.trimEnd());
    // A heading belongs with its following block, including a trailing source list.
    if (hasBlock && !mathEnd && !previousWasHeading) ends.push(start);
    if (token.type !== "code" && token.type !== "html") {
      for (const [, delimiter, rest] of token.raw.matchAll(/^ {0,3}(\$\$|\\\[|\\\])([^\n]*)/gm)) {
        if (mathEnd === delimiter) mathEnd = undefined;
        else if (!mathEnd && delimiter !== "\\]") {
          const close = delimiter === "$$" ? "$$" : "\\]";
          if (!rest.includes(close)) mathEnd = close;
        }
      }
    }
    hasBlock = true;
    previousWasHeading = heading;
  }
  return ends;
}

export type ReplySpeechSnapshot = { markdown: string; done: boolean; turn: number };

/** One cursor for a playback. Feed snapshots in order, including turn changes. */
export function createSpeechSegmenter(limits: SpeechSegmentLimits = {}) {
  let turn = -1;
  let rawEnd = 0;
  let projection = "";
  let started = false;
  let gateOpen = false;
  let replyWeight = 0;
  let replyBytes = 0;
  let checked = "";
  let boundaries: number[] = [];

  return ({ markdown: raw, done, turn: nextTurn }: ReplySpeechSnapshot) => {
    if (nextTurn !== turn) {
      turn = nextTurn;
      rawEnd = 0;
      boundaries = [];
      projection = checked = "";
      started = gateOpen = false;
    }
    const markdown = raw.replace(/\r\n?/g, "\n");
    if (done || !markdown.startsWith(checked) || /\n/.test(markdown.slice(checked.length)) || /\n[^\n]{0,12}$/.test(checked)) {
      boundaries = stableMarkdownEnds(markdown.slice(rawEnd)).map((offset) => offset + rawEnd);
      if (done && markdown.length > rawEnd) boundaries.push(markdown.length);
    }
    checked = markdown;
    if (!boundaries.length) return [];
    if (!gateOpen && !done && size(markdown).weight >= preambleWeight) {
      gateOpen = size(normalizeSpeechContent(markdown)).weight >= preambleWeight;
    }
    if (!gateOpen && !done) return [];
    const parts: string[] = [];
    // Apply identical boundaries to bursts and settled history so their text
    // retains the same synthesis identities as a slowly streamed reply.
    for (const end of boundaries) {
      const spoken = normalizeSpeechContent(markdown.slice(0, end));
      // Later reference definitions can revise an earlier projection. Keep the
      // released audio and project only the new raw blocks in that case.
      const fresh = spoken.startsWith(projection) ? spoken.slice(projection.length) : normalizeSpeechContent(markdown.slice(rawEnd, end));
      rawEnd = end;
      projection = spoken;
      const sizeOfFresh = size(fresh);
      replyWeight += sizeOfFresh.weight;
      replyBytes += sizeOfFresh.bytes;
      if (replyWeight > maxReplyWeight || replyBytes > maxReplyBytes) throw new Error("tooLong");
      parts.push(...splitNormalizedSpeech(fresh.trim(), limits, !started));
      started ||= parts.length > 0;
    }
    boundaries = [];
    return parts;
  };
}
