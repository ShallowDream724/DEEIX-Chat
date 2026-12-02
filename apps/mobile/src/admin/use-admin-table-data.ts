import { useEffect, useState } from 'react';
import { messageFor } from '../settings/api';

type Load = (signal: AbortSignal) => Promise<unknown>;
type Snapshot = { load: Load; revision: number; value?: unknown; error?: string };

export function useAdminTableData(load: Load, enabled: boolean) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const publish = (result: Pick<Snapshot, 'value' | 'error'>) => {
      if (controller.signal.aborted) return;
      setSnapshot((previous) => ({
        load, revision, value: previous?.load === load ? previous.value : undefined, ...result,
      }));
    };
    void load(controller.signal).then(
      (value) => publish({ value }),
      (error: unknown) => publish({ error: messageFor(error) }),
    );
    return () => controller.abort();
  }, [enabled, load, revision]);
  const current = snapshot?.load === load ? snapshot : undefined;
  const loading = enabled && current?.revision !== revision;
  return { value: enabled ? current?.value : undefined, error: loading ? undefined : current?.error, loading,
    retry: () => setRevision((previous) => previous + 1) };
}
