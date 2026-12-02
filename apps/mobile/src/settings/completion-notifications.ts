import { requireOptionalNativeModule } from 'expo';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useSyncExternalStore } from 'react';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import type { MobileSession } from '../session/types';

type Notifications = {
  isEnabled(): Promise<boolean>;
  notifyCompletion(id: string, title: string, message: string, channelName: string): Promise<boolean>;
};

const native = Platform.OS === 'android' ? requireOptionalNativeModule<Notifications>('DeeixNotifications') : null;

function createPreference(key: string) {
  let enabled = false;
  let read: Promise<void> | undefined;
  const listeners = new Set<() => void>();
  const publish = (value: boolean) => { enabled = value; listeners.forEach((listen) => listen()); };
  const load = () => {
    read ??= SecureStore.getItemAsync(key).then((stored) => publish(stored === 'true')).catch(() => {});
    return read;
  };
  return {
    key, load, snapshot: () => enabled,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async update(value: boolean) {
      if (value && !native) return false;
      if (value && Number(Platform.Version) >= 33) {
        const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
        if (result !== PermissionsAndroid.RESULTS.GRANTED) return false;
      }
      if (value && !(await native?.isEnabled())) return false;
      await load();
      await SecureStore.setItemAsync(key, String(value));
      publish(value);
      return true;
    },
  };
}

const preferences = new WeakMap<MobileSession, ReturnType<typeof createPreference>>();

export function useNativeCompletionNotifications(session: MobileSession) {
  const identity = JSON.stringify([session.origin, session.user.publicID]);
  const key = 'deeix.mobile.completion.' + Array.from(identity, (point) => point.codePointAt(0)!.toString(16)).join('_');
  let store = preferences.get(session);
  if (!store || store.key !== key) {
    store = createPreference(key);
    preferences.set(session, store);
  }
  useEffect(() => { if (native) void store.load(); }, [store]);
  const enabled = useSyncExternalStore(store.subscribe, store.snapshot);
  return { enabled, supported: Boolean(native), setEnabled: store.update };
}

export function notifyChatCompletion(session: MobileSession, runID: string, enabled: boolean) {
  if (!enabled || AppState.currentState === 'active' || !native) return;
  const english = session.user.locale === 'en-US';
  void native.notifyCompletion(runID, 'DEEIX Chat',
    english ? 'Your reply is ready.' : '回复已生成。',
    english ? 'Chat replies' : '对话回复').catch(() => {});
}
