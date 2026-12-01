import type { TokenizerAndRendererExtension, Tokens } from 'marked';

export const inlineMathToken = 'deeix-inline-math';
export const displayMathToken = 'deeix-display-math';
export const mathFenceLanguage = /^(?:math|latex)(?:\s|$)/i;

export function messageMathExtensions(render?: (source: string, inline: boolean) => string): TokenizerAndRendererExtension[] {
  return [{
    name: displayMathToken,
    level: 'block',
    start: (source) => source.search(/(?:^|\n)[ \t]*(?:\$\$|\\\[)/),
    tokenizer(source) {
      const match = /^[ \t]*(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*(?:\n|$)/.exec(source);
      return match ? { type: displayMathToken, raw: match[0], text: match[1] ?? match[2] } : undefined;
    },
    renderer: render ? (token: Tokens.Generic) => render(token.text, false) : undefined,
  }, {
    name: inlineMathToken,
    level: 'inline',
    start: (source) => source.search(/(?:\\\(|\$[^$\s])/),
    tokenizer(source) {
      const match = /^(?:\\\(([^\n]+?)\\\)|\$(?!\$)([^\s$\n](?:[^$\n]*?[^\s$\n])?)\$(?![\d$]))/.exec(source);
      return match ? { type: inlineMathToken, raw: match[0], text: match[1] ?? match[2] } : undefined;
    },
    renderer: render ? (token: Tokens.Generic) => render(token.text, true) : undefined,
  }];
}
