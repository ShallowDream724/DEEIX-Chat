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

test('a stalled handshake times out and closes a late transport', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers();
  const behavior = async () => 'offline';
  behavior.handshake = async () => { await gate.promise; };
  const f = fixture([behavior]);
  const opening = createDirectCapture(f.options);
  const result = assert.rejects(opening, /连接语音服务超时/);
  t.mock.timers.tick(15_000);
  await result;
  assert.equal(codec.activeID, null);
  gate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.made[0].closed, true);
});

test('a stalled encoder reports an encoder timeout after the handshake succeeds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers();
  const original = codec.open;
  codec.open = async function (id) { await gate.promise; await original.call(this, id); };
  const f = fixture([async () => 'offline']);
  try {
    const opening = createDirectCapture(f.options);
    const result = assert.rejects(opening, /设备编码器.*超时/);
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(15_000);
    await result;
    assert.equal(f.made[0].closed, true);
    gate.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(codec.activeID, null);
  } finally { codec.open = original; }
});
