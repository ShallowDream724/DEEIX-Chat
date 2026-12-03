import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import type { DirectIdentity } from './transport';

// Upstream issues one long-lived device identity per provider; re-registering on
// every recording would churn the vendor's device table and can trip its rate
// limits. The identity is not a credential for DEEIX, but it identifies the
// user upstream, so it is kept in the device keychain next to the sign-in token.
const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const VERSION = 'v2';
const REPLACE_INTERVAL_MS = 60 * 60 * 1000;

// Serializes reads and writes across composers that remount mid-flight, which
// otherwise interleave a load with the previous attempt's save.
let pendingStorage: Promise<unknown> = Promise.resolve();

type Stored = DirectIdentity & { replacedAt?: number };

export type DirectIdentityStore = {
  load: () => Promise<DirectIdentity | undefined>;
  save: (identity: DirectIdentity) => Promise<void>;
  reject: () => Promise<boolean>;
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

  return {
    load() {
      const load = read();
      pendingStorage = load.catch(() => undefined);
      return load
        .then((stored) => stored?.deviceID ? { deviceID: stored.deviceID, uin: stored.uin } : undefined)
        .catch(() => undefined);
    },
    save(identity) {
      const task = pendingStorage.then(async () => {
        const key = await storageKey();
        const stored = parse(await SecureStore.getItemAsync(key, storageOptions));
        await SecureStore.setItemAsync(key, JSON.stringify({ ...identity, replacedAt: stored?.replacedAt }), storageOptions);
      });
      pendingStorage = task.catch(() => undefined);
      return task.catch(() => undefined);
    },
    reject() {
      const task = pendingStorage.then(async () => {
        const key = await storageKey();
        const stored = parse(await SecureStore.getItemAsync(key, storageOptions));
        const now = Date.now();
        if (!stored?.deviceID || (stored.replacedAt !== undefined && now - stored.replacedAt < REPLACE_INTERVAL_MS)) return false;
        await SecureStore.setItemAsync(key, JSON.stringify({ deviceID: '', replacedAt: now }), storageOptions);
        return true;
      });
      pendingStorage = task.catch(() => undefined);
      return task.catch(() => false);
    },
  };
}
