import { decodeHTMLAttribute, decodeHTMLStrict } from 'entities';
import { Lexer, type Token, type TokenizerExtension, type Tokens } from 'marked';
import { lexInlineMessageMath } from './message-math-tokens.ts';

const tableStart = /^ {0,3}<table(?=[\s>])/i;
const tagName = /^<(\/?)([a-z][\w-]*)/i;
const attributes = /\s+([a-z:_][\w.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;
const structuralChildren: Readonly<Record<string, readonly string[]>> = {
  table: ['thead', 'tbody', 'tfoot', 'tr'],
  thead: ['tr'], tbody: ['tr'], tfoot: ['tr'], tr: ['td', 'th'],
};
const inlineChildren = new Set(['a', 'b', 'br', 'code', 'del', 'em', 'i', 's', 'span', 'strong', 'sub', 'sup']);

export const messageSubscriptToken = 'deeix-html-sub';
export const messageSuperscriptToken = 'deeix-html-sup';

type HTMLTag = { name: string; raw: string; closing: boolean };
type HTMLElement = { opener: HTMLTag; start: number; end: number; children: (HTMLElement | string)[] };
type Alignment = Tokens.TableCell['align'];

function describeTag(raw: string): HTMLTag {
  const match = tagName.exec(raw);
  return { name: match?.[2].toLowerCase() ?? (raw.startsWith('<!--') ? '#comment' : ''), raw, closing: match?.[1] === '/' };
}

function readTag(source: string, start: number): HTMLTag | undefined {
  const raw = Lexer.rules.inline.normal.tag.exec(source.slice(start))?.[0];
  return raw ? describeTag(raw) : undefined;
}

function readAttributes({ raw }: HTMLTag) {
  const values = new Map<string, string>();
  for (const match of raw.matchAll(attributes)) {
    const name = match[1].toLowerCase();
    if (!values.has(name)) values.set(name, decodeHTMLAttribute(match[2] ?? match[3] ?? match[4] ?? ''));
  }
  return values;
}

function readElement(source: string, start: number, opener: HTMLTag, depth = 0): HTMLElement | undefined {
  let cursor = start + opener.raw.length;
  const children: HTMLElement['children'] = [];
  if (/\son\w+\s*=/i.test(opener.raw) && [...opener.raw.matchAll(attributes)].some((match) => /^on/i.test(match[1]))) return undefined;
  if (opener.name === 'br') return { opener, start, end: cursor, children };
  if (depth > 20 || /\/\s*>$/.test(opener.raw)) return undefined;
  const structural = structuralChildren[opener.name];
  while (cursor < source.length) {
    let next = source.indexOf('<', cursor);
    let tag: HTMLTag | undefined;
    while (next >= 0 && !(tag = readTag(source, next))) next = source.indexOf('<', next + 1);
    if (!tag) break;
    const text = source.slice(cursor, next);
    if (structural && /[^\t\n\f\r ]/.test(text)) return undefined;
    if (text && !structural) children.push(text);
    cursor = next + tag.raw.length;
    if (tag.closing) return tag.name === opener.name ? { opener, start, end: cursor, children } : undefined;
    if (tag.name === '#comment') continue;
    if (opener.name === 'code' || !(structural ? structural.includes(tag.name) : inlineChildren.has(tag.name))) return undefined;
    const child = readElement(source, next, tag, depth + 1);
    if (!child) return undefined;
    children.push(child);
    cursor = child.end;
  }
  return undefined;
}

function textTokens(source: string): Token[] {
  const result: Token[] = [];
  let cursor = 0;
  const delimiter = /\\\\|\\\$|\\[([]|\$/g;
  for (let match = delimiter.exec(source); match; match = delimiter.exec(source)) {
    if (match[0] === '\\\\' || match[0] === '\\$' || source[match.index - 1] === '$') continue;
    const math = lexInlineMessageMath(source.slice(match.index));
    if (!math) continue;
    const raw = source.slice(cursor, match.index).replace(/[\t\n\f\r ]+/g, ' ');
    if (raw) result.push({ type: 'text', raw, text: raw });
    result.push({ ...math, text: decodeHTMLStrict(math.text) });
    cursor = match.index + math.raw.length;
    delimiter.lastIndex = cursor;
  }
  const raw = source.slice(cursor).replace(/[\t\n\f\r ]+/g, ' ');
  if (raw) result.push({ type: 'text', raw, text: raw });
  return result;
}

function inlineElementTokens(opener: HTMLTag, raw: string, text: string, tokens: Token[]): Token[] {
  switch (opener.name) {
    case 'br': return [{ type: 'br', raw }];
    case 'code': return [{ type: 'codespan', raw, text, html: true }];
    case 'b': case 'strong': return [{ type: 'strong', raw, text, tokens }];
    case 'i': case 'em': return [{ type: 'em', raw, text, tokens }];
    case 's': case 'del': return [{ type: 'del', raw, text, tokens }];
    case 'sub': return [{ type: messageSubscriptToken, raw, text, tokens }];
    case 'sup': return [{ type: messageSuperscriptToken, raw, text, tokens }];
    case 'a': {
      const attrs = readAttributes(opener);
      const href = attrs.get('href');
      return href ? [{ type: 'link', raw, href, title: attrs.get('title') ?? null, text, tokens }] : tokens;
    }
    default: return tokens;
  }
}

export function normalizeMessageInlineHTML(children: Token[]): Token[] {
  if (!children.some((token) => token.type === 'html')) return children;
  const result: Token[] = [];
  const open: { tag: HTMLTag; index: number; tokens: Token[] }[] = [];
  for (const [index, child] of children.entries()) {
    const current = open.at(-1);
    const output = current?.tokens ?? result;
    const tag = child.type === 'html' && !child.block ? describeTag(child.raw) : undefined;
    if (!tag || !inlineChildren.has(tag.name)) {
      output.push(child);
    } else if (tag.name === 'br' && !tag.closing) {
      output.push(...inlineElementTokens(tag, child.raw, '', []));
    } else if (tag.closing && current?.tag.name === tag.name) {
      open.pop();
      const text = children.slice(current.index + 1, index).map((token) => token.raw).join('');
      const raw = current.tag.raw + text + child.raw;
      const parent = open.at(-1)?.tokens ?? result;
      for (const token of inlineElementTokens(current.tag, raw, text, current.tokens)) parent.push(token);
    } else if (!tag.closing && !/\/\s*>$/.test(tag.raw) && open.length < 20) {
      open.push({ tag, index, tokens: [] });
    } else {
      output.push(child);
    }
  }
  for (let frame = open.pop(); frame; frame = open.pop()) {
    const parent = open.at(-1)?.tokens ?? result;
    parent.push(children[frame.index]);
    for (const token of frame.tokens) parent.push(token);
  }
  return result;
}

function cellTokens(children: HTMLElement['children'], source: string): Token[] {
  return children.flatMap((child): Token[] => {
    if (typeof child === 'string') return textTokens(child);
    const { opener } = child;
    const raw = source.slice(child.start, child.end);
    const text = opener.name === 'code' ? child.children.join('') : raw.slice(opener.raw.length, raw.lastIndexOf('<'));
    const tokens = opener.name === 'code' ? [] : cellTokens(child.children, source);
    return inlineElementTokens(opener, raw, text, tokens);
  });
}

function elementChildren(element: HTMLElement): HTMLElement[] {
  return element.children.filter((child): child is HTMLElement => typeof child !== 'string');
}

function readRow(row: HTMLElement, source: string): Tokens.TableCell[] | undefined {
  const cells: Tokens.TableCell[] = [];
  for (const cell of elementChildren(row)) {
    const attrs = readAttributes(cell.opener);
    if (['rowspan', 'colspan'].some((name) => !/^0*1$/.test((attrs.get(name) ?? '1').trim()))) return undefined;
    const value = attrs.get('align')?.trim().toLowerCase();
    const align: Alignment = value === 'left' || value === 'center' || value === 'right' ? value : null;
    const text = source.slice(cell.start + cell.opener.raw.length, source.lastIndexOf('<', cell.end - 1));
    cells.push({ header: cell.opener.name === 'th', align, text, tokens: cellTokens(cell.children, source) });
  }
  return cells.length ? cells : undefined;
}

export function messageHTMLTableExtension(): TokenizerExtension {
  return {
    name: 'table',
    level: 'block',
    tokenizer(source) {
      if (!tableStart.test(source)) return undefined;
      const start = source.indexOf('<');
      const opener = readTag(source, start);
      if (!opener) return undefined;
      const table = readElement(source, start, opener);
      if (!table || !/^[ \t]*(?:\n|$)/.test(source.slice(table.end))) return undefined;
      const raw = source.slice(0, table.end);
      const rows: Tokens.TableCell[][] = [];
      for (const section of elementChildren(table)) {
        for (const row of section.opener.name === 'tr' ? [section] : elementChildren(section)) {
          const cells = readRow(row, source);
          if (!cells) return { type: 'html', raw, text: raw, pre: false, block: true } satisfies Tokens.HTML;
          rows.push(cells);
        }
      }
      const firstRow = rows[0];
      if (!firstRow) return undefined;
      const header = firstRow.every((cell) => cell.header) ? firstRow : [];
      if (header.length) rows.shift();
      return { type: 'table', raw, align: firstRow.map((cell) => cell.align), header, rows } satisfies Tokens.Table;
    },
  };
}
