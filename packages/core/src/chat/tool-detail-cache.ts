import type { ConversationToolCallDetailResponse } from '@deeix/api-contract';

const MAX_ENTRIES = 12;
const MAX_CHARACTERS = 256 * 1024;

export function createToolDetailCache() {
  const entries = new Map<string, { value: ConversationToolCallDetailResponse; size: number }>();
  let used = 0;

  return {
    get(key: string) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      entries.delete(key);
      entries.set(key, entry);
      return entry.value;
    },
    set(key: string, value: ConversationToolCallDetailResponse) {
      const size = value.inputJSON.length + value.outputJSON.length + value.errorJSON.length;
      if (size > MAX_CHARACTERS) return;
      used -= entries.get(key)?.size ?? 0;
      entries.delete(key);
      entries.set(key, { value, size });
      used += size;
      while (entries.size > MAX_ENTRIES || used > MAX_CHARACTERS) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        used -= entries.get(oldest)?.size ?? 0;
        entries.delete(oldest);
      }
    },
  };
}
