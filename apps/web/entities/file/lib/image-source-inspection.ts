import { ImagePreparationError, inspectImageMetadata } from "./image-metadata.ts";
import { IMAGE_SOURCE_BYTE_LIMIT } from "./image-preparation-plan.ts";
import type { ImageSourceInspection } from "./image-preparation.ts";

function sourceUnavailable() {
  return new ImagePreparationError("IMAGE_SOURCE_UNAVAILABLE", "The selected file is not readable yet.");
}

export function readSourceBytes(source: Blob, signal?: AbortSignal): Promise<ArrayBuffer> {
  signal?.throwIfAborted();
  // A FileReader can cancel an outstanding read of an Android content URI.
  // Workers with no signal are terminated directly by the caller.
  if (typeof FileReader === "undefined" || (!signal && typeof source.arrayBuffer === "function")) return source.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    signal?.addEventListener("abort", abort, { once: true });
    reader.onloadend = () => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) reject(signal.reason);
      else if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(reader.error ?? sourceUnavailable());
    };
    try { reader.readAsArrayBuffer(source); }
    catch (error) { signal?.removeEventListener("abort", abort); reject(error); }
  });
}

async function hashSource(buffer: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return "";
  try {
    const digest = await subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    // The source alias is optional. The server hashes the stored file itself.
    return "";
  }
}

function waitForFile(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => { signal.removeEventListener("abort", abort); resolve(); };
    const timer = setTimeout(done, ms);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** Inspect the original bytes; retry only I/O, never decoding or format errors. */
export async function inspectImageFile(source: File, signal?: AbortSignal, recoverSource = false): Promise<ImageSourceInspection> {
  if (!source.size) throw sourceUnavailable();
  if (source.size > IMAGE_SOURCE_BYTE_LIMIT) throw new ImagePreparationError("IMAGE_MEMORY_LIMIT", "The image exceeds the bounded source byte budget.");
  const delays = [200, 800];
  let buffer: ArrayBuffer;
  let recovered = recoverSource;
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      buffer = await readSourceBytes(source, signal);
      if (buffer.byteLength !== source.size) throw sourceUnavailable();
      break;
    } catch {
      signal?.throwIfAborted();
      if (!signal || attempt >= delays.length) throw sourceUnavailable();
      recovered = true;
      await waitForFile(delays[attempt], signal);
    }
  }
  signal?.throwIfAborted();
  const metadata = inspectImageMetadata(new Uint8Array(buffer));
  const sourceSha256 = await hashSource(buffer);
  signal?.throwIfAborted();
  // A content URI which was unreadable can disappear again. Reuse exactly the
  // bytes inspected on recovery, including on the no-recompression upload path.
  const readableSource = recovered ? new File([buffer], source.name, { type: metadata.mime, lastModified: source.lastModified }) : undefined;
  return { sourceSize: buffer.byteLength, sourceSha256, metadata, ...(readableSource && { readableSource }) };
}
