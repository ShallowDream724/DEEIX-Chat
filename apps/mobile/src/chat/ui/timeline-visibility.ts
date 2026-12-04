import { createContext, useContext, useSyncExternalStore } from 'react';

type Listener = () => void;
type MessageVisibility = { subscribe: (listener: Listener) => () => void; read: () => boolean };

export function createTimelineVisibility() {
  let visible = new Set<string>();
  const listeners = new Map<string, Set<Listener>>();
  return {
    update(keys: Iterable<string>) {
      const previous = visible;
      visible = new Set(keys);
      for (const key of previous) {
        if (!visible.has(key)) listeners.get(key)?.forEach(notify => notify());
      }
      for (const key of visible) {
        if (!previous.has(key)) listeners.get(key)?.forEach(notify => notify());
      }
    },
    message(key: string): MessageVisibility {
      return {
        read: () => visible.has(key),
        subscribe(notify) {
          const group = listeners.get(key) ?? new Set<Listener>();
          listeners.set(key, group);
          group.add(notify);
          return () => {
            if (group.delete(notify) && !group.size) listeners.delete(key);
          };
        },
      };
    },
  };
}

export const MessageVisibilityContext = createContext<MessageVisibility | undefined>(undefined);
const noSubscription = () => () => {};
const yes = () => true;
const no = () => false;

// Live replies and standalone previews have no timeline viewport and follow their caller's flag.
export function useVisibleMessageResource(enabled: boolean) {
  const visibility = useContext(MessageVisibilityContext);
  const read = enabled ? visibility?.read ?? yes : no;
  return useSyncExternalStore(enabled && visibility ? visibility.subscribe : noSubscription, read, read);
}
