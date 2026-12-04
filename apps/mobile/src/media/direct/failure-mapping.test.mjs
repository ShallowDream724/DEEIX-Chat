import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export { createWetypeTransport } from './wetype'; export { createDoubaoTransport } from './doubao'; export { ProtoWriter } from './proto';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
  plugins: [{
    name: 'fake-socket',
    setup(plugin) {
      plugin.onResolve({ filter: /^\.\/socket$/ }, () => ({ path: 'socket', namespace: 'fake-socket' }));
      plugin.onLoad({ filter: /.*/, namespace: 'fake-socket' }, () => ({
        contents: 'export const connect = () => globalThis.__providerFailureSocket;',
      }));
    },
  }],
});
const { createWetypeTransport, createDoubaoTransport, ProtoWriter } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`
);
const EXPECT_START_TASK = 40100003;

function fixture(connection) {
  const mutations = [];
  const socket = {
    sent: 0,
    isOpen: true,
    send() { this.sent++; },
    close() { this.isOpen = false; },
    ...connection,
  };
  globalThis.__providerFailureSocket = socket;
  return {
    mutations, socket,
    options: {
      scope: 'fixture', sessionID: 'fixture', signal: new AbortController().signal,
      randomBytes: (length) => new Uint8Array(length).fill(1),
      identity: {
        async load() { return { deviceID: 'saved-device', uin: '1' }; },
        async save(value) { mutations.push(value); },
        async reject() { mutations.push('reject'); return true; },
      },
    },
  };
}

function weTypeResponse(status) {
  if (status === undefined) return new Uint8Array(0);
  return new ProtoWriter().message(4, new ProtoWriter().varint(2, status)).finish();
}

for (const [status, message] of [
  [401, '语音服务拒识了本机设备'],
  [403, '语音服务拒识了本机设备'],
  [429, '语音请求过于频繁，请稍后重试'],
  [503, '语音服务暂不可用，请稍后重试'],
  [418, '语音服务未能完成握手'],
  [undefined, '语音服务返回了不完整的响应'],
]) {
  test(`WeType exchange failure ${status ?? '(missing status)'} preserves the saved identity`, async () => {
    const { mutations, options, socket } = fixture({
      async receiveBinary() { return weTypeResponse(this.sent === 1 ? 200 : status); },
    });
    await assert.rejects(createWetypeTransport(options), { message });
    assert.equal(socket.sent, 2);
    assert.equal(socket.isOpen, false);
    assert.deepEqual(mutations, []);
  });
}

test('Doubao handshake consumes expected and started events with one reader', { timeout: 1500 }, async () => {
  const events = [
    { binary: false, event: { event: 'TaskFailed', status_code: EXPECT_START_TASK } },
    { binary: false, event: { event: 'TaskStarted', status_code: 20000000 } },
    { binary: false, event: { event: 'SessionStarted', status_code: 20000000 } },
  ];
  let active = 0;
  let maxActive = 0;
  const { options } = fixture({
    async receive() {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        if (!events.length) return await new Promise(() => {});
        await Promise.resolve();
        return events.shift();
      } finally { active--; }
    },
  });
  const transport = await createDoubaoTransport(options);
  assert.equal(maxActive, 1);
  transport.close();
});

test('Doubao refuses audio after the upstream session ends early', async () => {
  const payload = new TextEncoder().encode(JSON.stringify({ results: [{ text: '前半句' }] }));
  const ended = new ProtoWriter().string(4, 'SessionFinished').varint(5, 20000000).bytes(7, payload).finish();
  const events = [
    { binary: false, event: { event: 'TaskStarted', status_code: 20000000 } },
    { binary: false, event: { event: 'SessionStarted', status_code: 20000000 } },
    { binary: true, bytes: ended },
  ];
  const { options } = fixture({ async receive() { return events.shift() ?? await new Promise(() => {}); } });
  const transport = await createDoubaoTransport(options);
  await new Promise((resolve) => setImmediate(resolve));
  assert.throws(() => transport.push(Uint8Array.of(1)), /这段录音未能完整转写/);
  transport.close();
});

test('Doubao rejects a successful event name with an unsuccessful binary status', async () => {
  const bytes = new ProtoWriter().string(4, 'TaskStarted').varint(5, 500).finish();
  const { options, socket } = fixture({ async receive() { return { binary: true, bytes }; } });
  await assert.rejects(createDoubaoTransport(options), /语音服务拒识了本机设备/);
  assert.equal(socket.isOpen, false);
});

test('Doubao rejects a successful JSON event name with an unsuccessful status', async () => {
  const { options, socket } = fixture({ async receive() { return { binary: false, event: { event: 'SessionStarted', status_code: 500 } }; } });
  let count = 0;
  socket.receive = async () => {
    if (++count === 1) return { binary: false, event: { event: 'TaskStarted', status_code: 20000000 } };
    if (count === 2) return { binary: false, event: { event: 'SessionStarted', status_code: 500 } };
    return new Promise(() => {});
  };
  await assert.rejects(createDoubaoTransport(options), /语音服务拒识了本机设备/);
  assert.equal(socket.isOpen, false);
});

for (const cause of [new Error('语音连接已中断'), new Error('录音已取消'), new Error('麦克风权限未获准')]) {
  test(`WeType propagates ${cause.message} without changing the identity`, async () => {
    const { mutations, options, socket } = fixture({
      async receiveBinary() {
        if (this.sent === 1) return weTypeResponse(200);
        throw cause;
      },
    });
    await assert.rejects(createWetypeTransport(options), (error) => error === cause);
    assert.equal(socket.sent, 2);
    assert.deepEqual(mutations, []);
  });
}

test('Doubao reports a JSON handshake failure', { timeout: 1500 }, async () => {
  let reads = 0;
  const { mutations, options, socket } = fixture({
    async receive() {
      if (++reads !== 1) return new Promise(() => {});
      return { binary: false, event: { event: 'TaskFailed', status_text: '语音服务拒识了本机设备' } };
    },
  });
  await assert.rejects(createDoubaoTransport(options), { message: '语音服务拒识了本机设备' });
  assert.equal(socket.sent, 1);
  assert.equal(socket.isOpen, false);
  assert.deepEqual(mutations, []);
});

test('Doubao reports a binary handshake rejection', { timeout: 1500 }, async () => {
  let reads = 0;
  const bytes = new ProtoWriter().string(4, 'TaskFailed').varint(5, EXPECT_START_TASK).string(10, '语音服务拒识了本机设备').finish();
  const { mutations, options, socket } = fixture({
    async receive() {
      reads++;
      return { binary: true, bytes };
    },
  });
  await assert.rejects(createDoubaoTransport(options), { message: '语音服务拒识了本机设备' });
  assert.equal(socket.sent, 1);
  assert.equal(socket.isOpen, false);
  assert.deepEqual(mutations, []);
});

test('Doubao keeps the JSON handshake exception for the expected StartTask status', { timeout: 1500 }, async () => {
  let reads = 0;
  const { mutations, options, socket } = fixture({
    async receive() {
      if (++reads === 1) return { binary: false, event: { event: 'TaskFailed', status_code: EXPECT_START_TASK } };
      return { binary: false, event: { event: 'TaskFailed' } };
    },
  });
  await assert.rejects(createDoubaoTransport(options), { message: '语音服务拒识了本机设备' });
  assert.equal(reads, 2);
  assert.equal(socket.sent, 1);
  assert.equal(socket.isOpen, false);
  assert.deepEqual(mutations, []);
});
