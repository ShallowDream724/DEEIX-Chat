import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { captureReplyCompletionAnchor, settleReplyCompletionAnchor, timelineAnchorIndex } from './timeline-anchor.ts';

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

const rect = (top, bottom) => ({ top, bottom, height: bottom - top });

test('finishing a short reply preserves its position while moving the folded space to the visual top', () => {
  const viewport = rect(100, 700);
  const live = rect(220, 585);
  const anchor = captureReplyCompletionAnchor(viewport, viewport, live, 15);
  assert.deepEqual(anchor, { leading: 115, minHeight: 600, trailing: 0 });
  const bodyHeightWithActions = 90;
  const bodyTop = live.bottom - bodyHeightWithActions;
  // The completion has removed 200dp above the answer. Keep that space
  // above the oldest cell, so the terminal answer's body starts at the same y.
  const settled = settleReplyCompletionAnchor(anchor, viewport, viewport, 315, 15, 0.5);
  assert.equal(settled.trailing, 200);
  assert.equal(viewport.bottom - settled.leading - bodyHeightWithActions, bodyTop);
  // This trailing padding is static so expanding into it still increases
  // the scroll range by the opened height for the trigger's usual MVCP pin.
  assert.equal(400 + settled.trailing + 180 - viewport.height, 180);
});

test('finishing a reply keeps its scrolled offset and releases space when the new range can hold it', () => {
  const viewport = rect(100, 700);
  const live = rect(380, 760);
  const anchor = captureReplyCompletionAnchor(viewport, rect(-325, 775), live, 15);
  assert.deepEqual(anchor, { leading: 15, minHeight: 675, trailing: 0 });
  assert.equal(settleReplyCompletionAnchor(anchor, viewport, rect(-25, 775), -10, 15, 0.5), undefined);
  // The new intrinsic height is only 640dp. Otherwise Android would
  // clamp the 75dp offset down to 40dp as soon as it mounts the fold.
  const settled = settleReplyCompletionAnchor(anchor, viewport, rect(100, 775), 150, 15, 0.5);
  assert.equal(settled.trailing, 35);
  assert.equal(640 + settled.trailing - viewport.height, 75);
});

test('no completion reserve is created for a fully offscreen or unlaid-out reply', () => {
  const viewport = rect(100, 700);
  const content = rect(80, 1080);
  assert.equal(captureReplyCompletionAnchor(viewport, content, rect(750, 1065), 15), undefined);
  assert.equal(captureReplyCompletionAnchor(viewport, content, rect(0, 0), 15), undefined);
});
