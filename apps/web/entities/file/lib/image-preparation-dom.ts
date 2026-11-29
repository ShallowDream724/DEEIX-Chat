import { ImagePreparationError, sdrJpegDecodeSource } from "./image-metadata.ts";
import { drawImageToSrgbCanvas, finishCanvasImage, IMAGE_CANVAS_JPEG_QUALITY, imageCapabilityUnavailable, imageDimensionsCoverPlan } from "./image-preparation-canvas.ts";
import { planImagePreparation } from "./image-preparation-plan.ts";
import type { ImageWorkerRequest, PreparedImageSource } from "./image-preparation.ts";

async function withAbort<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try { return await Promise.race([run(), aborted]); }
  finally { signal.removeEventListener("abort", onAbort); }
}

/** Use the same scheduled decode budget when the dedicated worker lacks a native codec path. */
export async function prepareImageOnMainThread(request: Extract<ImageWorkerRequest, { kind: "prepare" }>, signal: AbortSignal): Promise<PreparedImageSource> {
  signal.throwIfAborted();
  const { source, inspection: { metadata }, policy } = request;
  const plan = planImagePreparation(metadata, source.size, policy);
  if (plan.reuse) return { file: source, metadata, policyVersion: policy.version, reusedOriginal: true };
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function" || typeof URL.revokeObjectURL !== "function") {
    throw imageCapabilityUnavailable("Browser image preparation is unavailable.");
  }

  const canvas = document.createElement("canvas");
  if (typeof canvas.toBlob !== "function") throw imageCapabilityUnavailable("Browser canvas encoding is unavailable.");
  const image = document.createElement("img");
  let objectURL: string | undefined;
  try {
    const typedSource = source.type === metadata.mime ? source : source.slice(0, source.size, metadata.mime);
    const url = URL.createObjectURL(sdrJpegDecodeSource(typedSource, metadata));
    objectURL = url;
    return await withAbort(signal, async () => {
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new ImagePreparationError("IMAGE_INVALID", "The image could not be decoded."));
        image.src = url;
      });
      signal.throwIfAborted();
      // A detached img uses native EXIF orientation when drawn onto a canvas.
      if (!imageDimensionsCoverPlan(image.naturalWidth, image.naturalHeight, metadata, plan)) {
        throw imageCapabilityUnavailable("This browser cannot reliably decode the image at the required size and orientation.");
      }
      canvas.width = plan.width;
      canvas.height = plan.height;
      drawImageToSrgbCanvas(canvas, image, metadata, plan);
      const quality = plan.mime === "image/jpeg" ? IMAGE_CANVAS_JPEG_QUALITY : undefined;
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, plan.mime, quality));
      // The native encoder may finish after cancellation. Skip its output.
      signal.throwIfAborted();
      return finishCanvasImage(blob, request, plan);
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ImagePreparationError) throw error;
    throw imageCapabilityUnavailable("The browser could not draw or encode the image.");
  } finally {
    image.onload = null;
    image.onerror = null;
    image.removeAttribute("src");
    if (objectURL !== undefined) URL.revokeObjectURL(objectURL);
    canvas.width = 0;
    canvas.height = 0;
  }
}
