import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { timelineAnchorIndex } from './timeline-anchor.ts';

test('a disclosure anchors to its immediate rendered neighbour across virtualized gaps', () => {
  const cells = ['header', 'newest', 'gap-1-34', 'message-35', 'message-36', 'gap-37-93', 'oldest', 'footer']
    .map(key => createElement('View', { key }));
  assert.equal(timelineAnchorIndex(cells, 'message-35'), 4);
  assert.equal(timelineAnchorIndex(cells, 'message-36'), 5);
  assert.equal(timelineAnchorIndex(cells, 'oldest'), 7);
  assert.equal(timelineAnchorIndex(cells, null), 1);
  assert.equal(timelineAnchorIndex(cells, 'unmounted'), undefined);
  assert.equal(timelineAnchorIndex(cells, undefined), undefined);
});
