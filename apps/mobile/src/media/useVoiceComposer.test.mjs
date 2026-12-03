import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const network = (provider = 'example') => ({
  selected_input_provider: provider,
  max_recording_duration_ms: 10000,
  asr: [{ id: provider, streaming: false, formats: ['wav'], max_duration_ms: 8000, max_bytes: 200000 }],
});
const system = { selected_input_provider: 'browser', max_recording_duration_ms: 10000, asr: [] };
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
const audio = { data: new ArrayBuffer(32), sampleRate: 16000, channels: 1 };
const storage = new Map();
let fixture;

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
  },
  'react-native': {
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    Animated: { Value: class { setValue() {} }, timing: () => ({ start() {} }) },
    Platform: { OS: 'android' },
  },
  'expo-crypto': {
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    digestStringAsync: async (algorithm, value) => createHash(algorithm).update(value).digest('hex'),
  },
  'expo-secure-store': {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked',
    getItemAsync: async (key) => storage.get(key) ?? null,
    setItemAsync: async (key, value) => { storage.set(key, value); },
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
    createStreamingCapture: () => { throw new Error('Unexpected streaming capture'); },
    createWaveCapture(_, session, draftID, duration) {
      fixture.events.push(['wave', session.provider, duration]);
      const current = fixture;
      return {
        duration,
        push: (buffer) => current.events.push(['transfer', buffer]),
        finish: async () => 'transcript',
        dispose() {},
      };
    },
  },
  './system-recognition': {
    async createSystemRecognition(duration) {
      fixture.events.push('system:start');
      return { duration, finish: async () => 'system transcript', dispose() {} };
    },
  },
};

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

function mount({ origin = 'https://speech.test', user = 'alice', policy = new Promise(() => {}), permission = { granted: true }, micReady } = {}) {
  const current = { events: [], state: [], cleanups: [], permission: Promise.resolve(permission), micReady };
  fixture = current;
  const session = {
    origin, user: { publicID: user }, sessionID: 'session',
    async request(path, init) {
      if (path.endsWith('/capabilities')) {
        current.events.push('policy:read');
        // Capabilities wait for the service unless this session is invalidated.
        return new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
          Promise.resolve(policy).then((data) => resolve(Response.json({ data })), reject);
        });
      }
      if (path.endsWith('/asr/sessions')) {
        const { provider } = JSON.parse(init.body);
        current.events.push(['session', provider]);
        return Response.json({ data: { id: 'speech', provider, max_duration_ms: 3500, max_bytes: 200000 } });
      }
      return new Response(null, { status: 204 });
    },
  };
  const voice = useVoiceComposer(session, true, session.sessionID, session);
  return Object.assign(current, voice, { unmount: () => {
    current.cleanups.forEach((cleanup) => cleanup?.());
    // Session shutdown normally clears the shared capabilities store.
    clearSessionReads(session);
  } });
}

test('restored hint retains a quick release before native readiness and awaits current policy and session', async () => {
  const first = mount({ policy: network('old') });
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
    policy.resolve(network('latest'));
    assert.equal(await transcript, 'transcript');
    assert.deepEqual(second.events.slice(-3), [['session', 'latest'], ['wave', 'latest', 3500], ['transfer', audio]]);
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
    const current = mount({ policy: network(), permission: permission.promise });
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
  const previous = mount({ user, policy: network() });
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

test('a fresh configuration starts the recorder without another capabilities request', async () => {
  const current = mount({ user: 'warm', policy: network() });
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

test('system policy can replace a network hint while microphone permission is pending', async () => {
  const first = mount({ user: 'switching', policy: network() });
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
