import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';

export function clearCacheFile(file?: File) {
  try { if (file?.exists) file.delete(); } catch { /* The platform can reclaim an open cache file later. */ }
}

export async function cacheResponse(response: Response, name: string, signal: AbortSignal, destination?: File) {
  if (!response.ok) throw new Error(`无法下载文件（${response.status}）`);
  const extension = name.match(/\.([a-z0-9]{1,9})$/i)?.[1] || 'bin';
  const file = destination ?? new File(Paths.cache, `deeix-${randomUUID()}.${extension}`);
  try {
    if (!response.body) {
      file.write(new Uint8Array(await response.arrayBuffer()));
    } else {
      file.create();
      const handle = file.open();
      const reader = response.body.getReader();
      try {
        for (;;) {
          if (signal.aborted) throw new Error('下载已取消');
          const { done, value } = await reader.read();
          if (done) break;
          handle.writeBytes(value);
        }
      } finally {
        handle.close();
        if (signal.aborted) void reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    }
    if (signal.aborted) throw new Error('下载已取消');
    return file;
  } catch (error) {
    clearCacheFile(file);
    throw error;
  }
}
