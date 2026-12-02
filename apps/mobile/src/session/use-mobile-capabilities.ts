import { ALL_ENABLED, resolveCapabilities, type CapabilityFlags } from '@deeix/core';
import { useEffect, useSyncExternalStore } from 'react';
import { serviceFetch } from './host';
import type { MobileSession } from './types';

function createCapabilityStore(sessionID: string, origin: string) {
  let flags = ALL_ENABLED;
  let requested = false;
  const listeners = new Set<() => void>();
  return {
    sessionID,
    read: () => flags,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load() {
      if (requested) return;
      requested = true;
      void serviceFetch(origin, '/api/v1/capabilities')
        .then(async (response) => {
          if (!response.ok) throw new Error('无法读取服务功能');
          flags = resolveCapabilities(await response.json());
          for (const listener of listeners) listener();
        })
        .catch(() => { requested = false; });
    },
  };
}

const stores = new WeakMap<MobileSession, ReturnType<typeof createCapabilityStore>>();

export function useMobileCapabilities(session: MobileSession): CapabilityFlags {
  let store = stores.get(session);
  if (!store || store.sessionID !== session.sessionID) {
    store = createCapabilityStore(session.sessionID, session.origin);
    stores.set(session, store);
  }
  useEffect(store.load, [store]);
  return useSyncExternalStore(store.subscribe, store.read);
}
