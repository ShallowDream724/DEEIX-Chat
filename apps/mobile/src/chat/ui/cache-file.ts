import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';

export function clearCacheFile(file?: File) {
  try { if (file?.exists) file.delete(); } catch { /* The platform can reclaim an open cache file later. */ }
}

export async function cacheResponse(response: Response, name: string, signal: AbortSignal, destination?: File, maxBytes = Infinity) {
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error(`无法下载文件（${response.status}）`);
  }
  if (Number(response.headers.get('content-length')) > maxBytes) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error('文件超过允许的大小');
  }
  const extension = name.match(/\.([a-z0-9]{1,9})$/i)?.[1] || 'bin';
  const file = destination ?? new File(Paths.cache, `deeix-${randomUUID()}.${extension}`);
  try {
    if (!response.body) {
      if (Number.isFinite(maxBytes)) throw new Error('无法流式读取文件');
      const bytes = new Uint8Array(await response.arrayBuffer());
      file.write(bytes);
    } else {
      file.create();
      const handle = file.open();
      const reader = response.body.getReader();
      let received = 0;
      let finished = false;
      try {
        for (;;) {
          if (signal.aborted) throw new Error('下载已取消');
          const { done, value } = await reader.read();
          if (done) { finished = true; break; }
          received += value.length;
          if (received > maxBytes) throw new Error('文件超过允许的大小');
          handle.writeBytes(value);
        }
      } finally {
        handle.close();
        if (!finished) void reader.cancel().catch(() => undefined);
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
