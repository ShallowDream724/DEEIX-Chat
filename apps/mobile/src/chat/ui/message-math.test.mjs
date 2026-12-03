import assert from 'node:assert/strict';
import test from 'node:test';
import katex from 'katex';
import { Marked } from 'marked';
import { formulaSVG } from './math-svg.ts';
import { displayMathToken, inlineMathToken, mathFenceLanguage, messageMathExtensions, messageMathTables } from './message-math-tokens.ts';

const markdown = new Marked({ gfm: true, extensions: messageMathExtensions() }, messageMathTables);

function formulas(source) {
  const result = [];
  markdown.walkTokens(markdown.lexer(source), (token) => {
    if (token.type === inlineMathToken || token.type === displayMathToken) result.push([token.type, token.text.trim()]);
    if (token.type === 'code' && mathFenceLanguage.test(token.lang ?? '')) result.push([displayMathToken, token.text]);
  });
  return result;
}

test('recognizes equations in saved prose without turning currency or literal code into math', () => {
  const answer = [
    String.raw`价格为 $5、$10 或 \$15。源代码为 \`$x$\`。`,
    String.raw`行内公式 \(x^2\)、$y+\$z$、$ y + 1 $、\$x^2\$ 和 $$z^3$$。`,
    '```js', 'const price = "$10"; // $$not math$$', '```',
    '```latex', String.raw`\frac{1}{n}`, '```',
    String.raw`> \[\sum_i x_i\]`,
    '$$', String.raw`a+b`, '$$',
  ].join('\n').replaceAll('\\`', '`');
  assert.deepEqual(formulas(answer), [
    [inlineMathToken, 'x^2'], [inlineMathToken, String.raw`y+\$z`], [inlineMathToken, 'y + 1'],
    [inlineMathToken, 'x^2'], [inlineMathToken, 'z^3'], [displayMathToken, String.raw`\frac{1}{n}`],
    [displayMathToken, String.raw`\sum_i x_i`], [displayMathToken, 'a+b'],
  ]);
});

test('leaves long runs of prices and literal code intact', () => {
  const source = ['Prices $1/month or $2/week; code `$x$`.', ''].join('\n').repeat(1600);
  assert.deepEqual(formulas(source), []);
  assert.equal(markdown.lexer(source)[0].raw, source);
});

test('retains table columns when a formula contains literal bars', () => {
  const source = ['表达式 | 含义', '--- | ---', String.raw`**$|x|$** | 距离`, String.raw`\(a\mid b\) | 条件`, '', '## 后续'].join('\n');
  const [table, , heading] = markdown.lexer(source);
  assert.equal(table.type, 'table');
  assert.deepEqual(table.rows.map((row) => row.map((cell) => cell.text)), [
    ['**$|x|$**', '距离'], [String.raw`\(a\mid b\)`, '条件'],
  ]);
  assert.equal(heading.type, 'heading');
  assert.deepEqual(formulas(source), [[inlineMathToken, '|x|'], [inlineMathToken, String.raw`a\mid b`]]);
});

test('converts fractions and descenders to SVG with theme-independent ink and isolates math macros', () => {
  const source = String.raw`\frac{x_1}{y}`;
  const inline = formulaSVG(source, false);
  const display = formulaSVG(source, true);
  assert.match(inline.xml, /fill="currentColor"/);
  assert.strictEqual(inline, formulaSVG(source, false));
  assert.ok(inline.depth > 0);
  assert.ok(display.height > inline.height);
  assert.ok(formulaSVG(String.raw`\newcommand{\savedHistoryMacro}{x}\savedHistoryMacro`, false));
  assert.equal(formulaSVG(String.raw`\savedHistoryMacro`, false), null);
});

test('typesets tagged equations in the browser reader when the native SVG needs a full-width viewport', () => {
  const source = String.raw`\begin{equation}x\tag{1}\end{equation}`;
  assert.equal(formulaSVG(source, true).kind, 'reader');
  const rendered = katex.renderToString(source, { displayMode: true, trust: false, throwOnError: true });
  assert.match(rendered, /class="katex-display"/);
  assert.match(rendered, /class="katex-tag"/);
});
