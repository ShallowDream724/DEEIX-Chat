import assert from 'node:assert/strict';
import test from 'node:test';
import { createDirectCapture, fixture, pcm } from './capture-fixture.mjs';

// E1 checks the actual capture entry point with no network and no pre-opened
// encoder. A failed E1 blocks acceptance independently of the finalization suite.
test('E1: a cold recording produces an audio packet for its own session', async () => {
  const f = fixture([async () => 'offline']);
  const capture = await createDirectCapture(f.options);
  try {
    capture.push(pcm(...new Int16Array(320).fill(100)));
    assert.equal(await capture.finish(), 'offline');
    assert.ok(f.made[0].pushes.length > 0, 'a full PCM frame must reach the offline sink');
  } finally {
    capture.dispose();
  }
});
