import assert from 'node:assert/strict';
import test from 'node:test';
import { messageTraceCacheFor } from './message-trace-cache.ts';

function trace(contentMarkdown = '', payloadJSON = '') {
  const block = { title: '模型思考', summary: '', status: 'completed', updatedAt: '2026-12-04T00:00:00Z' };
  return {
    enabled: true,
    status: 'completed',
    upstreamThink: { ...block, contentMarkdown },
    events: [{ ...block, eventID: 'tool_1', eventType: 'tool', phase: 'tools', contentMarkdown: '', seq: 1, payloadJSON }],
  };
}

test('keeps at most forty traces and evicts the least recently accessed one', () => {
  const cache = messageTraceCacheFor(() => {});
  for (let index = 0; index < 40; index++) cache.remember(`reply-${index}`, trace(`trace ${index}`));
  assert.ok(cache.read('reply-0'));
  cache.remember('reply-40', trace());
  assert.equal(cache.read('reply-1'), undefined);
  assert.ok(cache.read('reply-0'));
  assert.ok(cache.read('reply-40'));
});

test('evicts based on total trace size before reaching the item limit', () => {
  const cache = messageTraceCacheFor(() => {});
  const ids = Array.from({ length: 40 }, (_, index) => `reply-${index}`);
  for (const id of ids) cache.remember(id, trace(`内容 ${id}: ${'思'.repeat(384 * 1024)}`));
  assert.deepEqual(ids.filter((id) => cache.read(id)), ids.slice(-5));
});

test('does not retain oversized aggregate details and accounts for replacements', () => {
  const cache = messageTraceCacheFor(() => {});
  const normal = trace('思'.repeat(384 * 1024));
  cache.remember('reply-0', normal);
  assert.equal(cache.read('reply-0'), normal);
  cache.remember('reply-0', trace('思'.repeat(270 * 1024), `{"output":"${'x'.repeat(270 * 1024)}"}`));
  assert.equal(cache.read('reply-0'), undefined);

  for (let index = 1; index <= 5; index++) cache.remember(`reply-${index}`, normal);
  assert.equal(cache.read('reply-1'), normal);
});

test('does not share traces between authenticated screen loaders', () => {
  const loader = () => {};
  const detail = trace('trace for the current session');
  messageTraceCacheFor(loader).remember('same-message-id', detail);
  assert.equal(messageTraceCacheFor(loader).read('same-message-id'), detail);
  assert.equal(messageTraceCacheFor(() => {}).read('same-message-id'), undefined);
});
