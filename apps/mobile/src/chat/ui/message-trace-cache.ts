import type { MessageProcessTraceResponse } from '@deeix/api-contract';

const maxEntries = 40;
const maxBytes = 4 * 1024 * 1024;
const maxEntryBytes = 1024 * 1024;

function estimateTraceBytes(trace: MessageProcessTraceResponse) {
  let bytes = 0;

  // Charge string storage and the parsed JSON structure without copying large fields.
  // String lengths are UTF-16 code units, including the raw payloadJSON for each event.
  function visit(value: unknown) {
    if (typeof value === 'string') {
      bytes += 24 + value.length * 2;
    } else if (Array.isArray(value)) {
      bytes += 32 + value.length * 8;
      for (let index = 0; index < value.length && bytes <= maxEntryBytes; index++) visit(value[index]);
    } else if (value !== null && typeof value === 'object') {
      bytes += 32;
      const record = value as Record<string, unknown>;
      for (const key in record) {
        bytes += 16;
        visit(record[key]);
        if (bytes > maxEntryBytes) break;
      }
    }
  }

  visit(trace);
  return bytes;
}

function createTraceCache() {
  const entries = new Map<string, { trace: MessageProcessTraceResponse; bytes: number }>();
  let bytes = 0;

  function forget(id: string) {
    bytes -= entries.get(id)?.bytes ?? 0;
    entries.delete(id);
  }

  return {
    read(id: string) {
      const entry = entries.get(id);
      if (!entry) return undefined;
      entries.delete(id);
      entries.set(id, entry);
      return entry.trace;
    },
    remember(id: string, trace: MessageProcessTraceResponse) {
      const entryBytes = 64 + id.length * 2 + estimateTraceBytes(trace);
      forget(id);
      if (entryBytes > maxEntryBytes) return;

      entries.set(id, { trace, bytes: entryBytes });
      bytes += entryBytes;
      for (const key of entries.keys()) {
        if (entries.size <= maxEntries && bytes <= maxBytes) break;
        forget(key);
      }
    },
  };
}

// ChatScreen's stable loader lives as long as its authenticated screen does.
const traceCaches = new WeakMap<object, ReturnType<typeof createTraceCache>>();

export function messageTraceCacheFor(loader: object) {
  let cache = traceCaches.get(loader);
  if (!cache) {
    cache = createTraceCache();
    traceCaches.set(loader, cache);
  }
  return cache;
}
