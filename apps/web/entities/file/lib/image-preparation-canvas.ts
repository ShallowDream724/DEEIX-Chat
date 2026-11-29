import { canonicalizeSrgbCanvasOutput, ImagePreparationError, type ImageMetadata } from "./image-metadata.ts";
import type { ImagePreparationPlan } from "./image-preparation-plan.ts";
import type { ImageWorkerRequest, PreparedImageSource } from "./image-preparation.ts";

export const IMAGE_CANVAS_JPEG_QUALITY = 0.9;

type CanvasColorSettings = CanvasRenderingContext2DSettings & { colorType?: "unorm8" | "float16" };

export function imageCapabilityUnavailable(message: string): ImagePreparationError {
  return new ImagePreparationError("IMAGE_CAPABILITY_UNAVAILABLE", message);
}

export function imageDimensionsCoverPlan(width: number, height: number, metadata: ImageMetadata, plan: ImagePreparationPlan): boolean {
  const rotated = metadata.orientation >= 5;
  const expectedWidth = rotated ? metadata.height : metadata.width;
  const expectedHeight = rotated ? metadata.width : metadata.height;
  if (width < plan.width || height < plan.height || width > expectedWidth || height > expectedHeight) return false;
  if ((width - height) * (expectedWidth - expectedHeight) < 0) return false;
  // Native decoding may downsample and round each axis to a whole pixel.
  return Math.abs(width * expectedHeight - height * expectedWidth) <= Math.max(expectedWidth, expectedHeight);
}

export function drawImageToSrgbCanvas(canvas: OffscreenCanvas | HTMLCanvasElement, image: CanvasImageSource, metadata: ImageMetadata, plan: ImagePreparationPlan): void {
  const settings: CanvasColorSettings = { alpha: metadata.hasAlpha, colorSpace: "srgb", colorType: "unorm8" };
  const context = canvas.getContext("2d", settings);
  if (!context) throw imageCapabilityUnavailable("An SDR sRGB canvas is unavailable.");

  // Older browsers omit these attributes but still use the sRGB/unorm8 defaults.
  // Rely on the context settings and avoid pixel readback on privacy-focused browsers.
  const attributes: CanvasColorSettings | undefined = "getContextAttributes" in context ? context.getContextAttributes?.() : undefined;
  if (
    (attributes?.colorSpace !== undefined && attributes.colorSpace !== "srgb") ||
    (attributes?.colorType !== undefined && attributes.colorType !== "unorm8") ||
    (metadata.hasAlpha && attributes?.alpha === false)
  ) {
    throw imageCapabilityUnavailable("An SDR sRGB canvas is unavailable.");
  }

  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, plan.width, plan.height);
}

export async function finishCanvasImage(blob: Blob | null, request: Extract<ImageWorkerRequest, { kind: "prepare" }>, plan: ImagePreparationPlan): Promise<PreparedImageSource> {
  if (!blob?.size || blob.type !== plan.mime) throw imageCapabilityUnavailable("The browser cannot encode the required image format.");
  if (plan.mime === "image/png") {
    const header = new Uint8Array(await blob.slice(0, 33).arrayBuffer());
    if (header.length !== 33 || header[0] !== 137 || header[1] !== 80 || header[2] !== 78 || header[3] !== 71 || header[24] !== 8) {
      throw imageCapabilityUnavailable("The browser did not produce the required PNG8 output.");
    }
  }
  const { source, inspection, policy } = request;
  const extension = plan.mime === "image/jpeg" ? ".jpg" : ".png";
  const name = source.name.replace(/\.[^.]*$/, "") + extension;
  const canonical = await canonicalizeSrgbCanvasOutput(blob);
  const file = new File([canonical], name, { type: plan.mime, lastModified: source.lastModified });
  const metadata: ImageMetadata = {
    ...inspection.metadata,
    format: plan.mime === "image/jpeg" ? "jpeg" : "png",
    mime: plan.mime,
    width: plan.width,
    height: plan.height,
    orientation: 1,
    animated: false,
    bitDepth: 8,
    colorSpace: "srgb",
    sdrColorConfirmed: true,
    jpegAuxiliary: undefined,
  };
  return { file, metadata, policyVersion: policy.version, reusedOriginal: false };
}
