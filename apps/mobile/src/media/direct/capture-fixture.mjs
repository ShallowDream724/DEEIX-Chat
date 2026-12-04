import assert from 'node:assert/strict';
import { createHash, randomFillSync } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const storage = new Map();
// Match Android's session ownership rule. The packet contents are synthetic.
const codec = {
  activeID: null,
  async open(id) { this.activeID = id; },
  async encode(id, pcm) {
    if (id !== this.activeID) return null;
    const out = new ArrayBuffer(4);
    new DataView(out).setUint16(0, 2, true);
    new Uint8Array(out).set([pcm[0], pcm[1] ?? 0], 2);
    return out;
  },
  async finish(id) {
    if (id === this.activeID) this.activeID = null;
    return null;
  },
  async close(id) { if (id === this.activeID) this.activeID = null; },
};

const mocks = {
  expo: { requireOptionalNativeModule: () => codec },
  'expo-audio': {},
  'expo-file-system': { File: class {}, FileMode: {}, Paths: {} },
  'react-native': { Platform: { OS: 'android' } },
  'expo-crypto': {
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    digestStringAsync: async (algorithm, value) => createHash(algorithm).update(value).digest('hex'),
    getRandomValues: randomFillSync,
  },
  'expo-secure-store': {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked',
    getItemAsync: async (key) => storage.get(key) ?? null,
    setItemAsync: async (key, value) => { storage.set(key, value); },
    deleteItemAsync: async (key) => { storage.delete(key); },
  },
  // Channel transports are replaced wholesale; each call pulls the next scripted
  // behaviour, so a case controls exactly what every attempt does.
  './wetype': { createWetypeTransport: async (options) => globalThis.__offlineCapture.next(options) },
  './doubao': { createDoubaoTransport: async (options) => globalThis.__offlineCapture.next(options) },
  './attachments': { deleteCapture() {} },
};

globalThis.__captureMocks = mocks;
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `
      export { createDirectCapture } from './capture';
      export { createStreamingCapture } from '../speech-capture';
      export { IncompleteAudioError } from './transport';
    `,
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
const source = bundle.text + '\n//# sourceURL=deeix-offline-capture-fixture.mjs';
const { createDirectCapture, createStreamingCapture, IncompleteAudioError } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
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
  codec.activeID = null;
  const made = [];
  globalThis.__offlineCapture = {
    made,
    async next(options) {
      const behaviour = script[made.length];
      assert.ok(behaviour, 'unexpected extra attempt');
      const created = transport(behaviour);
      made.push(created);
      if (behaviour.handshake) await behaviour.handshake(options, created);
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

export { codec, createDirectCapture, createStreamingCapture, fixture, IncompleteAudioError, pcm, refuse, storage, succeed, transport };
