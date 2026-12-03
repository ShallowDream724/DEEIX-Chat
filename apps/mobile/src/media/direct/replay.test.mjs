import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// The capture adapter is where a refused device is retried. Two properties must
// hold and are easy to break: only *this* segment's preview may be cleared, and
// the replayed packets must be the whole segment in order. Resampling and the
// size limits are covered by the composer tests.

const storage = new Map();
// The codec returns one packet per PCM block, so the frame order is the encoding
// order, which is exactly what the replay assertion checks.
const codec = {
  async open() {},
  async encode(_id, pcm) {
    const out = new ArrayBuffer(4);
    new DataView(out).setUint16(0, 2, true);
    new Uint8Array(out).set([pcm[0], pcm[1] ?? 0], 2);
    return out;
  },
  async finish() { return null; },
  async close() {},
};

const mocks = {
  expo: { requireOptionalNativeModule: () => codec },
  'expo-audio': {},
  'react-native': { Platform: { OS: 'android' } },
  'expo-crypto': {
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    // A real digest: the store hashes the whole scope, so truncating would merge
    // accounts and hide the throttle behaviour under test.
    digestStringAsync: async (algorithm, value) => createHash(algorithm).update(value).digest('hex'),
  },
  'expo-secure-store': {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked',
    getItemAsync: async (key) => storage.get(key) ?? null,
    setItemAsync: async (key, value) => { storage.set(key, value); },
    deleteItemAsync: async (key) => { storage.delete(key); },
  },
  // Channel transports are replaced wholesale; each call pulls the next scripted
  // behaviour, so a case controls exactly what every attempt does.
  './wetype': { createWetypeTransport: async () => globalThis.__replay.next() },
  './doubao': { createDoubaoTransport: async () => globalThis.__replay.next() },
};

globalThis.__replay = { script: [], made: [] };
globalThis.__captureMocks = mocks;
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export { createDirectCapture } from './capture';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
  plugins: [{
    name: 'mock-native',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: 'm' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'm' }, ({ path }) => ({
        contents: Object.keys(mocks[path])
          .map((name) => `export const ${name} = globalThis.__captureMocks[${JSON.stringify(path)}].${name};`)
          .join('\n'),
      }));
    },
  }],
});
const { createDirectCapture } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);
delete globalThis.__captureMocks;

/** A transport whose finish behaviour the case scripts. */
function transport(onFinish) {
  return {
    ready: Promise.resolve(),
    pushes: [],
    closed: false,
    onSnapshot: () => {},
    push(packet) { this.pushes.push(packet); },
    finish: onFinish,
    close() { this.closed = true; },
  };
}

const refuse = async () => { throw new Error('语音服务拒识了本机设备'); };
const succeed = async () => 'final';

function fixture(script) {
  const made = [];
  globalThis.__replay = {
    made,
    next() {
      const behaviour = script[made.length];
      assert.ok(behaviour, 'unexpected extra attempt');
      const created = transport(behaviour);
      made.push(created);
      return created;
    },
  };
  const snapshots = [];
  return {
    made,
    snapshots,
    options: {
      provider: 'wetype',
      sessionID: 'session-1',
      duration: 30_000,
      signal: new AbortController().signal,
      origin: 'https://speech.test',
      userID: 'user-1',
      fail: () => {},
      onSnapshot: (text) => snapshots.push(text),
    },
  };
}

const pcm = (...values) => ({ data: new Int16Array(values).buffer, channels: 1, sampleRate: 16_000 });
/** Little-endian byte view of a 16-bit sample, which is what the codec receives. */
const bytes = (...values) => [...new Int16Array(values).buffer].slice(0, 2);

test('a refused device replays the whole segment after clearing only its own preview', async () => {
  const f = fixture([refuse, succeed]);
  const capture = await createDirectCapture(f.options);
  capture.push(pcm(1, 2));
  capture.push(pcm(3, 4));
  const text = await capture.finish();

  assert.equal(text, 'final');
  assert.equal(f.made.length, 2, 'one fresh transport for the retry');
  // Exactly one empty preview: the clear for this segment.
  assert.deepEqual(f.snapshots, ['']);
  const replayed = f.made[1].pushes;
  assert.equal(replayed.length, 2, 'both packets replayed');
  // The codec returns [first sample low byte, high byte] per packet.
  assert.deepEqual([...replayed[0]], [1, 0]);
  assert.deepEqual([...replayed[1]], [3, 0], 'order preserved');
  assert.ok(f.made[0].closed, 'the refused transport was closed');
  assert.ok(f.made[1].closed, 'the retry transport was closed too');
});

test('a plain failure does not replay and keeps the original message', async () => {
  const f = fixture([async () => { throw new Error('等待语音服务超时'); }]);
  const capture = await createDirectCapture(f.options);
  capture.push(pcm(9, 9));
  await assert.rejects(capture.finish(), /等待语音服务超时/);
  assert.equal(f.made.length, 1, 'no retry');
});

test('a throttled refusal reports the accurate message and does not replay', async () => {
  const f = fixture([refuse, succeed, refuse]);
  f.options.userID = 'throttled-user';

  const first = await createDirectCapture(f.options);
  first.push(pcm(1, 1));
  await first.finish();
  assert.equal(f.made.length, 2, 'the first refusal replaced the device and replayed');

  // The replacement stamp is fresh, so this refusal cannot replace again.
  const second = await createDirectCapture(f.options);
  second.push(pcm(2, 2));
  await assert.rejects(second.finish(), /请稍后再说一次/);
  assert.equal(f.made.length, 3, 'throttled: no third transport');
});
