import assert from 'node:assert/strict';
import test from 'node:test';
import { codec, createDirectCapture, fixture, IncompleteAudioError, pcm, refuse, storage, succeed, transport } from './capture-fixture.mjs';

// These tests exercise an ongoing recording. Cold start is checked independently
// in encoder-start.test.mjs, starting with no encoder owner.
async function recordingFixture(script) {
  const f = fixture(script);
  await codec.open(f.options.sessionID);
  return f;
}

test('the fixture mirrors Android session ownership', async () => {
  fixture([]);
  const samples = Uint8Array.of(1, 0);
  assert.equal(await codec.encode('current', samples), null);
  assert.equal(await codec.finish('current'), null);
  await codec.open('current');
  assert.equal(await codec.encode('other', samples), null);
  assert.equal(await codec.finish('other'), null);
  assert.ok((await codec.encode('current', samples))?.byteLength);
  await codec.finish('current');
  assert.equal(await codec.encode('current', samples), null);
});

test('finishing preserves permission, connection and service errors without changing the device', async () => {
  for (const message of ['麦克风权限被拒绝', '服务器拒绝连接', '语音服务拒识了本机设备', '连接超时']) {
    const original = new Error(message);
    const f = await recordingFixture([async () => { throw original; }, succeed]);
    const capture = await createDirectCapture(f.options);
    const before = new Map(storage);
    capture.push(pcm(1, 2));
    await assert.rejects(capture.finish(), error => error === original);
    assert.deepEqual(storage, before, message);
    assert.equal(f.made.length, 1, message);
    assert.deepEqual(f.snapshots, [], message);
  }
});

test('PCM with no encoded audio fails locally and never requests a transcript', async (t) => {
  const f = fixture([]);
  let finalized = false;
  f.options.userID = 'empty-encoder';
  globalThis.__offlineCapture.next = () => transport(async () => { finalized = true; return 'invalid'; });
  // Android returns null from encode/finish when the session owns no encoder.
  t.mock.method(codec, 'encode', async () => null);
  const capture = await createDirectCapture(f.options);
  capture.push(pcm(1, 2));
  await assert.rejects(capture.finish(), /音频编码/);
  assert.equal(finalized, false);
});

test('long recordings and existing partial text are not resubmitted after failure', async () => {
  for (const incomplete of [false, true]) {
    const f = await recordingFixture([refuse, succeed]);
    f.options.userID = incomplete ? 'oversize-draft' : 'already-previewed';
    f.options.duration = 60_000;
    const capture = await createDirectCapture(f.options);
    const block = pcm(...new Int16Array(320).fill(100));
    const count = incomplete ? 1501 : 1;
    for (let n = 0; n < count; n++) {
      capture.push(block);
      if (n % 50 === 49) await new Promise(setImmediate);
    }
    if (!incomplete) f.made[0].onSnapshot('已经看见的文字');
    await assert.rejects(capture.finish());
    assert.equal(f.made.length, 1);
    assert.deepEqual(f.snapshots, incomplete ? [] : ['已经看见的文字']);
  }
});

test('a long recording has its full finalization allowance', async (t) => {
  const delays = [];
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, delay, ...args) => {
    delays.push(delay);
    return schedule(fn, delay, ...args);
  });
  const f = await recordingFixture([succeed]);
  f.options.duration = 60_000;
  const capture = await createDirectCapture(f.options);
  const block = pcm(...new Int16Array(320).fill(100));
  for (let n = 0; n < 2000; n++) {
    capture.push(block);
    if (n % 50 === 49) await new Promise(setImmediate);
  }
  assert.equal(await capture.finish(), 'final');
  assert.ok(delays.includes(14_000), '40 seconds of audio are counted in the finalization deadline');
});

test('a failure on the final audio packet never submits a truncated recording', async (t) => {
  const f = await recordingFixture([async () => assert.fail('incomplete audio must not be finalized')]);
  let error;
  f.options.fail = (cause) => { error = cause; };
  const capture = await createDirectCapture(f.options);
  capture.push(pcm(1, 2));
  await new Promise(setImmediate);
  t.mock.method(codec, 'finish', async () => Uint8Array.of(1, 0, 27).buffer);
  f.made[0].push = () => { throw new Error('写入失败'); };
  await assert.rejects(capture.finish(), /未能完整转写/);
  assert.match(error.message, /未能完整转写/);
  assert.equal(f.made[0].closed, true);
});

test('cancel wins over a late failure during finalization', async () => {
  const pending = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const f = await recordingFixture([() => { entered.resolve(); return pending.promise; }, succeed]);
  f.options.userID = 'already-cancelled';
  const capture = await createDirectCapture(f.options);
  capture.push(pcm(1, 2));
  const result = capture.finish();
  await entered.promise;
  capture.dispose();
  pending.reject(new Error('服务拒绝了本次识别'));
  assert.equal(await result, '');
  assert.equal(f.made.length, 1);
});

test('an incomplete recording stops capture and only delivers partial words through the failure callback', async () => {
  const f = fixture([succeed]);
  f.options.provider = 'doubao-ime';
  const interruptions = [];
  f.options.fail = (error, partial) => interruptions.push([error, partial]);
  const capture = await createDirectCapture(f.options);
  f.made[0].onSnapshot('已经说出的前半句');
  const incomplete = new IncompleteAudioError();
  f.made[0].push = () => { throw incomplete; };
  capture.push(pcm(1, 2));
  await new Promise(setImmediate);
  assert.deepEqual(interruptions, [[incomplete, '已经说出的前半句']]);
  assert.equal(f.made[0].closed, true);
  assert.equal(codec.activeID, null);
  await assert.rejects(capture.finish(), cause => cause === incomplete);
});

test('a terminal event before capture is ready delivers its draft once and releases the late transport', async () => {
  const incomplete = new IncompleteAudioError();
  const earlyEnd = async () => assert.fail('an interrupted capture must not finalize');
  earlyEnd.handshake = ({ onInterrupted }) => onInterrupted(incomplete, '最后一次修订');
  const f = fixture([earlyEnd]);
  const interruptions = [];
  f.options.fail = (error, partial) => interruptions.push([error, partial]);
  await assert.rejects(createDirectCapture(f.options), cause => cause === incomplete);
  assert.deepEqual(interruptions, [[incomplete, '最后一次修订']]);
  assert.equal(f.made[0].closed, true);
  assert.equal(codec.activeID, null);
});
