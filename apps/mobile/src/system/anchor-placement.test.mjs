import assert from 'node:assert/strict';
import test from 'node:test';
import { placeAnchor } from './anchor-placement.ts';

const insets = { left: 0, top: 24, right: 0, bottom: 24 };

test('account menu stays 4 dp above the full-width avatar row in either navigation mode', () => {
  for (const navigationHeight of [24, 48]) {
    const frame = { x: 9, y: 854 - navigationHeight - 53, width: 256, height: 49, viewportWidth: 393, viewportHeight: 854 };
    const placement = placeAnchor(frame, { ...insets, bottom: navigationHeight }, {
      width: frame.width, preferredHeight: 300, preferredSide: 'above',
    });
    assert.equal(placement.left, frame.x);
    assert.equal(placement.width, frame.width);
    assert.equal(frame.viewportHeight - placement.bottom, frame.y - 4);
  }
});

test('a short viewport keeps a tall account menu attached and limits it to the space above', () => {
  const frame = { x: 41, y: 182, width: 224, height: 49, viewportWidth: 600, viewportHeight: 262 };
  const placement = placeAnchor(frame, { ...insets, left: 32 }, {
    width: frame.width, preferredHeight: 340, preferredSide: 'above',
  });
  assert.deepEqual(placement, { width: 224, left: 41, bottom: 84, maxHeight: 146 });
});

test('an end-aligned settings popover maintains a 4 dp gap after the keyboard reduces usable height', () => {
  const frame = { x: 307, y: 430, width: 32, height: 32, viewportWidth: 393, viewportHeight: 854 };
  const options = { width: 160, preferredHeight: 220, maxHeight: 320, align: 'end' };
  const before = placeAnchor(frame, insets, options);
  assert.equal(before.top, 466);
  assert.equal(before.left + before.width, frame.x + frame.width);

  const after = placeAnchor(frame, { ...insets, bottom: 320 }, options);
  assert.equal(frame.viewportHeight - after.bottom, frame.y - 4);
  assert.equal(after.left, before.left);
});

test('wide menus respect both safe-area edges and retain the requested gap below a top trigger', () => {
  const frame = { x: 32, y: 48, width: 20, height: 32, viewportWidth: 380, viewportHeight: 260 };
  const placement = placeAnchor(frame, { ...insets, left: 24, right: 32 }, { width: 460, preferredHeight: 150 });
  assert.deepEqual(placement, { width: 308, left: 32, top: 84, maxHeight: 144 });
});
