import assert from 'node:assert/strict';
import test from 'node:test';
import { codec, createDirectCapture, fixture, pcm } from './capture-fixture.mjs';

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

test('encoder opens alongside the handshake and cancellation closes a late open', async () => {
  const f = fixture([async () => 'offline']);
  const original = codec.open;
  const gate = Promise.withResolvers();
  codec.open = async function (id) { await gate.promise; await original.call(this, id); };
  const controller = new AbortController();
  f.options.signal = controller.signal;
  try {
    const opening = createDirectCapture(f.options);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.made.length, 1, 'handshake starts while codec is opening');
    controller.abort();
    gate.resolve();
    await assert.rejects(opening, /录音已取消/);
    assert.equal(codec.activeID, null);
    assert.equal(f.made[0].closed, true);
  } finally { codec.open = original; }
});

test('encoder startup failures have their own error', async () => {
  const f = fixture([async () => 'offline']);
  const original = codec.open;
  codec.open = async () => { throw new Error('native failure'); };
  try { await assert.rejects(createDirectCapture(f.options), /设备编码器不可用/); }
  finally { codec.open = original; }
});
