import type { AuthUserResponse, PatchMeRequest, PersonalProviderAccessResponse, User } from '@deeix/api-contract';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { readData } from '../session/host';
import type { SessionHost } from '../session/host';
import type { MobileSession } from '../session/types';
import { sessionReadStore } from '../session/session-read-cache';
import { useSessionRead } from '../session/session-data';

export function settingRequest<T>(session: Pick<MobileSession, 'request'>, path: string, method = 'GET', body?: object, signal?: AbortSignal) {
  return session.request(`/api/v1${path}`, {
    method, signal, body: body ? JSON.stringify(body) : undefined,
  }).then(readData<T>);
}

export function useSettingsResource<T>(load: (signal: AbortSignal) => Promise<T>, enabled = true) {
  const [result, setResult] = useState<{ value?: T; error?: string }>({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    setResult({});
    void load(controller.signal).then(
      (value) => { if (!controller.signal.aborted) setResult({ value }); },
      (error: unknown) => { if (!controller.signal.aborted) setResult({ error: messageFor(error) }); },
    );
    return () => controller.abort();
  }, [enabled, load, revision]);
  return { ...result, retry: () => setRevision((value) => value + 1) };
}

export function messageFor(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export type UserSettingsMap = User.SettingsPartialUpdate.RequestBody['settings'];
type SettingSnapshot = { settings: UserSettingsMap; loaded: boolean; error?: string };
const emptySnapshot: SettingSnapshot = { settings: {}, loaded: false };

function createSettingsStore(session: MobileSession) {
  let snapshot = emptySnapshot;
  let reading: Promise<void> | undefined;
  let lastLoaded = 0;
  let queue = Promise.resolve();
  const listeners = new Set<() => void>();
  function publish(next: SettingSnapshot) {
    snapshot = next;
    listeners.forEach((listen) => listen());
  }
  const load = () => {
    reading ??= queue.then(() => settingRequest<{ settings?: UserSettingsMap }>(session, '/user/settings'))
      .then(({ settings }) => { lastLoaded = Date.now(); publish({ settings: settings ?? {}, loaded: true }); })
      .catch((error: unknown) => publish({ ...snapshot, error: messageFor(error) }))
      .finally(() => { reading = undefined; });
    return reading;
  };
  return {
    sessionID: session.sessionID,
    snapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load,
    refreshIfStale: () => Date.now() - lastLoaded > 60_000 ? load() : Promise.resolve(),
    async update(change: UserSettingsMap | ((current: UserSettingsMap) => UserSettingsMap)) {
      const pendingRead = reading;
      const update = queue.then(async () => {
        await pendingRead;
        const settings = typeof change === 'function' ? change(snapshot.settings) : change;
        const payload = await settingRequest<{ settings?: UserSettingsMap }>(session, '/user/settings', 'PATCH', { settings });
        lastLoaded = Date.now();
        publish({ settings: { ...snapshot.settings, ...settings, ...payload.settings }, loaded: true });
      });
      queue = update.catch(() => {});
      return update;
    },
  };
}

const settingsStores = new WeakMap<MobileSession, ReturnType<typeof createSettingsStore>>();

export function useNativeUserSettings(session: MobileSession) {
  let store = settingsStores.get(session);
  if (!store || store.sessionID !== session.sessionID) {
    store = createSettingsStore(session);
    settingsStores.set(session, store);
  }
  const snapshot = useSyncExternalStore(store.subscribe, store.snapshot);
  useEffect(() => { if (!store.snapshot().loaded) void store.load(); }, [store]);
  return { ...snapshot, update: store.update, retry: store.load, refreshIfStale: store.refreshIfStale };
}

function createProviderAccessStore(session: MobileSession) {
  return sessionReadStore(session, 'providerAccess',
    (signal) => settingRequest<PersonalProviderAccessResponse>(session, '/me/model-providers/access', 'GET', undefined, signal),
    { ttl: 60_000, discardOnInvalidation: true });
}

export function useNativePersonalProviderAccess(session: MobileSession, enabled = true) {
  const store = createProviderAccessStore(session);
  const snapshot = useSessionRead(store, enabled);
  return { value: snapshot.value, enabled: enabled && snapshot.value?.enabled === true,
    loaded: !enabled || snapshot.value !== undefined || snapshot.error !== undefined,
    error: snapshot.error === undefined ? undefined : messageFor(snapshot.error), reload: store.refresh };
}

export function parseObject(value: string | null | undefined): Record<string, unknown> {
  try {
    const data: unknown = JSON.parse(value ?? '');
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch { /* use defaults for profiles created before preferences were added */ }
  return {};
}

export async function patchProfile(session: SessionHost, change: PatchMeRequest) {
  return session.updateProfile(change);
}

export function patchAppearance(session: SessionHost, change: Record<string, string>) {
  return patchProfile(session, {
    appearancePreferences: JSON.stringify({ ...parseObject(session.user.appearancePreferences), ...change }),
  });
}
