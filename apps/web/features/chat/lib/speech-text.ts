import { normalizeSpeechFormula, normalizeSpeechFormulaProse } from "./speech-formula";

const CODE_NOTICE = "这里是一段代码。";
const DIAGRAM_NOTICE = "这里有一张图示。";
const FORMULA_NOTICE = "这里有一条公式。";
const SPEECH_URL = /\b(?:https?:\/\/|www\.)[^\s<>"'`，。！？；：、]+/giu;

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

function speechMarkdownLines(text: string) {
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
    if (/^ {0,3}\[[^\]\n]+\]:/.test(line)) { referenceContinuation = true; continue; }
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
    const item = thematicBreak ? null : /^([ \t]*)(?:(\d{1,9})[.)]|[-+*])([ \t]+)(\S.*)$/.exec(line);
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
        const content = item[4].replace(/^\[[ xX]\][ \t]*/, "");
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
    if (blank || thematicBreak || /^ {0,3}#{1,6}\s+/.test(line)) leaveListBlock(indent);
    blank = false;
    result.push(line.replace(/^ {0,3}(?:#{1,6}\s+|>\s*)/, ""));
  }
  return result.join("\n");
}

function speechMarkdownLinks(text: string) {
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
  const skipped = new Map<number, number>();
  const output: string[] = [];
  for (let index = 0; index < text.length; index++) {
    const afterLink = skipped.get(index);
    if (afterLink !== undefined) { index = afterLink; continue; }
    const image = text[index] === "!" && text[index + 1] === "[";
    const opening = image ? index + 1 : index;
    const labelEnd = text[opening] === "[" ? closing.get(opening) : undefined;
    if (labelEnd !== undefined) {
      const targetEnd = ["(", "["].includes(text[labelEnd + 1]) ? closing.get(labelEnd + 1) : undefined;
      if (image) { index = targetEnd ?? labelEnd; output.push(" "); continue; }
      skipped.set(labelEnd, targetEnd ?? labelEnd); continue;
    }
    output.push(text[index]);
  }
  return output.join("");
}

function speechHTML(text: string) {
  const lower = text.toLowerCase();
  const output: string[] = [];
  for (let index = 0; index < text.length; index++) {
    if (text[index] !== "<" || !/[A-Za-z/!]/.test(text[index + 1] ?? "")) { output.push(text[index]); continue; }
    if (text.startsWith("<!--", index)) {
      const end = text.indexOf("-->", index + 4);
      output.push(" "); index = end < 0 ? text.length : end + 2; continue;
    }
    const end = text.indexOf(">", index + 1);
    if (end < 0) { output.push(text.slice(index)); break; }
    const tag = text.slice(index + 1, end);
    const name = /^([A-Za-z][\w:-]*)\b/.exec(tag)?.[1].toLowerCase();
    if (name && /^(?:pre|script|style|svg|iframe|object|canvas|artifact|tool_call|think|analysis|ui[_-][\w-]+|deeix[_-][\w-]+)$/.test(name) && !tag.endsWith("/")) {
      const closing = lower.indexOf(`</${name}`, end + 1);
      const blockEnd = closing < 0 ? -1 : text.indexOf(">", closing);
      const paragraph = blockEnd < 0 ? text.indexOf("\n\n", end + 1) : -1;
      output.push(name === "pre" ? CODE_NOTICE : " "); index = blockEnd < 0 ? (paragraph < 0 ? text.length : paragraph) : blockEnd; continue;
    }
    output.push(" "); index = end;
  }
  return output.join("");
}

function speechMath(text: string) {
  const output: string[] = [];
  const urls = text.matchAll(SPEECH_URL);
  let nextUrl = urls.next().value;
  const read = (start: number, end: number) => end < 0 ? FORMULA_NOTICE : normalizeSpeechFormula(text.slice(start, end)) ?? FORMULA_NOTICE;
  for (let index = 0; index < text.length; index++) {
    while (nextUrl && nextUrl.index < index) nextUrl = urls.next().value;
    if (nextUrl?.index === index) {
      output.push(nextUrl[0]);
      index += nextUrl[0].length - 1;
      nextUrl = urls.next().value;
      continue;
    }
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

/** A deterministic, local speech projection of Markdown. */
export function normalizeSpeechContent(text: string) {
  const markdown = speechMarkdownLinks(speechMath(speechMarkdownLines(text)));
  const visible = markdown
    .replace(SPEECH_URL, (url, offset: number, source: string) => source[offset - 1] === "<" && source[offset + url.length] === ">" ? " " : url.match(/[.,!?;:)\]}]+$/)?.[0] ?? " ")
    .replace(/<\s*>/g, " ");
  const prose = speechHTML(visible)
    .replace(/\\([\\`*{}[\]()#+\-.!_$>|~])/g, "$1")
    .replace(/[*_`~]/g, "");
  return normalizeSpeechFormulaProse(prose)
    .replace(/(?:这里是一段代码。|这里有一张图示。|这里有一条公式。)(?:\s*(?:这里是一段代码。|这里有一张图示。|这里有一条公式。))+/g, "这里有一段未朗读的内容。")
    .replace(/(这里(?:是一段代码|有一张图示|有一条公式|有一段未朗读的内容)。)[。.]+/g, "$1")
    .replace(/\s+/g, " ").trim();
}
