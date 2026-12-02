import { requireOptionalNativeModule } from 'expo';
import { randomUUID } from 'expo-crypto';
import type { File } from 'expo-file-system';
import { Platform } from 'react-native';
import type { MobileSession } from '../session/types';
import {
  clearSessionThumbnailFiles, createSessionThumbnailFile, discardSessionCacheFile, registerSessionCacheCleanup,
} from '../workspace/session-cache';
import { loadPicture, type PictureSource } from './picture-file';

const maxParallel = 2;
const maxSourceBytes = 32 * 1024 * 1024;
const maxLegacySourceBytes = 8 * 1024 * 1024;
const maxThumbnailBytes = 512 * 1024;
const maxCacheBytes = 24 * 1024 * 1024;
const maxCacheFiles = 256;
const thumbnailEdge = 768;

type NativeImageInput = {
  thumbnail?(operation: string, source: string, destination: string, edge: number): Promise<void>;
  inspect(operation: string, source: string, declaredImage: boolean): Promise<{ format: string; animated: boolean } | null>;
  prepare(operation: string, edge: number, destination: string): Promise<unknown>;
  cancel(operation: string): void;
  release(operation: string): void;
};

type PreviewFile = { file: File; bytes: number; owned: boolean; retain: boolean };
type Listener = (uri: string | null) => void;
type CacheEntry = {
  key: string; sessionID: string; session: MobileSession; source: PictureSource;
  listeners: Set<Listener>; controller: AbortController; preview?: PreviewFile;
};

const imageInput = Platform.OS === 'android' ? requireOptionalNativeModule<NativeImageInput>('DeeixImageInput') : null;
const nativeThumbnail = imageInput && Number(Platform.Version) >= 28 ? imageInput.thumbnail : undefined;
const entries = new Map<string, CacheEntry>();
const pending = new Set<CacheEntry>();
const initializedSessions = new Set<string>();
let active = 0;
let retainedBytes = 0;
let retainedFiles = 0;

function retire(entry: CacheEntry) {
  if (entries.get(entry.key) !== entry) return;
  entries.delete(entry.key);
  pending.delete(entry);
  entry.controller.abort();
  const preview = entry.preview;
  if (!preview) return;
  retainedBytes -= preview.bytes;
  retainedFiles--;
  if (preview.owned) discardSessionCacheFile(preview.file);
}

function takeSpace(bytes: number): boolean {
  for (const entry of entries.values()) {
    if (retainedBytes + bytes <= maxCacheBytes && retainedFiles < maxCacheFiles) return true;
    if (entry.preview && !entry.listeners.size) retire(entry);
  }
  return retainedBytes + bytes <= maxCacheBytes && retainedFiles < maxCacheFiles;
}

function stillInUse(entry: CacheEntry) {
  return entries.get(entry.key) === entry && entry.session.sessionID === entry.sessionID && !entry.controller.signal.aborted;
}

function queuePreviews() {
  while (active < maxParallel && pending.size) {
    const entry = pending.values().next().value;
    if (!entry) return;
    pending.delete(entry);
    active++;
    void renderPreview(entry).finally(() => {
      active--;
      queuePreviews();
    });
  }
}

async function renderPreview(entry: CacheEntry) {
  let preview: PreviewFile | undefined;
  try {
    if (!stillInUse(entry)) return;
    preview = await loadThumbnail(entry.source, entry.session, entry.sessionID, entry.controller.signal);
    if (!stillInUse(entry)) return;
    if (!takeSpace(preview.bytes)) throw new Error('图片缩略图缓存已满。');
    entry.preview = preview;
    retainedBytes += preview.bytes;
    retainedFiles++;
    for (const listener of entry.listeners) listener(preview.file.uri);
  } catch {
    if (!stillInUse(entry)) return;
    retire(entry);
    for (const listener of entry.listeners) listener(null);
  } finally {
    if (preview && entry.preview !== preview && preview.owned) discardSessionCacheFile(preview.file);
  }
}

function thumbnailFile(file: File): PreviewFile {
  const bytes = file.size;
  if (!bytes || bytes > maxThumbnailBytes) throw new Error('图片缩略图超过允许的大小。');
  return { file, bytes, owned: true, retain: true };
}

async function loadThumbnail(source: PictureSource, session: MobileSession, sessionID: string, signal: AbortSignal): Promise<PreviewFile> {
  const maxBytes = imageInput ? maxSourceBytes : maxLegacySourceBytes;
  if ('attachment' in source && (source.attachment.sizeBytes ?? 0) > maxBytes) throw new Error('图片超过可预览的源文件大小。');
  const loaded = await loadPicture(source, session, signal, maxBytes, { preview: true });
  if (!imageInput) {
    if (signal.aborted) {
      if (loaded.owned) discardSessionCacheFile(loaded.file);
      throw new Error('图片准备已取消。');
    }
    return { file: loaded.file, bytes: loaded.owned ? loaded.file.size : 0, owned: loaded.owned, retain: false };
  }

  const operation = randomUUID();
  const cancel = () => imageInput.cancel(operation);
  signal.addEventListener('abort', cancel, { once: true });
  let output: File | undefined;
  try {
    if (signal.aborted || session.sessionID !== sessionID) throw new Error('图片准备已取消。');
    if (nativeThumbnail) {
      output = createSessionThumbnailFile(sessionID, 'preview.webp');
      await imageInput.thumbnail!(operation, loaded.file.uri, output.uri, thumbnailEdge);
    } else {
      const inspection = await imageInput.inspect(operation, loaded.file.uri, true);
      if (!inspection || inspection.animated) throw new Error('此图片格式暂时无法生成缩略图。');
      if (signal.aborted || session.sessionID !== sessionID) throw new Error('图片准备已取消。');
      output = createSessionThumbnailFile(sessionID, inspection.format === 'jpeg' ? 'preview.jpg' : 'preview.png');
      await imageInput.prepare(operation, thumbnailEdge, output.uri);
    }
    if (signal.aborted || session.sessionID !== sessionID) throw new Error('图片准备已取消。');
    const result = thumbnailFile(output);
    output = undefined;
    return result;
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!nativeThumbnail) imageInput.release(operation);
    if (loaded.owned) discardSessionCacheFile(loaded.file);
    if (output) discardSessionCacheFile(output);
  }
}

export function watchPictureThumbnail(identity: string, source: PictureSource, session: MobileSession, listener: Listener) {
  const sessionID = session.sessionID;
  if (!sessionID) { listener(null); return () => {}; }
  if (!initializedSessions.has(sessionID)) {
    clearSessionThumbnailFiles(sessionID);
    initializedSessions.add(sessionID);
  }
  const key = JSON.stringify([sessionID, session.origin, identity]);
  let entry = entries.get(key);
  if (entry?.preview && !entry.preview.file.exists) {
    retire(entry);
    entry = undefined;
  }
  if (entry) {
    entries.delete(key);
    entries.set(key, entry);
  } else {
    entry = { key, sessionID, session, source, listeners: new Set(), controller: new AbortController() };
    entries.set(key, entry);
    pending.add(entry);
  }
  const watched = entry;
  watched.listeners.add(listener);
  if (watched.preview) listener(watched.preview.file.uri);
  queuePreviews();
  return () => {
    watched.listeners.delete(listener);
    if (!watched.listeners.size && !watched.preview?.retain) retire(watched);
  };
}

registerSessionCacheCleanup((sessionID, preserve) => {
  for (const entry of entries.values()) {
    if ((entry.sessionID === sessionID) !== preserve) retire(entry);
  }
  for (const initialized of initializedSessions) {
    if ((initialized === sessionID) !== preserve) initializedSessions.delete(initialized);
  }
});
