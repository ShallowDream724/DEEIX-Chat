import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const nextTurn = () => new Promise(setImmediate);
let fixture;

function mockOpus({ beforeOpen, beforeClose, encode, finish } = {}) {
  return {
    activeID: null,
    opens: [],
    closes: [],
    encoded: [],
    finished: [],
    async open(id) {
      this.opens.push(id);
      try {
        await beforeOpen?.(id);
      } catch (error) {
        this.activeID = null;
        throw error;
      }
      this.activeID = id;
    },
    async encode(id, pcm) {
      if (this.activeID !== id) return null;
      this.encoded.push({ id, pcm: pcm.slice() });
      return encode?.(pcm) ?? null;
    },
    async finish(id) {
      if (this.activeID !== id) return null;
      this.finished.push(id);
      try {
        return finish?.() ?? null;
      } finally {
        this.activeID = null;
      }
    },
    async close(id) {
      this.closes.push(id);
      await beforeClose?.(id);
      if (this.activeID === id) this.activeID = null;
    },
  };
}

const recognizer = {
  isRecognitionAvailable: () => true,
  requestPermissionsAsync: async () => ({ granted: true }),
  addListener(event, listener) {
    const listeners = fixture.nativeListeners;
    listeners.set(event, listener);
    return { remove: () => listeners.delete(event) };
  },
  start() { fixture.nativeListeners.get('start')(); },
  stop() { fixture.nativeStops++; },
  abort() { fixture.nativeListeners.get('end')?.(); },
};

const mocks = {
  'expo-crypto': { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
  react: {
    useState(value) { return [typeof value === 'function' ? value() : value, (next) => fixture.updates.push(next)]; },
    useRef: (current) => ({ current }),
    useCallback: (callback) => callback,
    useMemo: (callback) => callback(),
    useEffect: (effect) => fixture.cleanups.push(effect()),
    useLayoutEffect: (effect) => fixture.cleanups.push(effect()),
  },
  'react-native': {
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    Animated: { Value: class { setValue() {} }, timing: () => ({ start() {} }) },
    Platform: { OS: 'android', Version: 34 },
  },
  'expo-audio': {
    requestRecordingPermissionsAsync: async () => ({ granted: true }),
    useAudioStream({ onBuffer }) {
      fixture.pushAudio = (data = 32) => onBuffer({
        data: typeof data === 'number' ? new ArrayBuffer(data) : data,
        sampleRate: 16000,
        channels: 1,
      });
      return { stream: { async start() {}, stop() {} } };
    },
  },
  'expo-speech-recognition': { ExpoSpeechRecognitionModule: recognizer },
  'expo': {
    requireOptionalNativeModule: () => fixture.codec,
  },
  'expo-file-system': { File: class {}, FileMode: {}, Paths: {} },
  './attachments': { deleteCapture() {} },
  './speech-input-hint': { createSpeechInputHint: () => undefined },
  './android-direct-capture': { androidDirectCaptureFor: () => undefined, releaseWarmedDirect: () => {} },
};

globalThis.__deeixSpeechPreviewMocks = mocks;
const { outputFiles: [bundle] } = await build({
  stdin: { contents: "export { useVoiceComposer } from './useVoiceComposer';", resolveDir: fileURLToPath(new URL('.', import.meta.url)) },
  format: 'esm', platform: 'node', bundle: true, write: false,
  plugins: [{
    name: 'preview-native-mocks',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: 'mock' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({
        contents: Object.keys(mocks[path]).map((name) =>
          `export const ${name} = globalThis.__deeixSpeechPreviewMocks[${JSON.stringify(path)}].${name};`).join('\n'),
      }));
    },
  }],
});
const { useVoiceComposer } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);
delete globalThis.__deeixSpeechPreviewMocks;

const origin = 'https://speech.test';
const sessionID = 'test-segment';

class OfflineSocket {
  static OPEN = 1;
  readyState = OfflineSocket.OPEN;
  sent = [];

  constructor() { fixture.sockets.push(this); }

  send(data) { this.sent.push(data); }

  close() { this.readyState = 3; }

  receive(type, sequence, text, id = sessionID) {
    this.onmessage({ data: JSON.stringify({ type, sequence, text, session_id: id }) });
  }
}

function mockSocket(t) {
  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = OfflineSocket;
  t.after(() => { globalThis.WebSocket = originalWebSocket; });
}

function mount(t, provider, codec = mockOpus()) {
  const current = { updates: [], cleanups: [], nativeListeners: new Map(), nativeStops: 0, sockets: [], codec };
  fixture = current;
  const connection = {
    origin,
    async request(path, init) {
      if (path.endsWith('/capabilities')) return Response.json({ data: {
        selected_input_provider: provider, max_recording_duration_ms: 10000,
        asr: [{ id: provider, streaming: true, formats: ['opus'], max_duration_ms: 10000 }],
      } });
      if (path.endsWith('/asr/sessions')) return Response.json({ data: {
        id: sessionID, provider, max_duration_ms: 10000,
        ws_url: `/api/v1/speech/asr/sessions/${sessionID}/stream`,
      } });
      assert.equal(init?.method, 'DELETE');
      return new Response(null, { status: 204 });
    },
  };
  const voice = useVoiceComposer(connection, true, 'account');
  t.after(() => current.cleanups.forEach((cleanup) => cleanup?.()));
  return Object.assign(current, voice);
}

function recognitionResult(text, isFinal = false) {
  return { results: [{ transcript: text }], isFinal };
}

test('system recognition replaces its active segment, then finalizes once and rejects old events', async (t) => {
  const voice = mount(t, 'browser');
  assert.equal(voice.start(), true);
  await nextTurn();
  const previous = voice.nativeListeners.get('result');
  previous(recognitionResult('canceled'));
  assert.equal(voice.updates.at(-1), 'canceled');
  voice.cancel();
  assert.equal(voice.updates.at(-1), '');

  assert.equal(voice.start(), true);
  await nextTurn();
  const results = voice.nativeListeners.get('result');
  const separator = /^(zh|ja)(-|$)/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? '' : ' ';
  const count = voice.updates.length;
  previous(recognitionResult('late from canceled attempt'));
  assert.equal(voice.updates.length, count);
  results(recognitionResult('first', true));
  results(recognitionResult('second?'));
  results(recognitionResult('second'));
  assert.deepEqual(voice.updates.slice(-3), ['first', ['first', 'second?'].join(separator), ['first', 'second'].join(separator)]);

  const finishing = [voice.finish(), voice.finish()];
  await nextTurn();
  assert.equal(voice.nativeStops, 1);
  const finalizing = voice.updates.length;
  results(recognitionResult('second final', true));
  assert.equal(voice.updates.length, finalizing);
  voice.nativeListeners.get('end')();
  results(recognitionResult('after end', true));
  const final = ['first', 'second final'].join(separator);
  assert.deepEqual(await Promise.all(finishing), [final, final]);
  assert.equal(voice.updates.includes(final), false);
  assert.equal(await voice.finish(), '');
});

test('site streaming accepts ordered snapshots and finishes once without replaying partials', async (t) => {
  mockSocket(t);
  const voice = mount(t, 'relay');
  assert.equal(voice.start(), true);
  await nextTurn();
  const previous = voice.sockets[0];
  previous.receive('ready', 1);
  previous.receive('transcript', 2, 'canceled');
  assert.equal(voice.updates.at(-1), 'canceled');
  voice.cancel();
  assert.equal(voice.updates.at(-1), '');

  assert.equal(voice.start(), true);
  await nextTurn();
  const socket = voice.sockets[1];
  socket.receive('ready', 1);
  socket.receive('transcript', 2, 'one');
  socket.receive('transcript', 8, 'another session', 'other');
  socket.receive('transcript', 4, 'one two');
  socket.receive('transcript', 3, 'out of order');
  socket.receive('transcript', 4, 'duplicate');
  socket.receive('transcript', 5, '   ');
  previous.receive('transcript', 80, 'late from canceled socket');
  assert.deepEqual(voice.updates.slice(-2), ['one', 'one two']);
  await nextTurn();
  voice.pushAudio();

  const finishing = [voice.finish(), voice.finish()];
  await nextTurn();
  assert.deepEqual(socket.sent, ['{"type":"finish"}']);
  const finalizing = voice.updates.length;
  socket.receive('transcript', 6, 'late partial');
  socket.receive('final', 7, 'final text');
  socket.receive('transcript', 8, 'after final');
  assert.equal(voice.updates.length, finalizing);
  assert.deepEqual(await Promise.all(finishing), ['final text', 'final text']);
  assert.equal(voice.updates.includes('final text'), false);
  assert.equal(await voice.finish(), '');
});

test('site streaming waits for Opus and WebSocket, then sends early PCM and flush packets in order', async (t) => {
  mockSocket(t);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const packets = (...ids) => Uint8Array.from(ids.flatMap((id) => [2, 0, 0x98, id])).buffer;
  const opening = Promise.withResolvers();
  const codec = mockOpus({ beforeOpen: () => opening.promise, encode: () => packets(1, 2, 3), finish: () => packets(4, 5) });
  const voice = mount(t, 'relay', codec);
  assert.equal(voice.start(), true);
  await nextTurn();
  assert.equal(codec.opens.length, 1);
  const socket = voice.sockets[0];
  const samples = Int16Array.from({ length: 3 * 320 + 1 }, (_, i) => i - 500);
  voice.pushAudio(samples.buffer);
  const finishing = voice.finish();
  socket.receive('ready', 1);
  await nextTurn();
  assert.deepEqual(codec.encoded, []);
  assert.deepEqual(socket.sent, []);

  opening.resolve();
  await nextTurn();
  assert.deepEqual(codec.encoded, [{ id: codec.opens[0], pcm: new Uint8Array(samples.buffer) }]);
  assert.deepEqual(socket.sent, [Uint8Array.of(0x98, 1)]);
  for (let id = 2; id <= 5; id++) {
    now += 20;
    t.mock.timers.tick(20);
    await nextTurn();
    assert.deepEqual(socket.sent[id - 1], Uint8Array.of(0x98, id));
    assert.equal(socket.sent.length, id === 5 ? 6 : id);
  }
  assert.equal(socket.sent[5], '{"type":"finish"}');
  assert.deepEqual(codec.finished, codec.opens);
  assert.equal(codec.activeID, null);
  socket.receive('final', 2, 'complete');
  assert.equal(await finishing, 'complete');
});

test('site streaming reports a local audio error if Opus open fails after connection readiness', async (t) => {
  mockSocket(t);
  const opening = Promise.withResolvers();
  const codec = mockOpus({ beforeOpen: () => opening.promise });
  const voice = mount(t, 'relay', codec);
  assert.equal(voice.start(), true);
  await nextTurn();
  const socket = voice.sockets[0];
  socket.receive('ready', 1);
  voice.pushAudio();
  opening.reject(new Error('encoder unavailable'));
  await nextTurn();

  assert.ok(voice.updates.includes('此设备无法编码站点语音服务所需的音频格式'));
  assert.equal(socket.readyState, 3);
  assert.deepEqual(socket.sent, []);
  assert.deepEqual(codec.encoded, []);
  assert.deepEqual(codec.closes, []);
  assert.equal(codec.activeID, null);
});

test('audio captured while the site connection opens catches up without replaying the entire delay', async (t) => {
  mockSocket(t);
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const codec = mockOpus({ encode: pcm => new Uint8Array([1, 0, pcm[0]]).buffer });
  const voice = mount(t, 'relay', codec);
  assert.equal(voice.start(), true);
  await nextTurn();
  const socket = voice.sockets[0];
  for (let frame = 0; frame < 25; frame++) {
    now += 20;
    t.mock.timers.tick(20);
    voice.pushAudio(new Int16Array(320).fill(frame + 1).buffer);
  }
  socket.receive('ready', 1);
  const finished = voice.finish();
  await nextTurn();
  assert.ok(socket.sent.length <= 2, 'opening the connection must not dump the whole buffer');
  for (let elapsed = 0; elapsed < 350; elapsed += 10) {
    now += 10;
    t.mock.timers.tick(10);
    await nextTurn();
  }
  assert.deepEqual(socket.sent.filter(data => data instanceof Uint8Array).map(data => data[0]),
    Array.from({ length: 25 }, (_, index) => index + 1));
  assert.equal(socket.sent.at(-1), '{"type":"finish"}');
  socket.receive('final', 2, '完整尾句');
  assert.equal(await finished, '完整尾句');
});

test('site streaming reports a connection failure and releases a late Opus open', async (t) => {
  mockSocket(t);
  const opening = Promise.withResolvers();
  const codec = mockOpus({ beforeOpen: () => opening.promise });
  const voice = mount(t, 'relay', codec);
  assert.equal(voice.start(), true);
  await nextTurn();
  const socket = voice.sockets[0];
  voice.pushAudio();
  socket.onerror();
  await nextTurn();

  assert.ok(voice.updates.includes('无法连接语音服务'));
  assert.equal(socket.readyState, 3);
  assert.deepEqual(codec.closes, []);
  assert.deepEqual(codec.encoded, []);

  opening.resolve();
  await nextTurn();
  assert.deepEqual(codec.closes, codec.opens);
  assert.equal(codec.activeID, null);
  assert.deepEqual(socket.sent, []);
});

test('site streaming cancels a late Opus open and ignores its stale close during the next segment', async (t) => {
  mockSocket(t);
  const opening = Promise.withResolvers();
  const closing = Promise.withResolvers();
  const codec = mockOpus({
    beforeOpen: () => codec.opens.length === 1 ? opening.promise : undefined,
    beforeClose: (id) => id === codec.opens[0] ? closing.promise : undefined,
  });
  const voice = mount(t, 'relay', codec);
  assert.equal(voice.start(), true);
  await nextTurn();
  const canceled = voice.sockets[0];
  voice.pushAudio(128);
  voice.cancel();
  assert.equal(canceled.readyState, 3);
  assert.deepEqual(canceled.sent, ['{"type":"cancel"}']);
  assert.deepEqual(codec.closes, []);

  assert.equal(voice.start(), true);
  await nextTurn();
  const next = voice.sockets[1];
  next.receive('ready', 1);
  assert.equal(codec.opens.length, 1);
  opening.resolve();
  await nextTurn();

  const [oldID, newID] = codec.opens;
  assert.notEqual(newID, oldID);
  assert.deepEqual(codec.closes, [oldID]);
  assert.equal(codec.activeID, newID);
  closing.resolve();
  await nextTurn();
  assert.equal(codec.activeID, newID);

  const audio = Int16Array.of(100, -200, 300);
  voice.pushAudio(audio.buffer);
  const finishing = voice.finish();
  await nextTurn();
  assert.deepEqual(codec.encoded, [{ id: newID, pcm: new Uint8Array(audio.buffer) }]);
  assert.deepEqual(codec.finished, [newID]);
  assert.deepEqual(next.sent, ['{"type":"finish"}']);
  next.receive('final', 2, 'next segment');
  assert.equal(await finishing, 'next segment');
});
