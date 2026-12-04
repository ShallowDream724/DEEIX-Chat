import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { createWetypeTransport } from './wetype';
      export { createDoubaoTransport } from './doubao';
      export { fieldData, fieldVarint, parseProto, ProtoWriter } from './proto';
      export { IncompleteAudioError } from './transport';`,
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
const { createWetypeTransport, createDoubaoTransport, fieldData, fieldVarint, parseProto, ProtoWriter, IncompleteAudioError } = await import(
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

function doubaoControl(event) {
  return { binary: false, event: { event, status_code: 20000000 } };
}

function doubaoMessage(event, text) {
  const payload = new TextEncoder().encode(JSON.stringify({ results: [{ text }] }));
  const bytes = new ProtoWriter().string(4, event).varint(5, 20000000).bytes(7, payload).finish();
  return { binary: true, bytes };
}

function doubaoRecording(events, connection) {
  const controller = new AbortController();
  const interruptions = [];
  const incoming = [doubaoControl('TaskStarted'), doubaoControl('SessionStarted'), ...events];
  const f = fixture({
    receive() { return Promise.resolve(incoming.shift() ?? new Promise(() => {})); },
    ...connection,
  });
  f.options.signal = controller.signal;
  f.options.onInterrupted = (error, partial) => interruptions.push({ error, partial });
  return { ...f, controller, interruptions };
}

function doubaoRequest(bytes) {
  const fields = parseProto(bytes);
  return { method: new TextDecoder().decode(fieldData(fields, 5)), kind: fieldVarint(fields, 9) };
}

for (const [status, message] of [
  [401, '语音服务未授权本次请求'],
  [403, '语音服务未授权本次请求'],
  [429, '语音请求过于频繁，请稍后重试'],
  [503, '语音服务暂不可用，请稍后重试'],
  [418, '微信语音建立连接失败（状态码 418）'],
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

test('a rejected initial request stops the handshake and preserves the first status', async () => {
  const { mutations, options, socket } = fixture({
    async receiveBinary() { return weTypeResponse(this.sent === 1 ? 400 : 418); },
  });
  await assert.rejects(createWetypeTransport(options), { message: '微信语音连接检查失败（状态码 400）' });
  assert.equal(socket.sent, 1);
  assert.equal(socket.isOpen, false);
  assert.deepEqual(mutations, []);
});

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

test('Doubao reports an early session end before capture has attached its snapshot handler', async () => {
  const ended = doubaoMessage('SessionFinished', '前半句');
  const { interruptions, options, socket } = doubaoRecording([ended, ended]);
  const transport = await createDoubaoTransport(options);
  assert.equal(interruptions.length, 1);
  const [{ error, partial }] = interruptions;
  assert.ok(error instanceof IncompleteAudioError);
  assert.equal(partial, '前半句');
  await assert.rejects(transport.finish(), (cause) => cause === error);
  assert.equal(socket.sent, 2);
  assert.equal(socket.isOpen, false);
  assert.equal(interruptions.length, 1);
});

test('Doubao refuses a final queued before the local tail write even if finish is already called', { timeout: 1500 }, async () => {
  const incoming = Promise.withResolvers();
  const { interruptions, options, socket } = doubaoRecording([doubaoMessage('TaskResult', '前半句'), incoming.promise]);
  const transport = await createDoubaoTransport(options);
  incoming.resolve(doubaoControl('SessionFinished'));
  const ending = transport.finish();
  await assert.rejects(ending, IncompleteAudioError);
  assert.equal(interruptions.length, 1);
  assert.equal(interruptions[0].partial, '前半句');
  assert.equal(socket.sent, 2);
});

test('Doubao delivers the original read error and refuses more audio after it', async () => {
  const incoming = Promise.withResolvers();
  const { interruptions, options } = doubaoRecording([doubaoMessage('TaskResult', '前半句'), incoming.promise]);
  const transport = await createDoubaoTransport(options);
  const error = new Error('语音连接已中断');
  incoming.reject(error);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(interruptions, [{ error, partial: '前半句' }]);
  assert.throws(() => transport.push(Uint8Array.of(1)), (cause) => cause === error);
  await assert.rejects(transport.finish(), (cause) => cause === error);
});

test('Doubao delivers the original audio packet write error', async () => {
  const error = new Error('写入音频帧失败');
  const { interruptions, options } = doubaoRecording([doubaoMessage('TaskResult', '前半句')], {
    send(bytes) { if (doubaoRequest(bytes).kind === 1) throw error; },
  });
  const transport = await createDoubaoTransport(options);
  transport.push(Uint8Array.of(1));
  assert.deepEqual(interruptions, [{ error, partial: '前半句' }]);
  await assert.rejects(transport.finish(), (cause) => cause === error);
});

test('Doubao accepts an upstream final after writing the local tail', { timeout: 1500 }, async () => {
  const final = Promise.withResolvers();
  const requests = [];
  const { interruptions, options } = doubaoRecording([final.promise], {
    send(bytes) { requests.push(doubaoRequest(bytes)); },
  });
  const transport = await createDoubaoTransport(options);
  transport.push(Uint8Array.of(1));
  const ending = transport.finish();
  await new Promise(setImmediate);
  assert.deepEqual(requests.slice(2), [
    { method: 'TaskRequest', kind: 1 },
    { method: 'TaskRequest', kind: 9 },
    { method: 'FinishSession', kind: 0 },
  ]);
  final.resolve(doubaoMessage('SessionFinished', '完整句子'));
  assert.equal(await ending, '完整句子');
  assert.deepEqual(interruptions, []);
});

for (const failAt of [undefined, 'tail', 'FinishSession']) {
  test(`Doubao waits for both tail writes when a successful final arrives${failAt ? ` before ${failAt} fails` : ''}`, { timeout: 1500 }, async () => {
    const incoming = Promise.withResolvers();
    const write = Promise.withResolvers();
    const { interruptions, options, socket } = doubaoRecording([incoming.promise], {
      send(bytes) {
        this.sent++;
        const { method, kind } = doubaoRequest(bytes);
        if (failAt === 'tail' ? kind !== 9 : method !== 'FinishSession') return;
        incoming.resolve(doubaoMessage('SessionFinished', '完整句子'));
        return write.promise;
      },
    });
    const transport = await createDoubaoTransport(options);
    const ending = transport.finish();
    assert.equal(transport.finish(), ending);
    await incoming.promise;
    assert.equal(socket.isOpen, true);
    if (failAt) {
      const error = new Error(`${failAt} 写入失败`);
      const rejected = assert.rejects(ending, (cause) => cause === error);
      write.reject(error);
      await rejected;
      assert.deepEqual(interruptions, [{ error, partial: '完整句子' }]);
    } else {
      write.resolve();
      assert.equal(await ending, '完整句子');
      assert.deepEqual(interruptions, []);
    }
    assert.equal(socket.sent, failAt === 'tail' ? 3 : 4);
    assert.equal(socket.isOpen, false);
  });
}

for (const cancel of ['close', 'abort']) {
  test(`Doubao ${cancel} suppresses a pending receive error`, async () => {
    const incoming = Promise.withResolvers();
    const { controller, interruptions, options, socket } = doubaoRecording([incoming.promise]);
    const transport = await createDoubaoTransport(options);
    const rejected = assert.rejects(transport.finish(), { message: '录音已取消' });
    if (cancel === 'abort') controller.abort();
    else transport.close();
    incoming.reject(new Error('语音连接已中断'));
    await rejected;
    assert.equal(socket.sent, 2);
    assert.deepEqual(interruptions, []);
    assert.equal(socket.isOpen, false);
  });
}

test('Doubao rejects a successful event name with an unsuccessful binary status', async () => {
  const bytes = new ProtoWriter().string(4, 'TaskStarted').varint(5, 500).finish();
  const { options, socket } = fixture({ async receive() { return { binary: true, bytes }; } });
  await assert.rejects(createDoubaoTransport(options), /语音服务未能开始识别/);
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
  await assert.rejects(createDoubaoTransport(options), /语音服务未能开始识别/);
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
  await assert.rejects(createDoubaoTransport(options), { message: '语音服务未能开始识别' });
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
  await assert.rejects(createDoubaoTransport(options), { message: '语音服务未能开始识别' });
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
  await assert.rejects(createDoubaoTransport(options), { message: '语音服务未能开始识别' });
  assert.equal(reads, 2);
  assert.equal(socket.sent, 1);
  assert.equal(socket.isOpen, false);
  assert.deepEqual(mutations, []);
});
