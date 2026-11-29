import { ImagePreparationError, sdrJpegDecodeSource } from "./image-metadata.ts";
import { drawImageToSrgbCanvas, finishCanvasImage, IMAGE_CANVAS_JPEG_QUALITY, imageCapabilityUnavailable, imageDimensionsCoverPlan } from "./image-preparation-canvas.ts";
import { planImagePreparation } from "./image-preparation-plan.ts";
import type { ImageSourceInspection, ImageWorkerRequest, PreparedImageSource } from "./image-preparation.ts";
import { inspectImageFile } from "./image-source-inspection.ts";

type NativeImageDecoder = {
  tracks: { ready: Promise<void>; selectedTrack?: { animated: boolean; frameCount: number } };
  decode(options: { frameIndex: number; completeFramesOnly: boolean }): Promise<{ image: VideoFrame }>;
  close(): void;
};
type NativeImageDecoderConstructor = {
  new(options: { type: string; data: ReadableStream<Uint8Array>; desiredWidth: number; desiredHeight: number; colorSpaceConversion: "default"; preferAnimation: boolean }): NativeImageDecoder;
  isTypeSupported(type: string): Promise<boolean>;
};

export async function processImageWorkerRequest(request: ImageWorkerRequest): Promise<ImageSourceInspection | PreparedImageSource> {
  const { source } = request;
  if (request.kind === "inspect") return inspectImageFile(source);
  const { inspection, policy } = request;
  const metadata = inspection.metadata;
  const plan = planImagePreparation(metadata, source.size, policy);
  if (plan.reuse) return { file: source, metadata, policyVersion: policy.version, reusedOriginal: true };
  if (typeof OffscreenCanvas === "undefined") throw imageCapabilityUnavailable("Background sRGB canvas encoding is unavailable.");
  const typedSource = source.type === metadata.mime ? source : source.slice(0, source.size, metadata.mime);
  const decodeSource = sdrJpegDecodeSource(typedSource, metadata);
  let image: ImageBitmap | VideoFrame | undefined;
  let decoder: NativeImageDecoder | undefined;
  let canvas: OffscreenCanvas | undefined;
  try {
    // Type assertion: the browser implements ImageDecoder, but our DOM library
    // does not yet declare it; this optional structural type fills that gap.
    const Decoder = (globalThis as unknown as { ImageDecoder?: NativeImageDecoderConstructor }).ImageDecoder;
    // createImageBitmap has standardized EXIF handling; use it for transformed
    // sources until VideoFrame rotation/flip support is consistent in browsers.
    if (Decoder && metadata.orientation === 1) {
      try {
        if (await Decoder.isTypeSupported(metadata.mime)) {
          decoder = new Decoder({ type: metadata.mime, data: decodeSource.stream(), desiredWidth: plan.decodeWidth, desiredHeight: plan.decodeHeight, colorSpaceConversion: "default", preferAnimation: true });
          await decoder.tracks.ready;
          // `animated` describes the track's animation capability, including a
          // single-frame GIF. Only an additional frame contradicts inspection.
          if ((decoder.tracks.selectedTrack?.frameCount ?? 1) > 1) throw new ImagePreparationError("IMAGE_ANIMATED", "Animated images require an animation-preserving upload route.");
          image = (await decoder.decode({ frameIndex: 0, completeFramesOnly: true })).image;
          const transfer = String(image.colorSpace.transfer);
          if (["pq", "hlg", "smpte2084", "arib-std-b67"].includes(transfer)) throw new ImagePreparationError("IMAGE_COLOR_UNSUPPORTED", "The decoded image requires an unsupported HDR tone-mapping path.");
          // Native drawImage converts SDR precision to unorm8. The decoder's
          // desired size is best effort, so check the frame before rendering.
          if (!imageDimensionsCoverPlan(image.displayWidth, image.displayHeight, metadata, plan)) { image.close(); image = undefined; }
        }
      } catch (error) {
        image?.close();
        image = undefined;
        if (error instanceof ImagePreparationError) throw error;
        // A supported codec can still lack this source's native decode path.
      } finally {
        decoder?.close();
        decoder = undefined;
      }
    }
    if (!image) {
      if (typeof createImageBitmap === "undefined") throw imageCapabilityUnavailable("Background image decoding is unavailable.");
      image = await createImageBitmap(decodeSource, { imageOrientation: "from-image", colorSpaceConversion: "default", premultiplyAlpha: "default" });
      if (!imageDimensionsCoverPlan(image.width, image.height, metadata, plan)) {
        throw imageCapabilityUnavailable("This browser cannot reliably decode the image at the required size and orientation.");
      }
    }
    canvas = new OffscreenCanvas(plan.width, plan.height);
    drawImageToSrgbCanvas(canvas, image, metadata, plan);
    const blob = await canvas.convertToBlob({ type: plan.mime, ...(plan.mime === "image/jpeg" ? { quality: IMAGE_CANVAS_JPEG_QUALITY } : {}) });
    return await finishCanvasImage(blob, request, plan);
  } catch (error) {
    if (error instanceof ImagePreparationError) throw error;
    throw imageCapabilityUnavailable("The image could not be decoded or encoded in the background.");
  } finally {
    image?.close();
    decoder?.close();
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
}

// Type assertion: this file runs in a dedicated worker while the app's TS config
// loads DOM globals; use the worker's messaging shape without changing that lib.
const scope = globalThis as unknown as { postMessage?: (message: unknown) => void; onmessage: ((event: MessageEvent<ImageWorkerRequest>) => void) | null };
if (typeof scope.postMessage === "function" && typeof document === "undefined") {
  scope.onmessage = async event => {
    try { scope.postMessage?.({ ok: true, result: await processImageWorkerRequest(event.data) }); }
    catch (error) {
      const typed = error instanceof ImagePreparationError ? error : new ImagePreparationError("IMAGE_INVALID", "The image could not be inspected.");
      scope.postMessage?.({ ok: false, code: typed.code, message: typed.message });
    }
  };
}
