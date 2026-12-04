import { Marked, type Token } from 'marked';
import { messageHTMLTableExtension } from './message-html-table.ts';
import { inlineMathToken, messageMathExtensions, messageMathTables } from './message-math-tokens.ts';

const richFence = /^(?:mermaid|html(?:-visual)?|deeix-ui|deeix-widget)(?:\s|$)/i;
const richHTML = /<\/?(?:svg|math|table|script|iframe|details|div|section)\b/i;
const messageMarkdown = new Marked({ gfm: true, extensions: [...messageMathExtensions(), messageHTMLTableExtension()] }, messageMathTables);

export function requiresReader(token: Token) {
  return token.type === 'code' && richFence.test(token.lang ?? '') || token.type === 'html' && richHTML.test(token.raw);
}



export type ParsedMarkdown = { tokens: Token[]; needsReader: boolean; hasInlineMath: boolean };
export type StreamingMarkdown = ParsedMarkdown & { settledSource: string; settled: ParsedMarkdown };

function inspectTokens(tokens: Token[], parsed: ParsedMarkdown) {
  messageMarkdown.walkTokens(tokens, (token) => {
    if (requiresReader(token)) parsed.needsReader = true;
    else if (token.type === inlineMathToken) parsed.hasInlineMath = true;
  });
}

export function parseMarkdown(source: string): ParsedMarkdown {
  const parsed = { tokens: messageMarkdown.lexer(source), needsReader: false, hasInlineMath: false };
  inspectTokens(parsed.tokens, parsed);
  return parsed;
}

const fenceLine = /^ {0,3}(?:`{3,}|~{3,})/gm;
const partialLink = /(!?)\[([^[\]\n]{0,200})\]\([^()\s]{0,500}$/;

// A streaming reply often ends inside emphasis, a code span or a link. Close or drop the open
// marker for display so raw syntax never flashes; the finished reply is parsed from its real text.
function closeOpenInline(source: string) {
  if ((source.match(fenceLine)?.length ?? 0) % 2) return source;
  const start = source.lastIndexOf('\n\n') + 1;
  let block = source.slice(start).trimEnd();
  if ((block.match(/(?<!`)`(?!`)/g)?.length ?? 0) % 2) block = block.endsWith('`') ? block.slice(0, -1) : `${block}\``;
  const prose = block.replace(/`[^`\n]*`/g, '');
  for (const marker of ['**', '~~']) {
    if (prose.split(marker).length % 2) continue;
    block = block.endsWith(marker) ? block.slice(0, -marker.length).trimEnd() : `${block}${marker}`;
  }
  block = block.replace(/(^|\s)[*_~]$/, '$1').replace(partialLink, (_, image: string, label: string) => image ? '' : label);
  return source.slice(0, start) + block;
}

function nextBlock(tokens: Token[], before: number) {
  for (let index = before - 1; index >= 0; index -= 1) if (tokens[index].type !== 'space') return index;
  return -1;
}

// Only the last block of a streaming reply can still change. When that block is still on its
// first line, the line may turn into a continuation of the block before it (`#` -> `#tag`), so
// that block stays open too.
function settledCount(source: string, tokens: Token[]) {
  let open = nextBlock(tokens, tokens.length);
  const lastStart = tokens.slice(0, Math.max(open, 0)).reduce((length, token) => length + token.raw.length, 0);
  if (open > 0 && !source.slice(lastStart).includes('\n')) open = nextBlock(tokens, open);
  if (open <= 0) return 0;
  return source.startsWith(tokens.slice(0, open).map((token) => token.raw).join('')) ? open : 0;
}

// Settled blocks keep their token objects across updates, so each is lexed once and its memoized
// view skips re-rendering; every update lexes only the open tail.
export function parseStreamingMarkdown(previous: StreamingMarkdown | undefined, content: string): StreamingMarkdown {
  const base = previous && content.startsWith(previous.settledSource) ? previous : undefined;
  const tail = content.slice(base?.settledSource.length ?? 0);
  const fresh = messageMarkdown.lexer(closeOpenInline(tail));
  const count = settledCount(tail, fresh);
  const newlySettled = fresh.slice(0, count);
  const settled = {
    tokens: [...base?.settled.tokens ?? [], ...newlySettled],
    needsReader: base?.settled.needsReader ?? false, hasInlineMath: base?.settled.hasInlineMath ?? false,
  };
  inspectTokens(newlySettled, settled);
  const parsed = { tokens: [...settled.tokens, ...fresh.slice(count)], needsReader: settled.needsReader, hasInlineMath: settled.hasInlineMath };
  inspectTokens(fresh.slice(count), parsed);
  return { ...parsed, settled, settledSource: (base?.settledSource ?? '') + newlySettled.map((token) => token.raw).join('') };
}
