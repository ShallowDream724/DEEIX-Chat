import { CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

const storageOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
// Serialize storage operations across composers that remount during a write.
let pendingStorage = Promise.resolve();

export function createSpeechInputHint(origin: string, userID: string) {
  let network: boolean | undefined;
  let key: Promise<string> | undefined;
  let restored: Promise<void> | undefined;
  const storageKey = () => key ??= digestStringAsync(CryptoDigestAlgorithm.SHA256, JSON.stringify([origin, userID]))
    .then((digest) => `deeix.mobile.speech-input.v1.${digest}`);

  return {
    get network() { return network; },
    restore() {
      restored ??= pendingStorage.then(async () => {
        if (network !== undefined) return;
        const value = await SecureStore.getItemAsync(await storageKey(), storageOptions);
        if (network === undefined && (value === 'network' || value === 'other')) network = value === 'network';
      }).catch(() => {});
      return restored.then(() => network);
    },
    remember(useNetwork: boolean) {
      if (network === useNetwork) return;
      network = useNetwork;
      pendingStorage = pendingStorage.then(async () => {
        await SecureStore.setItemAsync(await storageKey(), useNetwork ? 'network' : 'other', storageOptions);
      }).catch(() => {});
    },
  };
}
