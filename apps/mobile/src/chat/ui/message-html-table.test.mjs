import assert from 'node:assert/strict';
import test from 'node:test';
import { Marked } from 'marked';
import {
  messageHTMLTableExtension, messageSubscriptToken, messageSuperscriptToken, normalizeMessageInlineHTML,
} from './message-html-table.ts';
import { inlineMathToken, messageMathExtensions, messageMathTables } from './message-math-tokens.ts';

const markdown = new Marked({ gfm: true, extensions: [...messageMathExtensions(), messageHTMLTableExtension()] }, messageMathTables);

test('simple raw HTML tables preserve surrounding text, cell formatting, and math', () => {
  const tokens = markdown.lexer([
    '前言',
    '',
    '  <TABLE class="results">',
    '  <thead><tr><th>名称</th><th align="right">数值</th></tr></thead>',
    '',
    '  <tbody><tr><td><strong>氢气</strong><br/>H<sub>2</sub></td>',
    '  <td align="center">$x^2 &lt; 1$ <code>$y$ &amp; **z**</code></td></tr></tbody>',
    '  </TABLE>',
    '',
    '后记',
  ].join('\n')).filter((token) => token.type !== 'space');

  assert.deepEqual(tokens.map((token) => token.type), ['paragraph', 'table', 'paragraph']);
  const [, table] = tokens;
  assert.deepEqual(table.header.map((cell) => [cell.text, cell.align]), [['名称', null], ['数值', 'right']]);
  const [[name, value]] = table.rows;
  assert.deepEqual(name.tokens.map((token) => token.type), ['strong', 'br', 'text', messageSubscriptToken]);
  assert.equal(name.tokens[3].tokens[0].text, '2');
  assert.equal(value.align, 'center');
  assert.equal(value.tokens[0].type, inlineMathToken);
  assert.equal(value.tokens[0].text, 'x^2 < 1');
  assert.equal(value.tokens[2].type, 'codespan');
  assert.equal(value.tokens[2].text, '$y$ &amp; **z**');
});

test('a body-only table preserves literal Markdown and occasional header cells', () => {
  const [table] = markdown.lexer('<table><tr><td>**普通文本**</td><th>列标题</th></tr></table>');
  assert.deepEqual(table.header, []);
  assert.deepEqual(table.rows[0].map((cell) => cell.header), [false, true]);
  assert.equal(table.rows[0][0].tokens[0].text, '**普通文本**');
});

test('spanning cells and nested rich content stay in the HTML fallback', () => {
  for (const cell of ['<td rowspan="2">合并</td>', '<td colspan=2>合并</td>', '<td><table><tr><td>内层</td></tr></table></td>', '<td onclick="run()">内容</td>']) {
    const [token] = markdown.lexer(`<table><tr>${cell}</tr></table>`);
    assert.equal(token.type, 'html');
  }
  const source = '<table>\n\n<tr><td colspan="2">合并</td></tr>\n</table>';
  assert.equal(markdown.lexer(source)[0].raw, source);
});

test('visual fences and Markdown code spans keep table source as code', () => {
  const table = '<table><tr><td>原样</td></tr></table>';
  const [fence] = markdown.lexer(`\`\`\`html-visual\n${table}\n\`\`\``);
  const [indented] = markdown.lexer(`    ${table}`);
  const [paragraph] = markdown.lexer(`\`${table}\``);
  const [multiline] = markdown.lexer(`说明 \`内容\n  ${table}\``);
  assert.deepEqual([fence.type, indented.type, paragraph.tokens[0].type], ['code', 'code', 'codespan']);
  assert.deepEqual([fence.text, indented.text, paragraph.tokens[0].text], [table, table, table]);
  assert.equal(multiline.tokens[1].type, 'codespan');
});

test('raw HTML and GFM tables can share the same message lexer', () => {
  const source = '|公式|说明|\n|---|---|\n|$P(A|B)$|概率|\n\n<table><tr><td>正文</td></tr></table>';
  const [gfm, html] = markdown.lexer(source).filter((token) => token.type !== 'space');
  const [math] = gfm.rows[0][0].tokens;
  assert.deepEqual([gfm.type, math.type, math.text], ['table', inlineMathToken, 'P(A|B)']);
  assert.equal(html.rows[0][0].text, '正文');
});

test('ordinary Markdown and HTML share inline formatting while preserving explicit code', () => {
  const input = 'x<sup><i>2</i></sup><br> `<sub>` <code>$x$ &lt; **y**</code> <sub>';
  const [paragraph] = markdown.lexer(input);
  const tokens = normalizeMessageInlineHTML(paragraph.tokens).filter((token) => token.text !== ' ');
  assert.deepEqual(tokens.map((token) => token.type), ['text', messageSuperscriptToken, 'br', 'codespan', 'codespan', 'html']);
  assert.equal(tokens[1].tokens[0].type, 'em');
  assert.equal(tokens[3].text, '<sub>');
  assert.equal(tokens[4].text, '$x$ &lt; **y**');
  assert.equal(tokens[4].html, true);
  assert.equal(tokens[5].raw, '<sub>');
});
