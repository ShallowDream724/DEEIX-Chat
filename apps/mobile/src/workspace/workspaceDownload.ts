import { FileMode, type File, type FileHandle } from "expo-file-system";
import { isAvailableAsync, shareAsync } from "expo-sharing";
import { createSessionCacheFile, discardSessionCacheFile } from "./session-cache";

const maxChunkBytes = 128 * 1024;
const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const previewExtensions: Readonly<Record<string, string>> = {
  "application/pdf": ".pdf",
  "text/plain": ".txt",
  "text/html": ".html",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "audio/mpeg": ".mp3",
};

function decodeChunk(base64: string): Uint8Array {
  if (!base64.length || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new Error("文件内容传输不完整。");
  }
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  const bytes = new Uint8Array(base64.length / 4 * 3 - padding);
  for (let i = 0, offset = 0; i < base64.length; i += 4) {
    const first = base64Alphabet.indexOf(base64[i]);
    const second = base64Alphabet.indexOf(base64[i + 1]);
    const third = base64Alphabet.indexOf(base64[i + 2]);
    const fourth = base64Alphabet.indexOf(base64[i + 3]);
    bytes[offset++] = first << 2 | second >> 4;
    if (offset < bytes.length) bytes[offset++] = second << 4 | third >> 2;
    if (offset < bytes.length) bytes[offset++] = third << 6 | fourth;
  }
  return bytes;
}

export class WorkspaceDownload {
  private readonly file: File;
  private readonly mimeType: string;
  private handle: FileHandle | null = null;
  private written = 0;

  constructor(sessionID: string, name: string, mimeType: string, private readonly size: number) {
    this.mimeType = /^[\w.+-]+\/[\w.+-]+$/.test(mimeType) ? mimeType : "application/octet-stream";
    const safeName = name.replace(/[<>:"/\\|?*%\u0000-\u001f]/g, "_").replace(/^\.+|[. ]+$/g, "").trim();
    const fileName = safeName === "preview" ? safeName + (previewExtensions[this.mimeType] || "") : safeName;
    this.file = createSessionCacheFile(sessionID, Array.from(fileName || "download").slice(-60).join(""));
    try {
      this.file.create();
      this.handle = this.file.open(FileMode.ReadWrite);
    } catch (error) {
      this.discard();
      throw error;
    }
  }

  write(offset: number, base64: string): void {
    const bytes = decodeChunk(base64);
    if (!this.handle || offset !== this.written ||
      bytes.length > maxChunkBytes || offset + bytes.length > this.size) {
      throw new Error("文件内容传输不完整。");
    }
    this.handle.writeBytes(bytes);
    this.written += bytes.length;
  }

  async share(): Promise<void> {
    if (!this.handle || this.written !== this.size) throw new Error("文件内容传输不完整。");
    this.handle.close();
    this.handle = null;
    if (!await isAvailableAsync()) throw new Error("当前设备无法打开文件分享面板。");
    await shareAsync(this.file.uri, { mimeType: this.mimeType, dialogTitle: "保存或分享文件" });
    // Receiving apps can read their granted URI after the share sheet closes.
    // Cache storage keeps the completed file available for that handoff.
  }

  discard(): void {
    try {
      this.handle?.close();
    } catch {}
    this.handle = null;
    discardSessionCacheFile(this.file);
  }
}
