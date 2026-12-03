import assert from 'node:assert/strict';
import test from 'node:test';
import { Marked } from 'marked';
import { prepareMarkdownTable, resolveMarkdownTableWidths } from './message-markdown-table-layout.ts';

const markdown = new Marked({ gfm: true });
const narrow = { availableWidth: 336, narrowScreen: true, scaledFontSize: 14, monospace: false };

function table(source) {
  const token = markdown.lexer(source).find(({ type }) => type === 'table');
  assert.ok(token);
  return prepareMarkdownTable(token);
}

test('short columns stay compact and a fitting table fills the message width', () => {
  const model = table('| 项目 | 数量 | 分类 |\n|---|---:|:---:|\n| 是 | 25 | 短标签 |');
  const layout = resolveMarkdownTableWidths(model, narrow);
  assert.deepEqual(model.columns, ['compact', 'numeric', 'normal']);
  assert.equal(layout.canScroll, false);
  assert.equal(layout.widths.reduce((total, width) => total + width), narrow.availableWidth);
  assert.ok(layout.widths[2] > layout.widths[1]);
  assert.equal(model.rows[1][2].align, 'center');
});

test('wide content keeps a readable width with horizontal scrolling', () => {
  const model = table('| 序号 | 说明 | 数量 |\n|---|---|---|\n| 1 | 这是一条需要在窄列中自然换行的描述，也应和右边列分隔清晰。 | 6.25 |');
  const layout = resolveMarkdownTableWidths(model, narrow);
  assert.deepEqual(model.columns, ['numeric', 'content', 'numeric']);
  assert.equal(layout.canScroll, true);
  assert.ok(layout.widths[1] >= 256 && layout.widths[1] <= 480);
  assert.ok(layout.widths[0] < layout.widths[1]);
  assert.equal(resolveMarkdownTableWidths(model, { ...narrow, availableWidth: 800 }).canScroll, false);
});

test('HTML breaks split formatted cells while code spans retain the literal tag', () => {
  const model = table('| 格式 | 代码 |\n|---|---|\n| **A<BR />B**<br>C | `<br>` |');
  const [formatted, code] = model.rows[1];
  assert.equal(formatted.text, 'A\nB\nC');
  assert.deepEqual(formatted.lines.map((line) => line[0].type), ['strong', 'strong', 'text']);
  assert.equal(code.text, '<br>');
  assert.equal(code.lines.length, 1);
});

test('headerless tables keep inline headers in their original row', () => {
  const parsed = markdown.lexer('| Key | Value |\n|---|:---:|\n| Name | 实际值 |')[0];
  const model = prepareMarkdownTable({ ...parsed, header: [], rows: [[{ ...parsed.rows[0][0], header: true }, parsed.rows[0][1]]] });
  assert.equal(model.rows.length, 1);
  assert.deepEqual(model.rows[0].map((cell) => [cell.text, cell.header, cell.align]), [
    ['Name', true, null], ['实际值', false, 'center'],
  ]);
});
