import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMarkdown, parseStreamingMarkdown } from './message-markdown-parse.ts';

const reply = [
  '## 结论',
  '',
  '这是**第一段**，包含 `code` 和 [链接](https://example.com)。',
  '',
  '- 第一项',
  '- 第二项',
  '  续行',
  '',
  '| 名称 | 值 |',
  '| --- | --- |',
  '| a | 1 |',
  '',
  '```ts',
  'const value = 1;',
  '```',
  '',
  '> 引用',
  '',
  '1. 有序',
  '2. 列表',
  '',
  '最后一段 $x^2$ 结束。',
].join('\n');

function stream(source, step) {
  let state;
  const states = [];
  for (let end = step; end < source.length + step; end += step) {
    state = parseStreamingMarkdown(state, source.slice(0, Math.min(end, source.length)));
    states.push(state);
  }
  return states;
}

const shape = (tokens) => tokens.filter((token) => token.type !== 'space').map((token) => `${token.type}:${token.raw.trimEnd()}`);

test('a fully streamed reply has the same blocks as a one-shot parse', () => {
  for (const step of [1, 3, 17, 64]) {
    const last = stream(reply, step).at(-1);
    assert.deepEqual(shape(last.tokens), shape(parseMarkdown(reply).tokens), `step ${step}`);
    assert.equal(last.hasInlineMath, true);
  }
});

test('settled blocks keep their token objects while the tail grows', () => {
  const states = stream(reply, 5);
  let settled = [];
  for (const state of states) {
    assert.ok(reply.startsWith(state.settledSource));
    assert.equal(state.settled.tokens.map((token) => token.raw).join(''), state.settledSource);
    settled.forEach((token, index) => assert.equal(state.tokens[index], token));
    settled = state.settled.tokens;
  }
  assert.ok(settled.length > 6);
});

test('the open tail never shows raw emphasis, code or link syntax', () => {
  const text = (source) => JSON.stringify(parseStreamingMarkdown(undefined, source).tokens);
  assert.match(text('前文\n\n这是**重点内'), /"type":"strong"/);
  assert.doesNotMatch(text('前文\n\n这是 **'), /\*\*/);
  assert.match(text('调用 `fetch'), /"type":"codespan"/);
  const raw = (source) => parseStreamingMarkdown(undefined, source).tokens.map((token) => token.raw).join('');
  assert.equal(raw('参见 [官方文档](https://exa'), '参见 官方文档');
  assert.equal(raw('如图 ![图](https://exa'), '如图 ');
  assert.match(text('```ts\nconst a = `x'), /"type":"code"/);
});

test('a block still on its first line can merge into the block before it', () => {
  const first = parseStreamingMarkdown(undefined, '段落\n#');
  const second = parseStreamingMarkdown(first, '段落\n#标签');
  assert.deepEqual(shape(second.tokens), ['paragraph:段落\n#标签']);
});

test('replaced content restarts the settled prefix', () => {
  const first = parseStreamingMarkdown(undefined, '甲\n\n乙\n\n丙');
  const second = parseStreamingMarkdown(first, '全新内容');
  assert.deepEqual(shape(second.tokens), ['paragraph:全新内容']);
});

test('long replies stream without re-lexing settled blocks', () => {
  const long = Array.from({ length: 400 }, (_, index) => `### 小节 ${index}\n\n这是第 ${index} 段，**加粗**和 \`代码\`。\n`).join('\n');
  const started = performance.now();
  const last = stream(long, 40).at(-1);
  assert.equal(shape(last.tokens).length, shape(parseMarkdown(long).tokens).length);
  assert.ok(performance.now() - started < 3000);
});
