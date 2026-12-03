import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createDirectCapture, fixture, pcm, storage } from './capture-fixture.mjs';

const key = (user) => `deeix.mobile.speech-identity.v2.${createHash('sha256').update(JSON.stringify(['v2', 'wetype', 'https://speech.test', user])).digest('hex')}`;

test('E2: a rejected saved device is replaced before a single handshake retry', async () => {
  const first = async () => 'unused';
  first.handshake = async ({ identity }, transport) => {
    assert.equal((await identity.load()).deviceID, 'old-device');
    transport.ready = Promise.reject(new Error('语音服务拒识了本机设备'));
  };
  const second = async () => 'final';
  second.handshake = async ({ identity }) => {
    assert.equal(await identity.load(), undefined);
    await identity.save({ deviceID: 'new-device' });
  };
  const f = fixture([first, second]);
  f.options.userID = 'identity-retry';
  storage.set(key(f.options.userID), JSON.stringify({ deviceID: 'old-device' }));
  const capture = await createDirectCapture(f.options);
  try {
    capture.push(pcm(...new Int16Array(320).fill(100)));
    assert.equal(await capture.finish(), 'final');
    assert.equal(f.made.length, 2);
    assert.equal(f.made[0].closed, true);
    assert.equal(JSON.parse(storage.get(key(f.options.userID))).deviceID, 'new-device');
  } finally { capture.dispose(); }
});

test('network errors do not replace a device or retry', async () => {
  const first = async () => 'unused';
  first.handshake = async () => { throw new Error('连接超时'); };
  const f = fixture([first]);
  f.options.userID = 'identity-timeout';
  storage.set(key(f.options.userID), JSON.stringify({ deviceID: 'old-device' }));
  await assert.rejects(createDirectCapture(f.options), /连接超时/);
  assert.equal(f.made.length, 1);
  assert.equal(JSON.parse(storage.get(key(f.options.userID))).deviceID, 'old-device');
});

test('a second rejection stops and replacement is limited to once per hour', async () => {
  const reject = async () => 'unused';
  reject.handshake = async ({ identity }) => {
    if (!await identity.load()) await identity.save({ deviceID: 'new-device' });
    throw new Error('语音服务拒识了本机设备');
  };
  const f = fixture([reject, reject]);
  f.options.userID = 'identity-throttle';
  storage.set(key(f.options.userID), JSON.stringify({ deviceID: 'old-device' }));
  await assert.rejects(createDirectCapture(f.options), /语音服务拒识了本机设备/);
  assert.equal(f.made.length, 2);
  const stored = JSON.parse(storage.get(key(f.options.userID)));
  assert.equal(stored.deviceID, 'new-device');
  assert.ok(stored.replacedAt > 0);
  const next = fixture([reject]);
  next.options.userID = f.options.userID;
  await assert.rejects(createDirectCapture(next.options), /语音服务拒识了本机设备/);
  assert.equal(next.made.length, 1);
  assert.deepEqual(JSON.parse(storage.get(key(f.options.userID))), stored);
});
