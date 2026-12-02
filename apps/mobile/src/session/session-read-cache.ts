type CacheScope = { readonly sessionID: string };
export type SessionReadKey = "projects" | "announcements" | "announcementBadge" | "providerAccess" | "featurePolicy" | "speechCapabilities" | "branding";

type Snapshot<T> = { value?: T; loading: boolean; error?: unknown };
type ReadOptions = { ttl: number; discardOnInvalidation?: boolean };

export function createReadStore<T>(read: (signal: AbortSignal) => Promise<T>, { ttl, discardOnInvalidation }: ReadOptions) {
  let snapshot: Snapshot<T> = { loading: false };
  let pending: { controller: AbortController; promise: Promise<void>; timeout: ReturnType<typeof setTimeout> } | undefined;
  let expires = 0;
  let disposed = false;
  const listeners = new Set<() => void>();

  function publish(next: Snapshot<T>) {
    snapshot = next;
    listeners.forEach((listener) => listener());
  }

  function load(force = false): Promise<void> {
    if (pending) return pending.promise;
    if (disposed || (!force && Date.now() < expires)) return Promise.resolve();
    const controller = new AbortController();
    const complete = (next: Snapshot<T>, age: number) => {
      if (pending?.controller !== controller) return;
      pending = undefined;
      expires = Date.now() + age;
      publish(next);
    };
    const fail = (error: unknown) => complete({
      value: discardOnInvalidation ? undefined : snapshot.value,
      error: error ?? new Error("读取失败，请重试。"),
      loading: false,
    }, 5_000);
    const timeout = setTimeout(() => {
      fail(new Error("读取超时，请检查网络后重试。"));
      controller.abort();
    }, 20_000);
    const promise = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw new Error("读取已取消。");
      return read(controller.signal);
    }).then((value) => complete({ value, loading: false }, ttl), fail).finally(() => clearTimeout(timeout));
    pending = { controller, promise, timeout };
    publish({ value: discardOnInvalidation ? undefined : snapshot.value, loading: true });
    return promise;
  }

  function invalidate() {
    if (disposed) return;
    expires = 0;
    const previous = pending;
    pending = undefined;
    if (previous) {
      clearTimeout(previous.timeout);
      previous.controller.abort();
    }
    if (discardOnInvalidation || snapshot.loading || snapshot.error) {
      publish({ value: discardOnInvalidation ? undefined : snapshot.value, loading: false });
    }
    if (discardOnInvalidation && listeners.size) void load();
  }

  return {
    read: () => snapshot,
    readFresh: () => Date.now() < expires ? snapshot.value : undefined,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load,
    refresh: () => load(true),
    invalidate,
    update(change: (value: T) => T) {
      if (!disposed && snapshot.value !== undefined) publish({ ...snapshot, value: change(snapshot.value) });
    },
    dispose() {
      disposed = true;
      const previous = pending;
      pending = undefined;
      if (previous) {
        clearTimeout(previous.timeout);
        previous.controller.abort();
      }
      snapshot = { loading: false };
      listeners.clear();
    },
  };
}

type ReadStore<T> = ReturnType<typeof createReadStore<T>>;
type Cache = { sessionID: string; stores: Map<SessionReadKey, ReadStore<unknown>> };
const sessionReads = new WeakMap<CacheScope, Cache>();

export function sessionReadStore<T>(session: CacheScope, key: SessionReadKey, read: (signal: AbortSignal) => Promise<T>, options: ReadOptions) {
  let cache = sessionReads.get(session);
  if (cache && cache.sessionID !== session.sessionID) {
    clearSessionReads(session);
    cache = undefined;
  }
  if (!cache) {
    cache = { sessionID: session.sessionID, stores: new Map() };
    sessionReads.set(session, cache);
  }
  const cached = cache.stores.get(key) as ReadStore<T> | undefined;
  if (cached) return cached;
  const store = createReadStore(read, options);
  cache.stores.set(key, store as ReadStore<unknown>);
  return store;
}

export function invalidateSessionReads(session: CacheScope, keys: SessionReadKey[]) {
  const cache = sessionReads.get(session);
  if (cache?.sessionID !== session.sessionID) return;
  for (const key of keys) cache.stores.get(key)?.invalidate();
}

export function clearSessionReads(session: CacheScope) {
  const cache = sessionReads.get(session);
  if (!cache) return;
  sessionReads.delete(session);
  cache.stores.forEach((store) => store.dispose());
}
