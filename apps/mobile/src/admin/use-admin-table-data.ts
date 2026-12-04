import { useCallback, useEffect, useRef, useState } from 'react';
import { messageFor } from '../settings/api';

type Load<T> = (signal: AbortSignal) => Promise<T>;
type Snapshot<T> = { load: Load<T>; revision: number; value?: T; error?: string };
type PendingRefresh = { revision: number; promise: Promise<void>; finish: () => void };

export function useAdminTableData<T>(load: Load<T>, enabled = true) {
  const [snapshot, setSnapshot] = useState<Snapshot<T>>();
  const [revision, setRevision] = useState(0);
  const latestRevision = useRef(0);
  const pending = useRef<PendingRefresh>(undefined);
  const retry = useCallback(() => setRevision(++latestRevision.current), []);
  const endRefresh = useCallback(() => {
    pending.current?.finish();
    pending.current = undefined;
  }, []);
  const refresh = useCallback(() => {
    if (!enabled) return Promise.resolve();
    if (pending.current) return pending.current.promise;
    const next = ++latestRevision.current;
    let finish!: () => void;
    const promise = new Promise<void>((resolve) => { finish = resolve; });
    pending.current = { revision: next, promise, finish };
    setRevision(next);
    return promise;
  }, [enabled]);
  useEffect(() => endRefresh, [enabled, endRefresh]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const publish = (result: Pick<Snapshot<T>, 'value' | 'error'>) => {
      if (controller.signal.aborted) return;
      setSnapshot((previous) => ({
        load, revision, value: previous?.load === load ? previous.value : undefined, ...result,
      }));
      if (pending.current && pending.current.revision <= revision && revision === latestRevision.current) endRefresh();
    };
    void load(controller.signal).then(
      (value) => publish({ value }),
      (error: unknown) => publish({ error: messageFor(error) }),
    );
    return () => controller.abort();
  }, [enabled, endRefresh, load, revision]);
  const current = snapshot?.load === load ? snapshot : undefined;
  const loading = enabled && current?.revision !== revision;
  return { value: enabled ? current?.value : undefined, error: loading ? undefined : current?.error, loading, retry, refresh };
}
