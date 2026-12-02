import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";

const ownerDirectory = () => new Directory(Paths.cache, "deeix-session-cache");
const sessionCacheCleanup = new Set<(sessionID: string, preserve: boolean) => void>();

function scopeName(sessionID: string): string {
  return sessionID.replace(/[^a-zA-Z0-9-]/g, (character) => `_${character.charCodeAt(0).toString(16)}_`);
}

export function createSessionCacheFile(sessionID: string, name: string): File {
  if (!sessionID) throw new Error("当前会话已结束");
  const directory = new Directory(ownerDirectory(), scopeName(sessionID), randomUUID());
  directory.create({ intermediates: true });
  return new File(directory, name);
}

function thumbnailDirectory(sessionID: string) {
  return new Directory(ownerDirectory(), scopeName(sessionID), "thumbnails");
}

export function createSessionThumbnailFile(sessionID: string, name: string): File {
  if (!sessionID) throw new Error("当前会话已结束");
  const directory = new Directory(thumbnailDirectory(sessionID), randomUUID());
  directory.create({ intermediates: true });
  return new File(directory, name);
}

export function clearSessionThumbnailFiles(sessionID: string): void {
  if (!sessionID) return;
  try {
    const directory = thumbnailDirectory(sessionID);
    if (directory.exists) directory.delete();
  } catch {}
}

export function registerSessionCacheCleanup(cleanup: (sessionID: string, preserve: boolean) => void) {
  sessionCacheCleanup.add(cleanup);
}

export function discardSessionCacheFile(file?: File): void {
  try {
    const directory = file?.parentDirectory;
    if (directory?.exists) directory.delete();
  } catch {}
}

export function clearMobileSessionCache(sessionID: string): void {
  if (!sessionID) return;
  for (const cleanup of sessionCacheCleanup) cleanup(sessionID, false);
  try {
    const directory = new Directory(ownerDirectory(), scopeName(sessionID));
    if (directory.exists) directory.delete();
  } catch {}
}

export function clearOtherMobileSessionCaches(sessionID: string): void {
  if (!sessionID) return;
  for (const cleanup of sessionCacheCleanup) cleanup(sessionID, true);
  try {
    const directory = ownerDirectory();
    if (!directory.exists) return;
    const active = scopeName(sessionID);
    for (const entry of directory.list()) {
      if (entry.name !== active) {
        try { entry.delete(); } catch {}
      }
    }
  } catch {}
}
