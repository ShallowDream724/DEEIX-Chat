import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

// The identity store and the rejection policy together decide when a device is
// replaced. Both are pure enough to test without a device.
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
    contents: "export * from './identity'; export * from './rejection';",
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

test('a saved identity keeps its throttle stamp across saves', async () => {
  const s = scope('stamp');
  const store = api.createDirectIdentityStore(s.provider, s.origin, s.userID);
  await store.save({ deviceID: 'device-1' });
  assert.equal(await store.reject(), true);
  // Renewed identity names a new device but must not clear the stamp.
  await store.save({ deviceID: 'device-2' });
  assert.equal(await store.reject(), false);
});

test('rejecting drops the identity so the next load registers anew', async () => {
  const s = scope('drop');
  const store = api.createDirectIdentityStore(s.provider, s.origin, s.userID);
  await store.save({ deviceID: 'device-1' });
  assert.equal(await store.reject(), true);
  assert.equal(await store.load(), undefined);
});

test('rejection is throttled to one replacement per window', async () => {
  const s = scope('throttle');
  const store = api.createDirectIdentityStore(s.provider, s.origin, s.userID);
  await store.save({ deviceID: 'device-1' });
  assert.equal(await store.reject(), true);
  await store.save({ deviceID: 'device-2' });
  assert.equal(await store.reject(), false);
  await store.save({ deviceID: 'device-3' });
  assert.equal(await store.reject(), false);
});

test('the throttle window expires', async () => {
  const s = scope('expiry');
  const store = api.createDirectIdentityStore(s.provider, s.origin, s.userID);
  const key = await keyOf(store, 'expiry');
  assert.equal(await store.reject(), true);
  // Rewrite the stamp into the past rather than waiting an hour.
  const tombstone = JSON.parse(storage.get(key));
  storage.set(key, JSON.stringify({ ...tombstone, replacedAt: Date.now() - 61 * 60 * 1000 }));
  await store.save({ deviceID: 'device-2' });
  assert.equal(await store.reject(), true);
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

test('only a provider refusal with no text counts as a rejection', () => {
  assert.equal(api.isIdentityRejection({ reason: 'provider-failed', producedText: false }), true);
  assert.equal(api.isIdentityRejection({ reason: 'protocol', producedText: false }), true);
  // Partial text proves the device was accepted.
  assert.equal(api.isIdentityRejection({ reason: 'provider-failed', producedText: true }), false);
});

test('applying a rejection without an identity is a no-op', async () => {
  const outcome = await api.applyRejection(undefined, { reason: 'provider-failed', producedText: false });
  assert.equal(outcome.replaced, false);
});

test('applying a rejection renews once and reports the throttle on the next', async () => {
  const s = scope('apply');
  const store = api.createDirectIdentityStore(s.provider, s.origin, s.userID);
  await store.save({ deviceID: 'device-1' });
  assert.equal((await api.applyRejection(store, { reason: 'provider-failed', producedText: false })).replaced, true);
  await store.save({ deviceID: 'device-2' });
  assert.equal((await api.applyRejection(store, { reason: 'provider-failed', producedText: false })).replaced, false);
});

test('the two refusal messages differ so the UI never claims a fresh device falsely', () => {
  assert.notEqual(api.rejectionMessage(true), api.rejectionMessage(false));
  assert.match(api.rejectionMessage(true), /已更换/);
});
