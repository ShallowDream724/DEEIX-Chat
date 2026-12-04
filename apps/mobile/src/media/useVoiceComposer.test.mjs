import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

// Composer tests that exercise both relay and direct routing. The direct
// capture adapter is stubbed at the module boundary; the protocol internals are
// covered by the direct/* suites.
const network = (provider = 'wetype', extra = {}) => ({
  selected_input_provider: provider,
  max_recording_duration_ms: 10000,
  asr: [{ id: provider, streaming: true, formats: ['opus'], max_duration_ms: 8000, max_bytes: 200000, android_transport: 'direct', ...extra }],
});
const system = { selected_input_provider: 'browser', max_recording_duration_ms: 10000, asr: [] };
const relay = (provider = 'wetype') => ({
  selected_input_provider: provider,
  max_recording_duration_ms: 10000,
  asr: [{ id: provider, streaming: true, formats: ['opus'], max_duration_ms: 8000, max_bytes: 200000, android_transport: 'relay' }],
});
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const audio = { data: new ArrayBuffer(32), sampleRate: 16000, channels: 1 };
const storage = new Map();
let fixture;
let warmReleases = 0;

const mocks = {
  react: {
    useState(value) {
      const state = fixture.state;
      return [typeof value === 'function' ? value() : value, (next) => state.push(next)];
    },
    useRef: (current) => ({ current }),
    useCallback: (callback) => callback,
    useMemo: (callback) => callback(),
    useEffect: (effect) => fixture.cleanups.push(effect()),
    useLayoutEffect: (effect) => fixture.cleanups.push(effect()),
    createRef: () => ({ current: null }),
  },
  'react-native': {
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    Animated: { Value: class { setValue() {} }, timing: () => ({ start() {} }) },
    Platform: { OS: 'android' },
    TurboModuleRegistry: { get: () => null, getEnforcing: () => ({}) },
    NativeEventEmitter: class { addListener() { return { remove() {} }; } },
    NativeModules: {},
  },
  'expo-modules-core': {
    requireNativeModule: () => ({}),
    requireOptionalNativeModule: () => null,
    EventEmitter: class {},
  },
  'expo-crypto': {
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    digestStringAsync: async (algorithm, value) => createHash(algorithm).update(value).digest('hex'),
    getRandomValues: (bytes) => globalThis.crypto.getRandomValues(bytes),
    randomUUID,
  },
  'expo-secure-store': {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked',
    getItemAsync: async (key) => storage.get(key) ?? null,
    setItemAsync: async (key, value) => { storage.set(key, value); },
  },
  'expo': {
    requireOptionalNativeModule: () => null,
  },
  'expo-audio': {
    requestRecordingPermissionsAsync() {
      fixture.events.push('permission');
      return fixture.permission;
    },
    useAudioStream({ onBuffer }) {
      const current = fixture;
      current.deliver = onBuffer;
      return { stream: {
        async start() {
          current.events.push('mic:start');
          await current.micReady;
        },
        stop() { current.events.push('mic:stop'); },
      } };
    },
  },
  './speech-capture': {
    createStreamingCapture: async () => { fixture.events.push('relay:stream'); return relayCapture(); },
    createWaveCapture: () => { fixture.events.push('relay:wave'); return relayCapture(); },
  },
  './android-direct-capture': {
    androidDirectCaptureFor: (provider) => !['wetype', 'doubao-ime'].includes(provider) ? undefined : async (options) => {
      fixture.events.push(['direct', options.sessionID ? 'session' : 'no-session']);
      // Expose the live options so a case can drive snapshots and finish.
      fixture.direct = options;
      if (fixture.directReady) await fixture.directReady;
      return {
        duration: options.duration,
        push: (buffer) => fixture.events.push(['direct:push', buffer]),
        stop() {},
        async finish() {
          fixture.events.push('direct:finish');
          if (fixture.directFinishError) throw fixture.directFinishError;
          return fixture.directText ?? 'direct transcript';
        },
        dispose() { fixture.events.push('direct:dispose'); },
      };
    },
    releaseWarmedDirect: () => { warmReleases++; },
  },
  'expo-speech-recognition': {
    ExpoSpeechRecognitionModule: {
      isRecognitionAvailable: () => true,
      requestPermissionsAsync: async () => ({ granted: true }),
      addListener(event, callback) {
        const listeners = fixture.systemListeners;
        listeners.set(event, callback);
        return { remove: () => listeners.delete(event) };
      },
      start() {
        fixture.events.push('system:start');
        if (fixture.systemAtStart) fixture.systemAtStart(fixture.emitSystem);
        else {
          fixture.emitSystem('start');
          fixture.emitSystem('result', { results: [{ transcript: 'system transcript' }], isFinal: true });
        }
      },
      stop() {
        fixture.systemStops++;
        if (!fixture.deferSystemEnd) fixture.emitSystem('end');
      },
      abort() {
        fixture.systemAborts++;
        if (!fixture.deferAbortEnd) fixture.emitSystem('end');
      },
    },
  },
};

function relayCapture() {
  const current = fixture;
  return {
    duration: 1000,
    push: (buffer) => current.events.push(['transfer', buffer]),
    finish: async () => 'transcript',
    dispose() {},
  };
}

globalThis.__deeixVoiceTestMocks = mocks;
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export { useVoiceComposer } from './useVoiceComposer'; export { clearSessionReads } from '../session/session-read-cache';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
  plugins: [{
    name: 'mock-native-voice',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: 'voice-mock' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'voice-mock' }, ({ path }) => ({
        contents: Object.keys(mocks[path]).map((name) =>
          `export const ${name} = globalThis.__deeixVoiceTestMocks[${JSON.stringify(path)}].${name};`).join('\n'),
      }));
    },
  }],
});
const { useVoiceComposer, clearSessionReads } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);
delete globalThis.__deeixVoiceTestMocks;

function mount({ origin = 'https://speech.test', user = 'alice', policy = new Promise(() => {}), permission = { granted: true }, micReady, systemAtStart, enabled = true } = {}) {
  const systemListeners = new Map();
  const emitSystem = (event, data) => systemListeners.get(event)?.(data);
  const current = {
    events: [], state: [], cleanups: [], permission: Promise.resolve(permission), micReady,
    systemAtStart, systemListeners, emitSystem, systemStops: 0, systemAborts: 0,
  };
  fixture = current;
  const session = {
    origin, user: { publicID: user }, sessionID: 'session',
    async request(path, init) {
      if (path.endsWith('/capabilities')) {
        current.events.push('policy:read');
        return new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
          Promise.resolve(policy).then((data) => resolve(Response.json({ data })), reject);
        });
      }
      if (path.endsWith('/asr/sessions')) {
        const { provider, client_platform } = JSON.parse(init.body);
        assert.equal(client_platform, 'android');
        current.events.push(['session', provider]);
        if (current.openSession) return Response.json({ data: await current.openSession() });
        return Response.json({ data: { id: 'speech', provider, max_duration_ms: 3500, max_bytes: 200000 } });
      }
      if (init?.method === 'DELETE') current.events.push(['release', path.split('/').at(-1)]);
      return new Response(null, { status: 204 });
    },
  };
  const voice = useVoiceComposer(session, enabled, session.sessionID, session);
  return Object.assign(current, voice, { unmount: () => {
    current.cleanups.forEach((cleanup) => cleanup?.());
    clearSessionReads(session);
  } });
}

test('direct recording gets its session ID without global crypto', async () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  const current = mount({ user: 'no-global-crypto', policy: network() });
  try {
    await nextTurn();
    assert.equal(current.start(), true);
    await nextTurn();
    assert.match(current.direct?.sessionID ?? '', /^[\da-f]{8}-[\da-f-]{27}$/i);
  } finally {
    current.unmount();
    if (saved) Object.defineProperty(globalThis, 'crypto', saved);
    else delete globalThis.crypto;
  }
});

test('restored hint retains a quick release before native readiness and awaits current policy and session', async () => {
  const first = mount({ policy: relay('old') });
  await nextTurn();
  first.unmount();
  const policy = Promise.withResolvers();
  const mic = Promise.withResolvers();
  const second = mount({ policy: policy.promise, micReady: mic.promise });
  try {
    await nextTurn();
    assert.equal(second.start(), true);
    await nextTurn();
    assert.deepEqual(second.events, ['policy:read', 'permission', 'mic:start']);
    second.deliver(audio);
    const transcript = second.finish();
    mic.resolve();
    await nextTurn();
    assert.equal(second.events.at(-1), 'mic:stop');
    policy.resolve(relay('latest'));
    assert.equal(await transcript, 'transcript');
    assert.deepEqual(second.events.slice(-3), [['session', 'latest'], 'relay:stream', ['transfer', audio]]);
  } finally { second.unmount(); }
});

test('other users and sites wait for policy and preserve native system recognition', async () => {
  for (const account of [{ user: 'bob' }, { origin: 'https://other.test' }]) {
    const policy = Promise.withResolvers();
    const current = mount({ ...account, policy: policy.promise });
    try {
      await nextTurn();
      assert.equal(current.start(), true);
      await nextTurn();
      assert.deepEqual(current.events, ['policy:read', 'permission']);
      policy.resolve(system);
      await nextTurn();
      assert.equal(await current.finish(), 'system transcript');
      assert.equal(current.events.at(-1), 'system:start');
    } finally { current.unmount(); }
  }
});

test('denied permission and release during the request leave the microphone and speech session unopened', async () => {
  for (const release of [false, true]) {
    const permission = Promise.withResolvers();
    const current = mount({ policy: relay(), permission: permission.promise });
    try {
      await nextTurn();
      assert.equal(current.start(), true);
      if (release) assert.equal(await current.finish(), '');
      permission.resolve({ granted: release });
      await nextTurn();
      assert.equal(current.events.includes('permission'), true);
      assert.ok(current.events.every((event) => event === 'policy:read' || event === 'permission'));
    } finally { current.unmount(); }
  }
});

test('a network hint superseded by system policy discards locally buffered audio and preserves the next attempt', async () => {
  const user = 'changed-network';
  const previous = mount({ user, policy: relay() });
  await nextTurn();
  previous.unmount();
  const policy = Promise.withResolvers();
  const current = mount({ user, policy: policy.promise });
  try {
    await nextTurn();
    assert.equal(current.start(), true);
    await nextTurn();
    current.deliver(audio);
    policy.resolve(system);
    await nextTurn();
    assert.equal(current.state.includes('语音输入服务已更改，请重新录制'), true);
    assert.deepEqual(current.events, ['policy:read', 'permission', 'mic:start', 'mic:stop']);
    assert.equal(current.start(), true);
    await nextTurn();
    assert.equal(await current.finish(), 'system transcript');
    assert.equal(current.events.at(-1), 'system:start');
  } finally { current.unmount(); }
});

test('a speech touch preloads stale routing once without opening a microphone or a session', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const current = mount({ user: 'prefetch', policy: relay() });
  try {
    await nextTurn();
    now += 16000;
    current.prepare();
    current.prepare();
    await nextTurn();
    assert.deepEqual(current.events, ['policy:read', 'policy:read']);
    assert.equal(current.start(), true);
    await nextTurn();
    assert.equal(current.events.filter(event => event === 'policy:read').length, 2);
    assert.ok(current.events.includes('mic:start'));
    assert.equal(await current.finish(), 'transcript');
  } finally { current.unmount(); }
});

test('a fresh configuration starts the recorder without another capabilities request', async () => {
  const current = mount({ user: 'warm', policy: relay() });
  try {
    await nextTurn();
    current.start();
    await nextTurn();
    current.deliver(audio);
    assert.equal(await current.finish(), 'transcript');
    assert.equal(current.events.filter((event) => event === 'policy:read').length, 1);
    assert.ok(current.events.indexOf('mic:start') < current.events.findIndex((event) => Array.isArray(event) && event[0] === 'session'));
  } finally { current.unmount(); }
});

test('a relay ticket arriving after cancel is released once and never receives the next recording', async () => {
  const voice = mount({ policy: relay() });
  const first = Promise.withResolvers();
  let requests = 0;
  voice.openSession = () => ++requests === 1 ? first.promise : { id: 'new', provider: 'wetype' };
  try {
    await nextTurn();
    voice.start();
    await nextTurn();
    voice.deliver(audio);
    voice.cancel();
    voice.start();
    await nextTurn();
    first.resolve({ id: 'old', provider: 'wetype' });
    await nextTurn();
    voice.deliver(audio);
    assert.equal(await voice.finish(), 'transcript');
    assert.deepEqual(voice.events.filter(e => Array.isArray(e) && e[0] === 'release'), [['release', 'old']]);
    assert.equal(voice.events.filter(e => e === 'relay:stream').length, 1);
    assert.deepEqual(voice.events.filter(e => Array.isArray(e) && e[0] === 'transfer'), [['transfer', audio]]);
  } finally { first.resolve({ id: 'old', provider: 'wetype' }); voice.unmount(); }
});

test('authorized capture can deliver the first buffer and preview before native start resolves', async () => {
  const mic = Promise.withResolvers();
  const current = mount({ user: 'first-buffer', policy: network(), micReady: mic.promise });
  const previews = [];
  try {
    await nextTurn();
    assert.equal(current.start(text => previews.push(text)), true);
    await nextTurn();
    current.deliver(audio);
    assert.ok(current.events.some(event => Array.isArray(event) && event[0] === 'direct:push'));
    current.direct.onSnapshot('首');
    assert.deepEqual(previews, ['首']);
    mic.resolve();
    assert.equal(await current.finish(), 'direct transcript');
  } finally { mic.resolve(); current.unmount(); }
});

test('system policy can replace a network hint while microphone permission is pending', async () => {
  const first = mount({ user: 'switching', policy: relay() });
  await nextTurn();
  first.unmount();
  const policy = Promise.withResolvers();
  const permission = Promise.withResolvers();
  const current = mount({ user: 'switching', policy: policy.promise, permission: permission.promise });
  try {
    await nextTurn();
    assert.equal(current.start(), true);
    policy.resolve(system);
    await nextTurn();
    permission.resolve({ granted: true });
    await nextTurn();
    assert.equal(await current.finish(), 'system transcript');
    assert.deepEqual(current.events, ['policy:read', 'permission', 'system:start']);
  } finally { current.unmount(); }
});

test('stopping after actual PCM reaches the recognizer finalizes before a delayed native start acknowledgement', async () => {
  const mic = Promise.withResolvers();
  const current = mount({ user: 'delayed-recorder-ack', policy: relay(), micReady: mic.promise });
  try {
    await nextTurn();
    assert.equal(current.start(), true);
    await nextTurn();
    current.deliver(audio);
    let text;
    const finished = current.finish().then(result => { text = result; });
    await nextTurn();
    assert.equal(text, 'transcript');
    assert.equal(current.start(), false, 'the old recorder must be stopped before a new capture');
    mic.resolve();
    await nextTurn();
    assert.equal(current.events.filter(event => event === 'mic:stop').length, 1);
    await finished;
  } finally { mic.resolve(); current.unmount(); }
});

test('the first PCM arms the recording time limit even while native start is pending', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mic = Promise.withResolvers();
  const current = mount({ user: 'late-ack-timed', policy: relay(), micReady: mic.promise });
  try {
    await nextTurn();
    current.start();
    await nextTurn();
    current.deliver(audio);
    t.mock.timers.tick(3500);
    assert.ok(current.state.includes('limit'));
  } finally { mic.resolve(); current.unmount(); }
});

test('recording stops at its configured limit while both native start and recognition are pending', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mic = Promise.withResolvers();
  const recognizer = Promise.withResolvers();
  const voice = mount({ user: 'delayed-capture', policy: network('wetype', { max_duration_ms: 1000 }), micReady: mic.promise });
  voice.directReady = recognizer.promise;
  try {
    await nextTurn();
    voice.start();
    await nextTurn();
    voice.deliver(audio);
    t.mock.timers.tick(1000);
    assert.ok(voice.state.includes('limit'));
    voice.deliver(audio);
    recognizer.resolve();
    mic.resolve();
    await nextTurn();
    assert.deepEqual(voice.events.filter(e => Array.isArray(e) && e[0] === 'direct:push'), [['direct:push', audio]]);
    assert.equal(await voice.finish(), 'direct transcript');
  } finally { mic.resolve(); recognizer.resolve(); voice.unmount(); }
});

test('system recognition preserves final text when the native microphone naturally ends', async () => {
  for (const event of ['end', 'no-speech', 'speech-timeout']) {
    const voice = mount({ user: `system-${event}`, policy: system });
    try {
      await nextTurn();
      voice.start();
      await nextTurn();
      assert.ok(voice.state.includes('recording'));
      if (event !== 'end') voice.emitSystem('error', { error: event });
      voice.emitSystem('end');
      assert.ok(voice.state.includes('end'));
      assert.equal(await voice.finish(), 'system transcript');
      assert.equal(voice.systemStops, 0);
      assert.equal(voice.systemAborts, 0);
    } finally { voice.unmount(); }
  }
});

test('system recognition handles start and natural end before capture has returned', async () => {
  const voice = mount({ user: 'system-start-end', policy: system, systemAtStart(emit) {
    emit('start');
    emit('result', { results: [{ transcript: 'system transcript' }], isFinal: true });
    emit('end');
  } });
  try {
    await nextTurn();
    voice.start();
    await nextTurn();
    assert.ok(voice.state.includes('end'));
    assert.equal(await voice.finish(), 'system transcript');
  } finally { voice.unmount(); }
});

test('system recognition ending before start returns to idle and permits another attempt', async () => {
  for (const event of ['end', 'no-speech']) {
    const voice = mount({ user: `system-unstarted-${event}`, policy: system, systemAtStart(emit) {
      if (event !== 'end') emit('error', { error: event });
      emit('end');
    } });
    try {
      await nextTurn();
      voice.start();
      await nextTurn();
      assert.equal(voice.state.includes('recording'), false);
      assert.ok(voice.state.includes('idle'));
      assert.ok(voice.state.includes('系统语音识别未能启动，请重试'));
      assert.equal(voice.start(), true);
    } finally { voice.unmount(); }
  }
});

test('system recognition end does not preempt a requested finish or reach another attempt', async () => {
  const voice = mount({ user: 'system-explicit-finish', policy: system });
  try {
    await nextTurn();
    voice.start();
    await nextTurn();
    voice.deferSystemEnd = true;
    const previousEnd = voice.systemListeners.get('end');
    const transcript = voice.finish();
    await nextTurn();
    assert.equal(voice.systemStops, 1);
    previousEnd();
    assert.equal(await transcript, 'system transcript');
    assert.equal(voice.start(), true);
    await nextTurn();
    previousEnd();
    assert.equal(voice.state.includes('end'), false);
  } finally { voice.unmount(); }
});

test('a cancelled system recording drains its native end before another recording starts', async () => {
  const voice = mount({ user: 'system-cancel-tail', policy: system });
  try {
    await nextTurn();
    voice.start();
    await nextTurn();
    voice.deferAbortEnd = true;
    voice.cancel();
    assert.equal(voice.start(), true);
    await nextTurn();
    assert.equal(voice.events.filter((event) => event === 'system:start').length, 1);
    voice.emitSystem('end');
    await nextTurn();
    assert.equal(voice.events.filter((event) => event === 'system:start').length, 2);
    assert.equal(voice.state.includes('end'), false);
    assert.equal(await voice.finish(), 'system transcript');
  } finally { voice.unmount(); }
});

test('a recording limit stops native input and retains its reason through native end', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const voice = mount({ user: 'system-duration', policy: system });
  try {
    await nextTurn();
    voice.start();
    await nextTurn();
    t.mock.timers.tick(system.max_recording_duration_ms);
    assert.equal(voice.systemStops, 1);
    assert.ok(voice.state.includes('limit'));
    assert.equal(voice.state.includes('end'), false);
    assert.equal(await voice.finish(), 'system transcript');
  } finally { voice.unmount(); }
});

test('stopping a tap during preparation quietly leaves the system microphone unopened', async () => {
  const policy = Promise.withResolvers();
  const voice = mount({ user: 'system-stop-preparing', policy: policy.promise });
  try {
    voice.start();
    assert.equal(await voice.finish({ silentIfPreparing: true }), '');
    policy.resolve(system);
    await nextTurn();
    assert.ok(voice.state.includes('idle'));
    assert.equal(voice.state.some((value) => typeof value === 'string' && value.startsWith('录音尚未开始')), false);
    assert.equal(voice.events.includes('system:start'), false);
  } finally { voice.unmount(); }
});

test('a direct channel records locally without opening a DEEIX session', async () => {
  const current = mount({ user: 'direct', policy: network() });
  try {
    await nextTurn();
    assert.equal(current.start(), true);
    await nextTurn();
    current.deliver(audio);
    assert.equal(await current.finish(), 'direct transcript');
    // The direct path must never create or upload through DEEIX.
    assert.equal(current.events.some((event) => Array.isArray(event) && event[0] === 'session'), false);
    assert.equal(current.events.includes('relay:stream'), false);
    assert.equal(current.events.includes('direct:finish'), true);
    // Buffered audio recorded before the handshake resolved is still delivered.
    assert.deepEqual(current.events.filter((event) => Array.isArray(event) && event[0] === 'direct:push'), [['direct:push', audio]]);
  } finally { current.unmount(); }
});

test('a direct channel uses a fresh identifier per attempt and releases on completion', async () => {
  const current = mount({ user: 'direct-id', policy: network('doubao-ime') });
  try {
    await nextTurn();
    current.start();
    await nextTurn();
    const firstID = current.direct.sessionID;
    assert.match(firstID, /^[0-9a-f-]{36}$/);
    current.deliver(audio);
    await current.finish();
    assert.equal(current.events.includes('direct:dispose'), true);
    assert.equal(current.start(), true);
    await nextTurn();
    assert.notEqual(current.direct.sessionID, firstID);
  } finally { current.unmount(); }
});

test('foreground scope teardown releases the warm connection owned by a completed attempt', async () => {
  const inactive = mount({ user: 'old-disabled', enabled: false });
  const voice = mount({ user: 'direct-owner', policy: network() });
  const before = warmReleases;
  try {
    await nextTurn();
    voice.start();
    await nextTurn();
    assert.equal(await voice.finish(), 'direct transcript');
    inactive.unmount();
    assert.equal(warmReleases, before);
  } finally { voice.unmount(); }
  assert.equal(warmReleases, before + 1);
});

test('cancelling a direct attempt disposes the capture and drops the snapshot', async () => {
  const current = mount({ user: 'direct-cancel', policy: network() });
  try {
    await nextTurn();
    current.start();
    await nextTurn();
    current.direct.onSnapshot('部分文字');
    await nextTurn();
    assert.equal(current.state.includes('部分文字'), true);
    current.cancel();
    assert.equal(current.events.includes('direct:dispose'), true);
    assert.equal(current.events.includes('direct:finish'), false);
    // Retiring clears the preview so the next segment starts blank.
    assert.equal(current.state.at(-1), '');
  } finally { current.unmount(); }
});

test('a direct failure reports the upstream message and keeps later attempts usable', async () => {
  const current = mount({ user: 'direct-fail', policy: network() });
  try {
    await nextTurn();
    current.start();
    await nextTurn();
    current.directFinishError = new Error('语音连接已中断，请重试');
    current.deliver(audio);
    assert.equal(await current.finish(), '');
    assert.equal(current.state.includes('语音连接已中断，请重试'), true);
    assert.equal(current.events.includes('direct:dispose'), true);
    current.directFinishError = undefined;
    assert.equal(current.events.some(event => Array.isArray(event) && event[0] === 'session'), false);
    assert.equal(current.start(), true);
    await nextTurn();
    assert.equal(await current.finish(), 'direct transcript');
  } finally { current.unmount(); }
});

test('a direct interruption stops the microphone and preserves the supplied text before a retry', async () => {
  const current = mount({ user: 'direct-interrupted', policy: network() });
  const previews = [];
  try {
    await nextTurn();
    assert.equal(current.start((text) => previews.push(text)), true);
    await nextTurn();
    const interrupted = current.direct;
    interrupted.onSnapshot('临时预览');
    interrupted.fail(new Error('语音连接已中断'), '已保留的片段');
    assert.deepEqual(previews, ['临时预览', '已保留的片段']);
    assert.equal(interrupted.signal.aborted, true);
    assert.deepEqual(current.events.slice(-2), ['mic:stop', 'direct:dispose']);
    assert.ok(current.state.includes('idle'));
    assert.ok(current.state.includes('语音连接已中断'));

    assert.equal(current.start(), true);
    await nextTurn();
    interrupted.fail(new Error('旧连接中断'), '迟到片段');
    assert.deepEqual(previews, ['临时预览', '已保留的片段']);
    assert.equal(current.direct.signal.aborted, false);
    assert.equal(await current.finish(), 'direct transcript');
  } finally { current.unmount(); }
});

test('an explicit metered route opens a DEEIX session', async () => {
  const current = mount({ user: 'direct-relay', policy: relay('wetype') });
  try {
    await nextTurn();
    current.start();
    await nextTurn();
    current.deliver(audio);
    assert.equal(await current.finish(), 'transcript');
    assert.equal(current.events.includes('relay:stream'), true);
    assert.deepEqual(current.events.filter((event) => Array.isArray(event) && event[0] === 'session'), [['session', 'wetype']]);
  } finally { current.unmount(); }
});

for (const provider of ['wetype', 'doubao-ime']) {
  test(`an ambiguous legacy policy never sends ${provider} audio to DEEIX`, async () => {
    const current = mount({ user: 'legacy', policy: network(provider, { android_transport: undefined }) });
    try {
      await nextTurn();
      current.start();
      await nextTurn();
      assert.ok(current.state.includes('站点未提供语音连接方式，请联系管理员更新 DEEIX 服务端'));
      assert.deepEqual(current.events, ['policy:read']);
    } finally { current.unmount(); }
  });
}

test('switching provider after capture started keeps the buffered audio for the new attempt', async () => {
  // First attempt warms the hint so the second one starts the microphone before
  // the policy arrives; that is the state where a provider switch matters.
  const warm = mount({ user: 'direct-switch', policy: network() });
  await nextTurn();
  warm.unmount();
  const policy = Promise.withResolvers();
  const current = mount({ user: 'direct-switch', policy: policy.promise });
  try {
    await nextTurn();
    current.start();
    await nextTurn();
    assert.deepEqual(current.events, ['policy:read', 'permission', 'mic:start']);
    current.deliver(audio);
    policy.resolve(system);
    await nextTurn();
    assert.equal(current.state.includes('语音输入服务已更改，请重新录制'), true);
    assert.deepEqual(current.events, ['policy:read', 'permission', 'mic:start', 'mic:stop']);
    current.start();
    await nextTurn();
    assert.equal(await current.finish(), 'system transcript');
    assert.equal(current.events.at(-1), 'system:start');
  } finally { current.unmount(); }
});

