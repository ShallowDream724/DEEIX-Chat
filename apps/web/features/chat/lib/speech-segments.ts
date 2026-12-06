import { Lexer } from "marked";
import { graphemeSegments } from "unicode-segmenter/grapheme";
import { isSpeechSourceHeading, normalizeSpeechContent } from "./speech-text";

export type SpeechSegmentLimits = { maxWeightedCharacters?: number; maxTextBytes?: number };
const maxReplyWeight = 100_000;
const maxReplyBytes = 256 * 1024;
// After the opening sentence, give the synthesizer several sentences of context.
const liveBatchWeight = 160;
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

export function splitNormalizedSpeech(text: string, limits: SpeechSegmentLimits = {}) {
  const total = size(text);
  if (total.weight > maxReplyWeight || total.bytes > maxReplyBytes) throw new Error("tooLong");
  const maxWeight = cap(limits.maxWeightedCharacters, 1800);
  const maxBytes = cap(limits.maxTextBytes, 65536);
  if (total.weight <= maxWeight && total.bytes <= maxBytes) return text.trim() ? [text] : [];
  const nearWeight = Math.max(1, Math.floor(maxWeight * 2 / 3));
  const nearBytes = Math.max(1, Math.floor(maxBytes * 2 / 3));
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
  };
  for (const { segment } of clusters) {
    const next = size(segment);
    if (next.weight > maxWeight || next.bytes > maxBytes) throw new Error("tooLong");
    while (weight > 0 && (weight + next.weight > maxWeight || bytes + next.bytes > maxBytes)) {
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
    if (sentence && (weight >= nearWeight || bytes >= nearBytes)) {
      emit(offset);
      weight = bytes = 0;
      consumed = window.length;
    }
  }
  emit(offset);
  return parts;
}

// Plain prose can start speaking inside an open paragraph. Stop scanning at
// Markdown syntax: links, formulas, etc. need the normal block projection.
function plainProseEnd(raw: string) {
  const leading = /^(?:[ \t]*\n)* {0,3}/u.exec(raw)![0].length;
  const line = raw.slice(leading);
  if (!/^[“「『"'(（]?[\p{L}\p{N}]/u.test(line) || /^\d+[.)](?:\s|$)/u.test(line)) return 0;
  const special = line.search(/[\n\t`*_~$<>\\[\]{}|【]|https?:\/\/|www\./iu);
  const plain = special < 0 ? line : line.slice(0, special);
  let end = 0;
  // ASCII periods need a following space so streamed decimals and hostnames
  // stay intact. Keep closing quotes with the sentence.
  for (const boundary of plain.matchAll(/(?:[。！？]+|[!?]+(?!\[)|\.+(?=\s))[”’」』）》"']*/gu)) {
    if (boundary[0] === "!" && line[boundary.index + 1] === "[") continue;
    end = boundary.index + boundary[0].length;
  }
  if (!end && plain.length >= liveBatchWeight / 2) {
    // Long sentences can start at a substantial clause, never at "好的，".
    const clause = /^.*[，；、,;](?!\d)/u.exec(plain);
    if (clause && size(clause[0]).weight >= liveBatchWeight) end = clause[0].length;
  }
  return end ? leading + end : 0;
}

function liveSpeechEnd(markdown: string) {
  if (!markdown.includes("\n")) return plainProseEnd(markdown);
  const tokens = Lexer.lex(markdown, { gfm: true });
  let stableEnd = 0;
  let offset = 0;
  let previousWasHeading = false;
  let hasBlock = false;
  let mathEnd: string | undefined;
  for (const token of tokens) {
    const start = offset;
    offset += token.raw.length;
    if (token.type === "space") continue;
    const sourceHeading = isSpeechSourceHeading(token.raw.trimEnd().split("\n", 1)[0]);
    const heading = token.type === "heading" || sourceHeading;
    // A heading belongs with its following block, including a trailing source list.
    if (hasBlock && !mathEnd && !previousWasHeading) stableEnd = start;
    if (sourceHeading && !mathEnd) return stableEnd;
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
  return stableEnd + plainProseEnd(markdown.slice(stableEnd));
}

export type ReplySpeechSnapshot = { markdown: string; done: boolean; turn: number };

/** One cursor for a playback. Feed snapshots in order, including turn changes. */
export function createSpeechSegmenter(limits: SpeechSegmentLimits = {}) {
  let turn = -1;
  let rawEnd = 0;
  let projection = "";
  let started = false;
  let replyWeight = 0;
  let replyBytes = 0;
  let checked = "";

  return ({ markdown: raw, done, turn: nextTurn }: ReplySpeechSnapshot) => {
    if (nextTurn !== turn) {
      turn = nextTurn;
      rawEnd = 0;
      projection = checked = "";
      started = false;
    }
    const markdown = raw.replace(/\r\n?/g, "\n");
    const changed = markdown.startsWith(checked) ? markdown.slice(Math.max(0, checked.length - 1)) : markdown;
    checked = markdown;
    if (!done && !/[\n。！？.!?，；、,;]/u.test(changed)) return [];
    const end = done ? markdown.length : rawEnd + liveSpeechEnd(markdown.slice(rawEnd));
    if (end <= rawEnd) return [];
    const spoken = normalizeSpeechContent(markdown.slice(0, end));
    // Later definitions can change previously spoken Markdown. In that case
    // only the new raw suffix belongs to this playback.
    const fresh = spoken.startsWith(projection) ? spoken.slice(projection.length) : normalizeSpeechContent(markdown.slice(rawEnd, end));
    const added = size(fresh);
    if (!done && started && added.weight < Math.min(liveBatchWeight, cap(limits.maxWeightedCharacters, 1800)) &&
        added.bytes < cap(limits.maxTextBytes, 65536)) return [];
    rawEnd = end;
    projection = spoken;
    replyWeight += added.weight;
    replyBytes += added.bytes;
    if (replyWeight > maxReplyWeight || replyBytes > maxReplyBytes) throw new Error("tooLong");
    const parts = splitNormalizedSpeech(fresh.trim(), limits);
    started ||= parts.length > 0;
    return parts;
  };
}
