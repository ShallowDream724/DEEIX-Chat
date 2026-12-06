import { normalizeSpeechFormula, normalizeSpeechFormulaProse } from "./speech-formula";

const CODE_NOTICE = "这里是一段代码。";
const DIAGRAM_NOTICE = "这里有一张图示。";
const FORMULA_NOTICE = "这里有一条公式。";
// Bare URLs are ASCII: a URL written into Chinese prose ends at the first
// fullwidth character, so （参见 https://a.test）后仍有效 keeps its words. No
// `i` flag here: under /iu, s and k fold to ſ and K and would count as
// non-ASCII.
const SPEECH_URL = /\b(?:[hH][tT][tT][pP][sS]?:\/\/|[wW]{3}\.)[^\s<>"'`[\]\P{ASCII}]+/gu;
// Each code span becomes one supplementary private-use character (planes
// 15–16) that no other pass rewrites, and is restored at the end. The last
// code point marks a removed URL, so only brackets that URL removal emptied are
// dropped and f() or an empty tuple () stays.
const SPEECH_CODE_BASE = 0xf0000;
const SPEECH_CODE_LIMIT = 0x1ffff;
const SPEECH_URL_MARK = String.fromCodePoint(0x10ffff);
const SPEECH_CODE_PLACEHOLDER = new RegExp(`[${String.fromCodePoint(SPEECH_CODE_BASE)}-${SPEECH_URL_MARK}]`, "gu");
const SPEECH_EMPTIED_BRACKETS = new RegExp(`[(（]\\s*${SPEECH_URL_MARK}\\s*[)）]`, "gu");
// A URL in running prose is announced, not read; runs of links collapse into one.
const SPEECH_URL_PLACEHOLDER = "链接";
const SPEECH_REPEATED_URLS = /链接(?:\s*[,，、]?\s*链接)+/gu;
// Emoji have no useful spoken form and providers split them into odd fragments.
// Keycap digits keep their digit once the keycap marks are gone.
const SPEECH_EMOJI = /[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}]|\u200d|\ufe0f|\u20e3/gu;
// CommonMark autolinks, including non-ASCII hosts such as <https://例子.中国>.
const SPEECH_AUTOLINK = /<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>/g;
// Fish S3 control syntax has no spoken form. It is removed last, so it cannot
// arrive from code spans or form only after emphasis markers are removed.
const SPEECH_PROVIDER_CONTROLS = /<\|(?:speaker:\d{1,3}|phoneme_start|phoneme_end)\|>|<\/?(?:emphasis|forceful|stress|slow|fast|soft|whisper)\s*>/giu;
// Inline source markers emitted by search-capable models and gateways: xAI
// [[1]](url), numeric links [1](url), [citation:3], OpenAI 【3†source】 and raw
// cite-turn tokens, footnote references, and Chat01's placeholder for an
// unmapped source. URLs are already blanked when these run.
const SPEECH_CITATION_MARKERS = [
  /\[\[\d{1,3}\]\]\((?:[^()\n]|\([^()\n]*\))*\)/gu,
  /(?<![\w\]])[ \t]?\[[1-9]\d{0,2}\]\((?:[^()\n]|\([^()\n]*\))*\)/gu,
  /\[citation:\s*\d{1,3}(?:\s*[,，]\s*\d{1,3})*\]/giu,
  /【\d{1,3}(?::\d{1,3})?†[^】\n]{0,80}】/gu,
  /[\u{E200}-\u{E2FF}]?cite(?:[\u{E200}-\u{E2FF}]?turn\d+[a-z]+\d+)+[\u{E200}-\u{E2FF}]?/gu,
  /\[\^[^\]\s]{1,64}\]/gu,
  /\[来源未提供链接\]/gu,
];
// Bare numeric brackets are only citations by position. After CJK prose or
// sentence punctuation, possibly closing an emphasis span, single numbers
// ([1], [2][3]) qualify; lists and ranges ([1, 2], [1-3]) qualify only when
// the reply also has such a citation, so a lone array stays. Citations never
// start at 0 and never follow an ordinal or a word naming a value, keeping
// [0, 1], 第[12]条, 区间[1,2] and 数组[1]. After a word and a space, only single
// numbers that end a clause qualify, leaving indexes like A[1] and arrays such
// as "= [1]" readable.
const SPEECH_CITATION_CLOSER = String.raw`(?:\*{1,3}|_{1,3}|~~)?`;
const SPEECH_CITATION_NUMBER = String.raw`[1-9]\d{0,2}`;
const SPEECH_CITATION_VALUE = `(?<!(?:第|区间|范围|数组|列表|矩阵|向量|坐标|集合|元组|下标|索引|是|于|取)${SPEECH_CITATION_CLOSER})`;
const SPEECH_CITATION_AFTER = String.raw`(?<=[\p{Script=Han}\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\u201d\u2019.,;:!?]${SPEECH_CITATION_CLOSER})${SPEECH_CITATION_VALUE}`;
const SPEECH_SINGLE_CITATIONS = new RegExp(`${SPEECH_CITATION_AFTER}(?:\\[${SPEECH_CITATION_NUMBER}\\])+`, "gu");
const SPEECH_LIST_CITATIONS = new RegExp(`${SPEECH_CITATION_AFTER}(?:\\[${SPEECH_CITATION_NUMBER}(?:\\s*[-–,，、]\\s*${SPEECH_CITATION_NUMBER})*\\])+`, "gu");
const SPEECH_SPACED_CITATIONS = new RegExp(String.raw`(?<=[\p{L}\p{N}]${SPEECH_CITATION_CLOSER})[ \t](?:\[${SPEECH_CITATION_NUMBER}\])+(?=$|[\s\p{P}])`, "gmu");
const SPEECH_SOURCE_HEADING = /^ {0,3}(?:#{1,6}[ \t]+)?(?:\*\*|__)?(?:参考文献|参考资料|参考来源|参考链接|资料来源|信息来源|来源|引用|references|sources|citations)[ \t]*[:：]?(?:\*\*|__)?[ \t]*[:：]?[ \t]*$/iu;

export function isSpeechSourceHeading(line: string) {
  return SPEECH_SOURCE_HEADING.test(line);
}

const SPEECH_SOURCE_ENTRY = /^ {0,3}(?:(?:\d{1,3}[.)]|[-+*])[ \t]+)?(?:(?:\[\d{1,3}\][ \t]*)?<?(?:[hH][tT][tT][pP][sS]?:\/\/|[wW]{3}\.)[^\s<>"'`\P{ASCII}]+>?|\[[^\]\n]+\]:[ \t]*\S+.*)[ \t]*$/u;

// Code in a label is compared by its text: a definition is read before code
// spans are protected, a link after.
function speechReferenceLabel(label: string) {
  return label.replace(/`/g, "").trim().replace(/\s+/g, " ").toLowerCase();
}

// A closing list of bare source URLs is navigation, not content. Sections with
// titles, commentary or any other prose are still read.
function speechWithoutSourceList(text: string) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const heading = lines.findLastIndex((line) => SPEECH_SOURCE_HEADING.test(line));
  if (heading < 1 || !lines.slice(0, heading).some((line) => line.trim())) return text;
  const entries = lines.slice(heading + 1).filter((line) => line.trim());
  return entries.length && entries.every((line) => SPEECH_SOURCE_ENTRY.test(line)) ? lines.slice(0, heading).join("\n") : text;
}

// Code spans follow CommonMark: a backtick run opens a span that the next run
// of the same length closes within the paragraph. Code is literal, so links,
// citations, HTML and emphasis must not rewrite it; each span is swapped for a
// placeholder until those passes finish. Closers are looked up with one
// forward pointer per run length, keeping unmatched runs linear.
function speechProtectCode(text: string) {
  const runs = Array.from(text.matchAll(/`+/g), (run) => ({ start: run.index, end: run.index + run[0].length }));
  const byLength = new Map<number, number[]>();
  runs.forEach((run, index) => {
    const length = run.end - run.start;
    const list = byLength.get(length);
    if (list) list.push(index); else byLength.set(length, [index]);
  });
  const paragraphs = Array.from(text.matchAll(/\n[ \t]*\n/g), (match) => match.index);
  const pointers = new Map<number, number>();
  const spans: string[] = [];
  const output: string[] = [];
  let paragraph = 0;
  let last = 0;
  for (let index = 0; index < runs.length && spans.length < SPEECH_CODE_LIMIT; index++) {
    const run = runs[index];
    const start = text[run.start - 1] === "\\" ? run.start + 1 : run.start;
    const closers = byLength.get(run.end - start);
    if (!closers) continue;
    let pointer = pointers.get(run.end - start) ?? 0;
    while (pointer < closers.length && closers[pointer] <= index) pointer++;
    pointers.set(run.end - start, pointer);
    while (paragraph < paragraphs.length && paragraphs[paragraph] < start) paragraph++;
    const closer = runs[closers[pointer]];
    if (!closer || (paragraph < paragraphs.length && paragraphs[paragraph] < closer.start)) continue;
    output.push(text.slice(last, start), String.fromCodePoint(SPEECH_CODE_BASE + spans.length));
    spans.push(text.slice(run.end, closer.start));
    last = closer.end;
    index = closers[pointer];
  }
  output.push(text.slice(last));
  return { text: output.join(""), spans };
}

function speechCodeText(text: string, spans: readonly string[]) {
  return text.replace(SPEECH_CODE_PLACEHOLDER, (placeholder) => placeholder === SPEECH_URL_MARK
    ? ` ${SPEECH_URL_PLACEHOLDER} ` : spans[(placeholder.codePointAt(0) ?? 0) - SPEECH_CODE_BASE] ?? "");
}

// URLs are not read. As with GFM autolinks, trailing sentence punctuation and
// an unbalanced closing parenthesis belong to the prose, not the URL. The
// suffix is found by one backward scan.
function speechWithoutURLs(text: string) {
  return text.replace(SPEECH_AUTOLINK, SPEECH_URL_MARK).replace(SPEECH_URL, (url: string) => {
    let unbalanced = 0;
    for (const character of url) unbalanced += character === ")" ? 1 : character === "(" ? -1 : 0;
    let end = url.length;
    while (end > 0) {
      const character = url[end - 1];
      if (character === ")" && unbalanced > 0) unbalanced--;
      else if (!".,!?;:*_~".includes(character)) break;
      end--;
    }
    return SPEECH_URL_MARK + url.slice(end);
  });
}

function speechCitations(text: string) {
  const explicit = SPEECH_CITATION_MARKERS.reduce((value, marker) => value.replace(marker, ""), text);
  const corroborated = explicit.search(SPEECH_SINGLE_CITATIONS) >= 0 || explicit.search(SPEECH_SPACED_CITATIONS) >= 0;
  return explicit.replace(corroborated ? SPEECH_LIST_CITATIONS : SPEECH_SINGLE_CITATIONS, "").replace(SPEECH_SPACED_CITATIONS, "");
}

function speechFenceNotice(info: string) {
  const language = info.trim().split(/\s+/, 1)[0].toLowerCase();
  return ["mermaid", "graphviz", "dot", "plantuml"].includes(language) ? DIAGRAM_NOTICE : CODE_NOTICE;
}

function speechTableRow(line: string) {
  return `${line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/u).map((cell) => cell.trim()).filter(Boolean).join("，").replace(/[。.!?！？]+$/, "")}。`;
}

function speechIndentWidth(whitespace: string) {
  let width = 0;
  for (const character of whitespace) width += character === "\t" ? 4 - width % 4 : 1;
  return width;
}

function speechOpenMathDelimiter(line: string) {
  for (let index = 0; index < line.length; index++) {
    const opening = line.startsWith("$$", index) ? "$$" : line.startsWith("\\[", index) ? "\\[" : undefined;
    if (opening) {
      const closing = opening === "$$" ? "$$" : "\\]";
      const end = line.indexOf(closing, index + opening.length);
      if (end < 0) return closing;
      index = end + closing.length - 1;
    } else if (line[index] === "\\") index++;
  }
  return undefined;
}

function speechMarkdownLines(text: string, references: Set<string>) {
  const normalized = text.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const result: string[] = [];
  let fence: { character: string; length: number; indent: number } | undefined;
  let table = false;
  let referenceContinuation = false;
  let indentedCode: number | undefined;
  const lists: { indent: number; contentIndent: number; ordered: boolean; count: number }[] = [];
  let blank = false;
  let mathEnd: { delimiter: string; paragraphFallback: boolean } | undefined;
  const lastMathEnd = { "$$": normalized.lastIndexOf("$$"), "\\]": normalized.lastIndexOf("\\]") };
  let sourceEnd = 0;
  const leaveListBlock = (indent: number) => {
    while (lists.length && indent < lists[lists.length - 1].contentIndent) lists.pop();
  };
  for (const sourceLine of lines) {
    sourceEnd += sourceLine.length + 1;
    const line = sourceLine.replace(/^ {0,3}(?:>\s*)+/, "");
    const indent = speechIndentWidth(/^[ \t]*/.exec(line)?.[0] ?? "");
    const marker = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && indent <= fence.indent + 3 && marker[1][0] === fence.character && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (mathEnd) {
      result.push(line);
      if (line.includes(mathEnd.delimiter) || (mathEnd.paragraphFallback && !line.trim())) {
        mathEnd = undefined; blank = !line.trim();
      }
      continue;
    }
    const continuation = lists.findLast((list) => indent >= list.contentIndent);
    const containerIndent = continuation?.contentIndent ?? 0;
    if (marker && indent <= containerIndent + 3) {
      leaveListBlock(indent); blank = false;
      result.push(speechFenceNotice(marker[2]));
      fence = { character: marker[1][0], length: marker[1].length, indent: containerIndent }; table = false; continue;
    }
    const definition = /^ {0,3}\[([^\]\n]+)\]:/.exec(line);
    if (definition) { references.add(speechReferenceLabel(definition[1])); referenceContinuation = true; continue; }
    if (referenceContinuation && /^[ \t]+\S/.test(line)) continue;
    referenceContinuation = false;
    const codeIndent = containerIndent + 4;
    if (indentedCode !== undefined && (indent >= indentedCode || !line.trim())) continue;
    indentedCode = undefined;
    if (indent >= codeIndent && (!result.length || !result[result.length - 1].trim())) {
      result.push(CODE_NOTICE); indentedCode = codeIndent; table = false; continue;
    }
    const openMath = speechOpenMathDelimiter(line);
    if (openMath) mathEnd = { delimiter: openMath, paragraphFallback: lastMathEnd[openMath] < sourceEnd };
    if (/^(?:\$\$|\\\[)/.test(line.trim())) {
      leaveListBlock(indent); blank = false;
      result.push(line); continue;
    }
    if (line.includes("|")) {
      const cells = line.trim().replace(/^\||\|$/g, "").split("|");
      if (cells.length > 0 && cells.every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell))) {
        leaveListBlock(indent); blank = false;
        if (result.length && result[result.length - 1].includes("|")) result[result.length - 1] = speechTableRow(result[result.length - 1]);
        table = true; continue;
      }
      if (table) { leaveListBlock(indent); result.push(speechTableRow(line)); continue; }
    }
    table = false;
    if (!line.trim()) { result.push(line); blank = true; continue; }
    const thematicBreak = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
    // A rule (or a setext underline) only separates text and is not read.
    if (thematicBreak) { leaveListBlock(indent); result.push(""); blank = true; continue; }
    const item = /^([ \t]*)(?:(\d{1,9})[.)]|[-+*])([ \t]+)(\S.*)$/.exec(line);
    if (item) {
      while (lists.length && indent < lists[lists.length - 1].indent) lists.pop();
      const parent = lists[lists.length - 1];
      if ((!parent && indent <= 3) || (parent && (indent === parent.indent || (indent >= parent.contentIndent && indent <= parent.contentIndent + 3)))) {
        const ordered = item[2] !== undefined;
        if (parent && indent === parent.indent && parent.ordered !== ordered) lists.pop();
        let list = lists[lists.length - 1];
        if (!list || list.indent !== indent) {
          list = { indent, contentIndent: 0, ordered, count: 0 }; lists.push(list);
        }
        list.contentIndent = speechIndentWidth(line.slice(0, line.length - item[4].length));
        const number = ordered ? item[2] : String(++list.count);
        const task = /^\[([ xX])\][ \t]*/.exec(item[4]);
        const content = task ? `${task[1] === " " ? "未完成" : "已完成"}：${item[4].slice(task[0].length)}` : item[4];
        const itemFence = /^(`{3,}|~{3,})(.*)$/u.exec(content);
        if (itemFence) {
          result.push(`${number}、${speechFenceNotice(itemFence[2])}`);
          fence = { character: itemFence[1][0], length: itemFence[1].length, indent: list.contentIndent };
        } else result.push(`${number}、${content}`);
        blank = false; continue;
      }
    }
    // A blank separates paragraphs, but indented continuations and loose list
    // items still belong to the same list. Unindented adjacent prose can be a
    // Markdown lazy continuation and must not restart the next item's count.
    if (blank || /^ {0,3}#{1,6}\s+/.test(line)) leaveListBlock(indent);
    blank = false;
    result.push(line.replace(/^ {0,3}(?:#{1,6}\s+|>\s*)/, ""));
  }
  return result.join("\n");
}

// Links keep their label and drop the destination. A bracket pair that is not a
// link (chemistry [Na+][Cl-], intervals, [sic]) keeps its content as separate
// words: the brackets themselves are never spoken, and Fish S3 would otherwise
// take [text] as a performance direction and stay silent.
function speechMarkdownLinks(text: string, references: ReadonlySet<string>, spans: readonly string[]) {
  const brackets: number[] = [];
  const parentheses: number[] = [];
  const closing = new Map<number, number>();
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "\\") { index++; continue; }
    const character = text[index];
    if (character === "[") brackets.push(index);
    else if (character === "(") parentheses.push(index);
    else if (character === "]" && brackets.length) closing.set(brackets.pop() ?? 0, index);
    else if (character === ")" && parentheses.length) closing.set(parentheses.pop() ?? 0, index);
  }
  // CommonMark labels hold at most 999 characters; the bound also keeps nested
  // brackets from normalizing every enclosing label.
  const defined = (start: number, end: number) => references.size > 0 && end - start <= 999 && references.has(speechReferenceLabel(speechCodeText(text.slice(start, end), spans)));
  const skipped = new Map<number, number>();
  const separated = new Set<number>();
  const output: string[] = [];
  for (let index = 0; index < text.length; index++) {
    const afterLink = skipped.get(index);
    if (afterLink !== undefined) {
      if (separated.has(index)) output.push(" ");
      index = afterLink; continue;
    }
    const image = text[index] === "!" && text[index + 1] === "[";
    const opening = image ? index + 1 : index;
    const labelEnd = text[opening] === "[" ? closing.get(opening) : undefined;
    if (labelEnd === undefined) { output.push(text[index]); continue; }
    const next = text[labelEnd + 1];
    const targetEnd = next === "(" || next === "[" ? closing.get(labelEnd + 1) : undefined;
    const fullReference = next === "[" && targetEnd !== undefined && (targetEnd === labelEnd + 2 ? defined(opening + 1, labelEnd) : defined(labelEnd + 2, targetEnd));
    const linkEnd = next === "(" || fullReference ? targetEnd : defined(opening + 1, labelEnd) ? labelEnd : undefined;
    if (image) { index = linkEnd ?? labelEnd; output.push(" "); continue; }
    if (linkEnd === undefined) { output.push(" "); separated.add(labelEnd); }
    skipped.set(labelEnd, linkEnd ?? labelEnd);
  }
  return output.join("");
}

// Only text with tag syntax is markup: an ASCII name, ASCII attributes, and
// valueless attributes only where HTML has boolean ones, so comparisons such as
// "若 a<b 且 c>d" or "a<b and c>d" stay prose. Attribute values are bounded,
// which also keeps a stray "<a" from scanning the rest of the reply.
const SPEECH_HTML_TAG = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[A-Za-z_:@][\w:.@-]*(?:\s*=\s*(?:"[^"]{0,1024}"|'[^']{0,1024}'|[^\s"'=<>`]{1,1024}))?)*)\s*(\/?)>|<![A-Za-z][^<>\n]{0,256}>/y;
const SPEECH_HTML_ATTRIBUTE = /\s+([A-Za-z_:@][\w:.@-]*)(\s*=)?/g;
const SPEECH_HTML_BOOLEAN = /^(?:allowfullscreen|async|autofocus|autoplay|checked|controls|default|defer|disabled|download|hidden|inert|ismap|itemscope|loop|multiple|muted|nomodule|novalidate|open|playsinline|readonly|required|reversed|selected)$/i;
// Reasoning drafts, tool payloads, scripts and widgets are never read.
const SPEECH_HIDDEN_ELEMENT = /^(?:pre|script|style|svg|iframe|object|canvas|artifact|tool_call|think|analysis|ui[_-][\w-]+|deeix[_-][\w-]+)$/;

function speechTagAt(text: string, index: number) {
  SPEECH_HTML_TAG.lastIndex = index;
  const tag = SPEECH_HTML_TAG.exec(text);
  if (!tag) return undefined;
  // Quoted values were matched whole, so attribute names are the words that
  // follow whitespace outside quotes; checking the unquoted remainder suffices.
  const attributes = (tag[3] ?? "").replace(/"[^"]*"|'[^']*'/g, '""');
  for (const attribute of attributes.matchAll(SPEECH_HTML_ATTRIBUTE)) {
    if (!attribute[2] && !SPEECH_HTML_BOOLEAN.test(attribute[1])) return undefined;
  }
  return tag;
}

// Hidden elements and comments are removed before code spans are found, so a
// backtick inside a hidden draft cannot pair with one in the visible answer.
function speechWithoutHiddenElements(text: string) {
  const lower = text.toLowerCase();
  const output: string[] = [];
  let last = 0;
  for (let index = text.indexOf("<"); index >= 0; index = text.indexOf("<", index + 1)) {
    let end = text.length;
    let replacement = " ";
    if (text.startsWith("<!--", index)) {
      const close = text.indexOf("-->", index + 4);
      if (close >= 0) end = close + 3;
    } else {
      const tag = speechTagAt(text, index);
      const name = tag && !tag[1] && !tag[4] ? tag[2]?.toLowerCase() : undefined;
      if (!tag || !name || !SPEECH_HIDDEN_ELEMENT.test(name)) continue;
      const open = index + tag[0].length;
      const closing = lower.indexOf(`</${name}`, open);
      const blockEnd = closing < 0 ? -1 : text.indexOf(">", closing);
      const paragraph = blockEnd < 0 ? text.indexOf("\n\n", open) : -1;
      end = blockEnd >= 0 ? blockEnd + 1 : paragraph >= 0 ? paragraph : text.length;
      if (name === "pre") replacement = CODE_NOTICE;
    }
    output.push(text.slice(last, index), replacement);
    last = end;
    index = end - 1;
  }
  output.push(text.slice(last));
  return output.join("");
}

function speechWithoutTags(text: string) {
  const output: string[] = [];
  let last = 0;
  for (let index = text.indexOf("<"); index >= 0; index = text.indexOf("<", index + 1)) {
    const tag = speechTagAt(text, index);
    if (!tag) continue;
    output.push(text.slice(last, index), " ");
    last = index + tag[0].length;
    index = last - 1;
  }
  output.push(text.slice(last));
  return output.join("");
}

function speechMath(text: string) {
  const output: string[] = [];
  const read = (start: number, end: number) => end < 0 ? FORMULA_NOTICE : normalizeSpeechFormula(text.slice(start, end)) ?? FORMULA_NOTICE;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (character === "\\" && ["(", "["].includes(text[index + 1])) {
      const end = text.indexOf(text[index + 1] === "(" ? "\\)" : "\\]", index + 2);
      const paragraph = end < 0 ? text.indexOf("\n\n", index + 2) : -1;
      output.push(read(index + 2, end)); index = end < 0 ? (paragraph < 0 ? text.length : paragraph) : end + 1; continue;
    }
    const environment = character === "\\" ? /^\\begin\s*\{([A-Za-z]+\*?)\}/u.exec(text.slice(index, index + 36)) : null;
    if (environment) {
      const closing = `\\end{${environment[1]}}`;
      const end = text.indexOf(closing, index + environment[0].length);
      const paragraph = end < 0 ? text.indexOf("\n\n", index + environment[0].length) : -1;
      output.push(end < 0 ? FORMULA_NOTICE : read(index, end + closing.length));
      index = end < 0 ? (paragraph < 0 ? text.length : paragraph) : end + closing.length - 1;
      continue;
    }
    const bare = character === "\\" ? /^\\(?:ce|ch|text|mathrm)\s*\{/u.exec(text.slice(index, index + 24)) : null;
    if (bare) {
      const opening = index + bare[0].length - 1;
      let depth = 1;
      let end = opening + 1;
      for (; end < text.length && depth > 0 && text[end] !== "\n"; end++) {
        if (text[end] === "\\") { end++; continue; }
        if (text[end] === "{") depth++;
        else if (text[end] === "}") depth--;
      }
      const subscript = depth ? null : /^(?:\\?_)(?:\{[0-9]{1,6}\}|[0-9]{1,6})/u.exec(text.slice(end, end + 10));
      end += subscript?.[0].length ?? 0;
      output.push(depth ? FORMULA_NOTICE : read(index, end));
      index = end - 1;
      continue;
    }
    if (character === "\\") { output.push(character, text[index + 1] ?? ""); index++; continue; }
    if (character === "$" && text[index + 1] === "$") {
      const end = text.indexOf("$$", index + 2);
      const paragraph = end < 0 ? text.indexOf("\n\n", index + 2) : -1;
      output.push(read(index + 2, end)); index = end < 0 ? (paragraph < 0 ? text.length : paragraph) : end + 1; continue;
    }
    if (character === "$") {
      const end = text.indexOf("$", index + 1);
      // Dollar amounts have no closing delimiter. Reject the next amount's
      // leading dollar so "$10 and $20" remains ordinary spoken prose.
      if (end > index + 1 && !/\s/.test(text[index + 1]) && !/\s/.test(text[end - 1]) && !/\d/.test(text[end + 1] ?? "") && !text.slice(index + 1, end).includes("\n")) {
        output.push(read(index + 1, end)); index = end; continue;
      }
    }
    output.push(character);
  }
  return output.join("");
}

// Emphasis and strikethrough markers frame text and are never spoken. Only
// paired, unescaped markers go, possibly across a soft line break: 1~3天 stays
// a range, 2*3*4 a product and snake_case an identifier. Nested emphasis needs
// a second pass.
function speechWithoutEmphasis(text: string) {
  let prose = text;
  for (let pass = 0; pass < 3; pass++) {
    const next = prose
      .replace(/(?<![\\~])~~(?=\S)((?:[^~\n]|\n(?![ \t]*\n))*?\S)~~(?!~)/gu, "$1")
      .replace(/(?<![\\*])(?!(?<=[A-Za-z0-9])\*{1,3}[0-9])(\*{1,3})(?=[^\s*])((?:[^*\n]|\n(?![ \t]*\n))*?[^\s\\*])\1(?!\*)/gu, "$2")
      .replace(/(?<![\\\p{L}\p{N}_])(_{1,3})(?=[^\s_])((?:[^_\n]|\n(?![ \t]*\n))*?[^\s\\_])\1(?![\p{L}\p{N}_])/gu, "$2");
    if (next === prose) break;
    prose = next;
  }
  // A stray asterisk (a note mark, an unclosed span) or backtick has no spoken
  // form; an asterisk between two word characters is kept as a product.
  return prose.replace(/(?<!\\)\*+(?![\p{L}\p{N}])|(?<![\\\p{L}\p{N}])\*+/gu, "").replace(/\\?`+/gu, "");
}

/** A deterministic, local speech projection of Markdown. */
export function normalizeSpeechContent(text: string) {
  const references = new Set<string>();
  const lines = speechMarkdownLines(speechWithoutSourceList(text.replace(SPEECH_CODE_PLACEHOLDER, "")), references);
  const code = speechProtectCode(speechWithoutHiddenElements(lines));
  const markdown = speechMarkdownLinks(speechCitations(speechMath(speechWithoutURLs(code.text))), references, code.spans)
    .replace(SPEECH_EMPTIED_BRACKETS, " ");
  // Code is read as written, without URLs or backticks. Square brackets never
  // reach the provider, escaped or not: Fish S3 reads [text] as a performance
  // direction instead of speaking it.
  const spokenCode = code.spans.map((span) => speechCodeText(speechWithoutURLs(span), []).replace(/`/g, " "));
  const prose = speechCodeText(speechWithoutEmphasis(speechWithoutTags(markdown)).replace(/\\([\\`*{}()#+\-.!_$>|~])/g, "$1"), spokenCode)
    .replace(SPEECH_PROVIDER_CONTROLS, " ")
    .replace(/\\?[[\]]/g, " ");
  return normalizeSpeechFormulaProse(prose)
    .replace(/(?:这里是一段代码。|这里有一张图示。|这里有一条公式。)(?:\s*(?:这里是一段代码。|这里有一张图示。|这里有一条公式。))+/g, "这里有一段未朗读的内容。")
    .replace(/(这里(?:是一段代码|有一张图示|有一条公式|有一段未朗读的内容)。)[。.]+/g, "$1")
    .replace(SPEECH_EMOJI, " ")
    .replace(/\s+/g, " ")
    .replace(SPEECH_REPEATED_URLS, SPEECH_URL_PLACEHOLDER)
    .trim();
}
