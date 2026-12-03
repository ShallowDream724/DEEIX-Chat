import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const storage = new Map();
const mocks = {
  'expo-crypto': {
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    digestStringAsync: async (algorithm, value) => createHash(algorithm).update(value).digest('hex'),
  },
  'expo-secure-store': {
    WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'unlocked',
    getItemAsync: async (key) => storage.get(key) ?? null,
    setItemAsync: async (key, value) => { storage.set(key, value); },
    deleteItemAsync: async (key) => { storage.delete(key); },
  },
};

globalThis.__identityMocks = mocks;
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export * from './identity';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
  plugins: [{
    name: 'mock-native',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: 'm' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'm' }, ({ path }) => ({
        contents: Object.keys(mocks[path]).map((name) => `export const ${name} = globalThis.__identityMocks[${JSON.stringify(path)}].${name};`).join('\n'),
      }));
    },
  }],
});
const api = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);
delete globalThis.__identityMocks;

const scope = (name) => ({ provider: 'doubao-ime', origin: 'https://speech.test', userID: name });

/** Resolves the storage key this store owns, by diffing around a save. */
async function keyOf(store, name) {
  const before = new Set(storage.keys());
  const probe = `probe-${name}`;
  await store.save({ deviceID: probe });
  const key = [...storage.keys()].find((entry) => !before.has(entry));
  assert.ok(key, 'store wrote a key');
  return key;
}

test('an identity round trips through the store', async () => {
  const store = api.createDirectIdentityStore(scope('round-trip').provider, scope('round-trip').origin, scope('round-trip').userID);
  assert.equal(await store.load(), undefined);
  await store.save({ deviceID: 'device-1' });
  assert.deepEqual(await store.load(), { deviceID: 'device-1', uin: undefined });
});

test('old device records remain readable without changing storage', async () => {
  const s = scope('existing');
  const store = api.createDirectIdentityStore(s.provider, s.origin, s.userID);
  const key = await keyOf(store, 'existing');
  for (const deviceID of ['original-device', '']) {
    const raw = JSON.stringify({ deviceID, uin: '123', replacedAt: 1730000000000 });
    storage.set(key, raw);
    assert.deepEqual(await store.load(), deviceID ? { deviceID, uin: '123' } : undefined);
    assert.equal(storage.get(key), raw);
  }
});

test('scopes are isolated per account and per site', async () => {
  const a = api.createDirectIdentityStore('doubao-ime', 'https://one.test', 'alice');
  const b = api.createDirectIdentityStore('doubao-ime', 'https://one.test', 'bob');
  const c = api.createDirectIdentityStore('doubao-ime', 'https://two.test', 'alice');
  const d = api.createDirectIdentityStore('wetype', 'https://one.test', 'alice');
  await a.save({ deviceID: 'dev-a' });
  assert.equal(await b.load(), undefined);
  assert.equal(await c.load(), undefined);
  assert.equal(await d.load(), undefined);
});

test('a corrupt stored value is ignored rather than fatal', async () => {
  const s = scope('corrupt');
  const store = api.createDirectIdentityStore(s.provider, s.origin, s.userID);
  const key = await keyOf(store, 'corrupt');
  for (const bad of ['not json', '{}', '{"deviceID":42}', '{"deviceID":"x","uin":7}']) {
    storage.set(key, bad);
    assert.equal(await store.load(), undefined, bad);
  }
});

test('replacement is atomic and allowed again after one hour', async () => {
  const store = api.createDirectIdentityStore('wetype', 'https://speech.test', 'replacement-window');
  await store.save({ deviceID: 'first' });
  const now = Date.now;
  let clock = 1_800_000_000_000;
  Date.now = () => clock;
  try {
    assert.deepEqual(await Promise.all([store.reject(), store.reject()]), [true, false]);
    assert.equal(await store.load(), undefined);
    await store.save({ deviceID: 'second' });
    clock += 3_600_000 - 1;
    assert.equal(await store.reject(), false);
    clock++;
    assert.equal(await store.reject(), true);
    assert.equal(await store.load(), undefined);
  } finally { Date.now = now; }
});
