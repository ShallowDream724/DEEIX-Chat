import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import type { DirectIdentity } from './transport';

// Upstream issues one long-lived device identity per provider; re-registering on
// every recording would churn the vendor's device table and can trip its rate
// limits. The identity is not a credential for DEEIX, but it identifies the
// user upstream, so it is kept in the device keychain next to the sign-in token.
//
// An identity can also be *rejected*: the vendor decides this device is no longer
// allowed. That is terminal until the identity is replaced, so the store owns the
// replacement policy and its throttle rather than leaving it to each transport.
const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const VERSION = 'v2';
// A rejected identity is dropped at most once per window. Without this, a vendor
// outage would keep registering new devices until the registration endpoint
// rate-limits us.
const REPLACE_INTERVAL_MS = 60 * 60 * 1000;

// Serializes reads and writes across composers that remount mid-flight, which
// otherwise interleave a load with the previous attempt's save.
let pendingStorage: Promise<unknown> = Promise.resolve();

type Stored = DirectIdentity & { replacedAt?: number };

export type DirectIdentityStore = {
  load: () => Promise<DirectIdentity | undefined>;
  save: (identity: DirectIdentity) => Promise<void>;
  /**
   * Drops the current identity so the next attempt registers a new one.
   * Returns whether it actually dropped: false means the throttle window had not
   * elapsed, so the caller keeps using the rejected identity for now.
   */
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
      // An empty deviceID is a tombstone: no identity, but the throttle stamp
      // survives so an immediate re-registration still waits.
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

  const write = (value: Stored | undefined) => {
    const task = pendingStorage.then(async () => {
      const key = await storageKey();
      if (value) await SecureStore.setItemAsync(key, JSON.stringify(value), storageOptions);
      else await SecureStore.deleteItemAsync(key, storageOptions);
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
      // Preserve the throttle stamp so a re-registration does not reset it.
      const next = read().then((stored) => write({ ...identity, replacedAt: stored?.replacedAt }));
      return next.catch(() => undefined);
    },
    async reject() {
      const stored = await read().catch(() => undefined);
      const now = Date.now();
      // First rejection of a fresh identity always replaces; later ones wait.
      if (stored?.replacedAt && now - stored.replacedAt < REPLACE_INTERVAL_MS) return false;
      // Keep only the stamp: the next load sees no deviceID and registers anew,
      // while the stamp still throttles a second immediate replacement.
      await write({ deviceID: '', replacedAt: now }).catch(() => undefined);
      return true;
    },
  };
}
