import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeUserLineBreaks } from './user-markdown.ts';

test('keeps typed paragraphs separate without inserting paragraphs into block formulas, raw tables or fences', () => {
  const blocks = [
    '$$\na + b\n= c\n$$',
    '\\[\na + b\n= c\n\\]',
    '<table>\n<tr><td>one\ntwo</td></tr>\n</table>',
    '````md\n```\nfirst line\nsecond line\n```\n````',
  ];
  const source = ['第一段\n第二段', ...blocks].join('\n\n');
  assert.equal(normalizeUserLineBreaks(source), source.replace('第一段\n第二段', '第一段\n\n第二段'));
});
