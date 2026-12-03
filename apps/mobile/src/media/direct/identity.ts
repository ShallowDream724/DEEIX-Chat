import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import type { DirectIdentity } from './transport';

// Upstream issues one long-lived device identity per provider; re-registering on
// every recording would churn the vendor's device table and can trip its rate
// limits. The identity is not a credential for DEEIX, but it identifies the
// user upstream, so it is kept in the device keychain next to the sign-in token.
const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const VERSION = 'v2';

// Serializes reads and writes across composers that remount mid-flight, which
// otherwise interleave a load with the previous attempt's save.
let pendingStorage: Promise<unknown> = Promise.resolve();

type Stored = DirectIdentity & { replacedAt?: number };

export type DirectIdentityStore = {
  load: () => Promise<DirectIdentity | undefined>;
  save: (identity: DirectIdentity) => Promise<void>;
};

export function createDirectIdentityStore(provider: string, origin: string, userID: string): DirectIdentityStore {
  let cachedKey: Promise<string> | undefined;
  const storageKey = () => cachedKey ??= digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([VERSION, provider, origin, userID]))
    .then((digest) => `deeix.mobile.speech-identity.${VERSION}.${digest}`);

  const parse = (raw: string | null): Stored | undefined => {
    if (!raw) return undefined;
    try {
      const value = JSON.parse(raw) as Partial<Stored>;
      if (value.replacedAt !== undefined && typeof value.replacedAt !== 'number') return undefined;
      // Older versions persisted an empty ID with a replacement timestamp.
      if (value.deviceID === '') {
        return value.replacedAt === undefined ? undefined : { deviceID: '', replacedAt: value.replacedAt };
      }
      if (typeof value.deviceID !== 'string' || !value.deviceID) return undefined;
      if (value.uin !== undefined && typeof value.uin !== 'string') return undefined;
      return { deviceID: value.deviceID, uin: value.uin, replacedAt: value.replacedAt };
    } catch {
      return undefined;
    }
  };

  const read = () => pendingStorage.then(async () => parse(await SecureStore.getItemAsync(await storageKey(), storageOptions)));

  const write = (value: Stored) => {
    const task = pendingStorage.then(async () => {
      const key = await storageKey();
      await SecureStore.setItemAsync(key, JSON.stringify(value), storageOptions);
    });
    pendingStorage = task.catch(() => undefined);
    return task;
  };

  return {
    load() {
      const load = read();
      pendingStorage = load.catch(() => undefined);
      return load
        .then((stored) => stored?.deviceID ? { deviceID: stored.deviceID, uin: stored.uin } : undefined)
        .catch(() => undefined);
    },
    save(identity) {
      // Preserve legacy metadata for versions that still read this store.
      const next = read().then((stored) => write({ ...identity, replacedAt: stored?.replacedAt }));
      return next.catch(() => undefined);
    },
  };
}
