import { Tokenizer, type MarkedExtension, type TokenizerAndRendererExtension, type Tokens } from 'marked';

export const inlineMathToken = 'deeix-inline-math';
export const displayMathToken = 'deeix-display-math';
export const mathFenceLanguage = /^(?:math|latex)(?:\s|$)/i;

const inlineMathStart = /\\[([$]|\${1,3}(?!\$)/;
const inlineParentheses = /^\\\(((?:\\[^)\n]|[^\\\n])+)\\\)/;
const inlineBrackets = /^\\\[((?:\\(?![\[\]])[^\n]|[^\\\n])+)\\\]/;
const inlineDollars = /^\$(?!\$)((?:\\[^\n]|[^\\$`\n])+)\$(?![\d$])/;
const inlineDollarRun = /^(\${2,3})(?!\$)((?:\\[^\n]|[^\\$`\n])+)\1(?!\$)/;
const escapedDollars = /^\\\$((?:\\[^$\n]|[^\\$`\n])+)\\\$(?!\d)/;
const hasTeXSyntax = /\\[A-Za-z]+|[\^_{}=<>+*/-]/;
const displayDollars = /^ {0,3}\$\$(?!\$)((?:\\[\s\S]|\$(?!\$)|[^\\$])+)\$\$(?!\$)[ \t]*(?:\n|$)/;
const displayBrackets = /^ {0,3}\\\[((?:\\(?![\[\]])[\s\S]|[^\\])+)\\\][ \t]*(?:\n|$)/;

export function lexInlineMessageMath(source: string) {
  const paired = inlineParentheses.exec(source) ?? inlineBrackets.exec(source);
  if (paired?.[1].trim()) return { type: inlineMathToken, raw: paired[0], text: paired[1] };

  const compact = inlineDollarRun.exec(source);
  if (compact?.[2].trim()) return { type: inlineMathToken, raw: compact[0], text: compact[2] };

  const dollars = inlineDollars.exec(source);
  if (dollars?.[1].trim() && (!/^\s|\s$/.test(dollars[1]) || hasTeXSyntax.test(dollars[1]))) {
    return { type: inlineMathToken, raw: dollars[0], text: dollars[1] };
  }

  const escaped = escapedDollars.exec(source);
  if (escaped && (hasTeXSyntax.test(escaped[1]) || /^[A-Za-zΑ-ω]$/.test(escaped[1].trim()))) {
    return { type: inlineMathToken, raw: escaped[0], text: escaped[1] };
  }
}

function lexDisplayMessageMath(source: string) {
  const match = displayDollars.exec(source) ?? displayBrackets.exec(source);
  if (match?.[1].trim()) return { type: displayMathToken, raw: match[0], text: match[1] };
}

export function messageMathExtensions(render?: (source: string, inline: boolean) => string): TokenizerAndRendererExtension[] {
  return [{
    name: displayMathToken,
    level: 'block',
    start(source) {
      const nextParagraph = /\n[ \t]*\n/.exec(source)?.index;
      const paragraph = nextParagraph === undefined ? source : source.slice(0, nextParagraph);
      for (const candidate of paragraph.matchAll(/\n(?= {0,3}(?:\$\$(?!\$)|\\\[))/g)) {
        const start = candidate.index + 1;
        if (lexDisplayMessageMath(source.slice(start))) return start;
      }
    },
    tokenizer: lexDisplayMessageMath,
    renderer: render ? (token: Tokens.Generic) => render(token.text, false) : undefined,
  }, {
    name: inlineMathToken,
    level: 'inline',
    start: (source) => source.search(inlineMathStart),
    tokenizer(source, tokens) {
      const previous = tokens.at(-1);
      if (source.startsWith('$') && previous?.type === 'text' && previous.raw.endsWith('$')) return;
      return lexInlineMessageMath(source);
    },
    renderer: render ? (token: Tokens.Generic) => render(token.text, true) : undefined,
  }];
}

export const messageMathTables: MarkedExtension = {
  tokenizer: {
    table(source) {
      const raw = this.rules.block.table.exec(source)?.[0];
      if (!raw || !inlineMathStart.test(raw)) return false;

      // GFM splits table cells before lexing inline syntax. Escape literal bars inside TeX
      // so Marked retains the cell boundaries and passes the original bars to the math lexer.
      const rowWithMathPipesEscaped = (row: string) => {
        if (!row.includes('|')) return row;
        const starts = /[`$\\]/g;
        let lastChange = 0;
        let result = '';
        for (let match = starts.exec(row); match; match = starts.exec(row)) {
          const tail = row.slice(match.index);
          const code = match[0] === '`' ? this.codespan(tail) : undefined;
          const math = code ? undefined : lexInlineMessageMath(tail);
          if (math) {
            const fixed = math.raw.replace(/\\.|\|/g, (part) => part === '|' ? '\\|' : part);
            if (fixed !== math.raw) {
              result += row.slice(lastChange, match.index) + fixed;
              lastChange = match.index + math.raw.length;
            }
          }
          starts.lastIndex = match.index + (code?.raw.length ?? math?.raw.length ?? (match[0] === '\\' ? 2 : 1));
        }
        return lastChange ? result + row.slice(lastChange) : row;
      };
      const fixed = raw.split('\n').map(rowWithMathPipesEscaped).join('\n');
      if (fixed === raw) return false;
      const table = Tokenizer.prototype.table.call(this, fixed);
      if (table) table.raw = raw.replace(/\n+$/, '');
      return table ?? false;
    },
  },
};
