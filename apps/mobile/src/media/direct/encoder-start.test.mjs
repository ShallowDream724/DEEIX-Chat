import assert from 'node:assert/strict';
import test from 'node:test';
import { codec, createDirectCapture, createStreamingCapture, fixture, pcm } from './capture-fixture.mjs';

const nextTurn = () => new Promise(setImmediate);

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
    let rejected = false;
    const cancelled = assert.rejects(opening, /录音已取消/).then(() => { rejected = true; });
    await nextTurn();
    assert.equal(f.made.length, 1, 'handshake starts while codec is opening');
    controller.abort();
    await nextTurn();
    assert.equal(rejected, true, 'cancellation completes while native open is still pending');
    assert.equal(f.made[0].closed, true);
    gate.resolve();
    await cancelled;
    await nextTurn();
    assert.equal(codec.activeID, null);
  } finally {
    gate.resolve();
    await nextTurn();
    codec.open = original;
  }
});

test('an older direct encoder open cannot replace the next relay encoder', async (t) => {
  const oldAbort = new AbortController();
  const nextAbort = new AbortController();
  const firstOpen = Promise.withResolvers();
  const staleClose = Promise.withResolvers();
  const f = fixture([async () => 'offline']);
  f.options.signal = oldAbort.signal;
  const opens = [];
  const originalOpen = codec.open;
  const originalClose = codec.close;
  t.mock.method(codec, 'open', async function (id) {
    opens.push(id);
    if (opens.length === 1) await firstOpen.promise;
    return originalOpen.call(this, id);
  });
  t.mock.method(codec, 'close', async function (id) {
    if (id === opens[0]) await staleClose.promise;
    return originalClose.call(this, id);
  });
  let socket;
  class OfflineSocket {
    static OPEN = 1;
    readyState = OfflineSocket.OPEN;
    sent = [];

    constructor() { socket = this; }
    send(frame) { this.sent.push(frame); }
    close() { this.readyState = 3; }
    receive(type, sequence, text) {
      this.onmessage({ data: JSON.stringify({ session_id: f.options.sessionID, type, sequence, text }) });
    }
  }
  const originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = OfflineSocket;
  try {
    const opening = createDirectCapture(f.options);
    const cancelled = assert.rejects(opening, /录音已取消/);
    await nextTurn();
    oldAbort.abort();

    const relay = createStreamingCapture(f.options.origin, {
      id: f.options.sessionID,
      ws_url: `/api/v1/speech/asr/sessions/${f.options.sessionID}/stream`,
    }, 10_000, nextAbort.signal, (error) => assert.fail(error.message));
    void relay.catch(() => {});
    socket.receive('ready', 1);
    await nextTurn();
    assert.equal(opens.length, 1);
    firstOpen.resolve();
    await cancelled;
    const capture = await relay;
    assert.equal(opens.length, 2);
    assert.notEqual(opens[0], opens[1]);
    assert.equal(codec.activeID, opens[1]);
    staleClose.resolve();
    await nextTurn();
    assert.equal(codec.activeID, opens[1]);

    capture.push(pcm(42, 0));
    await nextTurn();
    assert.deepEqual(socket.sent, [Uint8Array.of(42, 0)]);
    const result = capture.finish();
    await nextTurn();
    assert.equal(socket.sent.at(-1), '{"type":"finish"}');
    socket.receive('final', 2, 'next recording');
    assert.equal(await result, 'next recording');
  } finally {
    nextAbort.abort();
    oldAbort.abort();
    firstOpen.resolve();
    staleClose.resolve();
    await nextTurn();
    globalThis.WebSocket = originalSocket;
  }
});

test('encoder startup failures have their own error', async () => {
  const f = fixture([async () => 'offline']);
  const original = codec.open;
  codec.open = async () => { throw new Error('native failure'); };
  try { await assert.rejects(createDirectCapture(f.options), /设备编码器不可用/); }
  finally { codec.open = original; }
});

test('a second active recording cannot displace the first native encoder', async () => {
  const f = fixture([async () => 'original', async () => 'overlap']);
  const first = await createDirectCapture(f.options);
  try {
    const id = codec.activeID;
    await assert.rejects(createDirectCapture({ ...f.options, sessionID: 'second' }), /已有录音正在进行/);
    assert.equal(codec.activeID, id);
    first.push(pcm(...new Int16Array(320).fill(45)));
    assert.equal(await first.finish(), 'original');
    assert.ok(f.made[0].pushes.length > 0);
  } finally { first.dispose(); }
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
