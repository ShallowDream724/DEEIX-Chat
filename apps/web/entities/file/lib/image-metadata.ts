/** Container inspection only: no image decoder or pixel allocation. */
export type ImageFormat = "jpeg" | "png" | "webp" | "gif";
export type ImageMetadata = {
  format: ImageFormat;
  mime: string;
  /** Encoded dimensions, before EXIF orientation. */
  width: number;
  height: number;
  orientation: number;
  animated: boolean;
  hasAlpha: boolean;
  bitDepth: number;
  colorSpace: "srgb" | "icc" | "unsupported";
  /** Explicit SDR signaling for higher-depth wide-gamut PNG inputs. */
  sdrColorConfirmed?: boolean;
  /** Decode only this standalone SDR primary, removing auxiliary declarations. */
  jpegAuxiliary?: { kind: "mpf" | "gainmap-sdr" | "trailing-data"; primaryByteLength: number; stripRanges: [number, number][] };
};

export type ImagePreparationErrorCode = "IMAGE_INVALID" | "IMAGE_UNSUPPORTED" | "IMAGE_ANIMATED" | "IMAGE_COLOR_UNSUPPORTED" | "IMAGE_MEMORY_LIMIT" | "IMAGE_CAPABILITY_UNAVAILABLE" | "IMAGE_SOURCE_UNAVAILABLE" | "IMAGE_TIMEOUT";
export class ImagePreparationError extends Error {
  code: ImagePreparationErrorCode;
  constructor(code: ImagePreparationErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = "ImagePreparationError";
  }
}

const invalid = (): never => { throw new ImagePreparationError("IMAGE_INVALID", "The image container is invalid or incomplete."); };
const ascii = (data: Uint8Array, start: number, length: number) => String.fromCharCode(...data.subarray(start, start + length));
const be16 = (data: Uint8Array, start: number) => (data[start] << 8) | data[start + 1];
const be32 = (data: Uint8Array, start: number) => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(start);
const le32 = (data: Uint8Array, start: number) => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(start, true);

type JpegSegment = { marker: number; start: number; payload: number; end: number };
type GainmapRendition = "sdr" | "hdr" | "unknown";
const ICC_SIGNATURE = "ICC_PROFILE\0";
const MPF_SIGNATURE = "MPF\0";
const ISO_GAINMAP_SIGNATURE = "urn:iso:std:iso:ts:21496:-1\0";
const XMP_SIGNATURE = "http://ns.adobe.com/xap/1.0/\0";
const EXTENDED_XMP_SIGNATURE = "http://ns.adobe.com/xmp/extension/\0";
const xmpDecoder = new TextDecoder();

function jpegSegmentStartsWith(data: Uint8Array, segment: JpegSegment, signature: string): boolean {
  return segment.end - segment.payload >= signature.length && ascii(data, segment.payload, signature.length) === signature;
}

/** Read only the explicit HDR CICP transfer tag, leaving ICC conversion to the browser. */
function jpegIccHasHdrTransfer(data: Uint8Array, segments: JpegSegment[]): boolean {
  if (!segments.length || segments.length > 255) return false;
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const { payload, end } of segments) {
    const index = payload + ICC_SIGNATURE.length;
    if (index + 2 > end) return false;
    const part = data[index] - 1;
    if (part < 0 || part >= segments.length || parts[part] || data[index + 1] !== segments.length) return false;
    parts[part] = data.subarray(index + 2, end);
    total += parts[part].length;
  }
  let profile = parts[0];
  if (parts.length > 1) {
    profile = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) { profile.set(part, offset); offset += part.length; }
  }
  if (profile.length < 132 || ascii(profile, 36, 4) !== "acsp") return false;
  const size = be32(profile, 0);
  const count = be32(profile, 128);
  if (size > profile.length || 132 + count * 12 > size) return false;
  for (let entry = 132; entry < 132 + count * 12; entry += 12) {
    if (ascii(profile, entry, 4) !== "cicp") continue;
    const offset = be32(profile, entry + 4);
    const length = be32(profile, entry + 8);
    if (length >= 12 && offset + length <= size && ascii(profile, offset, 4) === "cicp") {
      const transfer = profile[offset + 9];
      if (transfer === 16 || transfer === 18) return true;
    }
  }
  return false;
}

/** Walk JPEG markers and byte-stuffed entropy; this does not decode samples. */
function scanJpeg(data: Uint8Array, start: number, limit = data.length, headersOnly = false): { end?: number; segments: JpegSegment[] } {
  const segments: JpegSegment[] = [];
  if (start + 2 > limit || data[start] !== 0xff || data[start + 1] !== 0xd8) return { segments };
  let offset = start + 2;
  let entropy = false;
  let sawScan = false;
  while (offset < limit) {
    if (entropy) while (offset < limit && data[offset] !== 0xff) offset++;
    const markerStart = offset;
    if (offset === limit || data[offset++] !== 0xff) break;
    while (offset < limit && data[offset] === 0xff) offset++;
    if (offset === limit) break;
    const marker = data[offset++];
    if (entropy && (marker === 0 || marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9) return { end: sawScan ? offset : undefined, segments };
    if (marker === 0xd8 || marker === 0 || offset + 2 > limit) break;
    const length = be16(data, offset);
    if (length < 2 || offset + length > limit || segments.length >= 65536) break;
    if (headersOnly && marker === 0xda) break;
    segments.push({ marker, start: markerStart, payload: offset + 2, end: offset + length });
    offset += length;
    entropy = marker === 0xda;
    sawScan ||= entropy;
  }
  return { segments };
}

/** MP Entry offsets are relative to the TIFF header following the MPF signature. */
function mpfImages(data: Uint8Array, segment: JpegSegment, primaryEnd: number): [number, number][] {
  const start = segment.payload + MPF_SIGNATURE.length;
  if (segment.end - start < 8) return [];
  const order = ascii(data, start, 2);
  if (order !== "MM" && order !== "II") return [];
  const little = order === "II";
  const view = new DataView(data.buffer, data.byteOffset + start, segment.end - start);
  const ifd = view.getUint32(4, little);
  if (view.getUint16(2, little) !== 42 || ifd < 8 || ifd + 2 > view.byteLength) return [];
  const entries = view.getUint16(ifd, little);
  if (ifd + 2 + entries * 12 > view.byteLength) return [];
  for (let i = 0; i < entries; i++) {
    const entry = ifd + 2 + i * 12;
    if (view.getUint16(entry, little) !== 0xb002 || view.getUint16(entry + 2, little) !== 7) continue;
    const length = view.getUint32(entry + 4, little);
    const offset = view.getUint32(entry + 8, little);
    if (length < 32 || length > 256 * 16 || length % 16 || offset < 8 || offset + length > view.byteLength) return [];
    const images: [number, number][] = [];
    for (let mpEntry = offset + 16; mpEntry < offset + length; mpEntry += 16) {
      const imageStart = start + view.getUint32(mpEntry + 8, little);
      const imageSize = view.getUint32(mpEntry + 4, little);
      if (imageStart >= primaryEnd && imageStart < data.length && imageSize >= 2) images.push([imageStart, Math.min(data.length, imageStart + imageSize)]);
    }
    return images;
  }
  return [];
}

function isoGainmapRendition(data: Uint8Array, start: number, end: number): GainmapRendition {
  if (end - start < 5 || be16(data, start) !== 0) return "unknown";
  const flags = data[start + 4];
  // The current layout stores independent headroom fractions. Older Android
  // encoders could share their denominator and signal backward direction.
  const sharedDenominator = (flags & 8) !== 0;
  const channelCount = flags & 0x80 ? 3 : 1;
  if (end - start < 5 + (sharedDenominator ? 12 + 20 * channelCount : 16 + 40 * channelCount)) return "unknown";
  const baseDenominator = be32(data, start + (sharedDenominator ? 5 : 9));
  const alternateDenominator = sharedDenominator ? baseDenominator : be32(data, start + 17);
  if (!baseDenominator || !alternateDenominator) return "unknown";
  const base = be32(data, start + (sharedDenominator ? 9 : 5)) / baseDenominator;
  const alternate = be32(data, start + 13) / alternateDenominator;
  if (flags & 4 || base > alternate) return "hdr";
  return base < alternate ? "sdr" : "unknown";
}

function adobeGainmapRendition(packet: string): GainmapRendition | "declared" | undefined {
  const namespace = packet.match(/\bxmlns:([\w.-]+)\s*=\s*["']http:\/\/ns\.adobe\.com\/hdr-gain-map\/1\.0\/["']/);
  if (!namespace) return undefined;
  if (/<!DOCTYPE|<!ENTITY/i.test(packet)) return "unknown";
  const prefix = namespace[1].replace(/\./g, "\\.");
  const values = (name: string) => {
    const property = `${prefix}:${name}`;
    const pattern = new RegExp(`\\s${property}\\s*=\\s*["']([^"']*)["']|<${property}\\s*>([^<]*)</${property}\\s*>`, "g");
    return Array.from(packet.matchAll(pattern), match => (match[1] ?? match[2]).trim());
  };
  const version = values("Version");
  const base = values("BaseRenditionIsHDR").map(value => value.toLowerCase());
  if (base.includes("true")) return "hdr";
  if (version.some(value => value !== "1.0") || base.some(value => value !== "false")) return "unknown";
  // Adobe v1 defaults the base rendition to SDR when the property is absent.
  return version.length ? "sdr" : "declared";
}

/** GContainer places each item after the preceding item's encoded bytes and padding. */
function gContainerGainmap(packet: string, primaryEnd: number, sourceSize: number): [number, number] | "declared" | undefined {
  const container = packet.match(/\bxmlns:([\w.-]+)\s*=\s*["']http:\/\/ns\.google\.com\/photos\/1\.0\/container\/["']/)?.[1].replace(/\./g, "\\.");
  const item = packet.match(/\bxmlns:([\w.-]+)\s*=\s*["']http:\/\/ns\.google\.com\/photos\/1\.0\/container\/item\/["']/)?.[1].replace(/\./g, "\\.");
  if (!container || !item) return undefined;
  const tags = new RegExp(`<${container}:Item\\s[^>]*>`, "g");
  let offset = primaryEnd;
  for (const [tag] of packet.matchAll(tags)) {
    const attribute = (name: string) => tag.match(new RegExp(`\\s${item}:${name}\\s*=\\s*["']([^"']*)["']`))?.[1];
    const semantic = attribute("Semantic");
    const length = Number(attribute("Length") ?? 0);
    const padding = Number(attribute("Padding") ?? 0);
    if (semantic === "GainMap") {
      return Number.isSafeInteger(offset) && offset < sourceSize && Number.isSafeInteger(length) && length >= 2 && attribute("Mime") === "image/jpeg"
        ? [offset, Math.min(sourceSize, offset + length)] : "declared";
    }
    if (Number.isSafeInteger(length) && length >= 0 && Number.isSafeInteger(padding) && padding >= 0) offset += (semantic === "Primary" ? 0 : length) + padding;
    else offset = NaN;
  }
}

function inspectJpeg(data: Uint8Array, metadata: ImageMetadata) {
  const primary = scanJpeg(data, 0);
  const primaryEnd = primary.end;
  if (primaryEnd === undefined) return invalid();
  const stripRanges: [number, number][] = [];
  const mpfSegments: JpegSegment[] = [];
  const iccSegments: JpegSegment[] = [];
  const containerGainmaps: [number, number][] = [];
  const renditions = new Set<GainmapRendition>();
  let hasGainmap = false;
  const inspectSegments = (segments: JpegSegment[], isPrimary: boolean) => {
    for (const segment of segments) {
      const { marker, payload: start, end } = segment;
      if (isPrimary && [0xc0, 0xc1, 0xc2].includes(marker)) {
        if (end - start < 6 || metadata.width) return invalid();
        metadata.bitDepth = data[start];
        metadata.height = be16(data, start + 1);
        metadata.width = be16(data, start + 3);
        if (data[start + 5] !== 1 && data[start + 5] !== 3) metadata.colorSpace = "unsupported";
      } else if (isPrimary && marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) metadata.colorSpace = "unsupported";
      else if (marker === 0xe2) {
        if (isPrimary && jpegSegmentStartsWith(data, segment, ICC_SIGNATURE)) iccSegments.push(segment);
        if (isPrimary && jpegSegmentStartsWith(data, segment, MPF_SIGNATURE)) {
          mpfSegments.push(segment);
          stripRanges.push([segment.start, end]);
        } else if (jpegSegmentStartsWith(data, segment, ISO_GAINMAP_SIGNATURE)) {
          hasGainmap = true;
          const infoStart = start + ISO_GAINMAP_SIGNATURE.length;
          if (isPrimary) {
            stripRanges.push([segment.start, end]);
            // ISO's primary segment normally contains only the two version fields.
            if (end - infoStart < 4 || be16(data, infoStart) !== 0) renditions.add("unknown");
            else if (end - infoStart > 4) renditions.add(isoGainmapRendition(data, infoStart, end));
          } else renditions.add(isoGainmapRendition(data, infoStart, end));
        }
      } else if (marker === 0xe1) {
        if (isPrimary && jpegSegmentStartsWith(data, segment, "Exif\0\0")) metadata.orientation = exifOrientation(data.subarray(start, end));
        const xmpStart = jpegSegmentStartsWith(data, segment, XMP_SIGNATURE) ? start + XMP_SIGNATURE.length
          : jpegSegmentStartsWith(data, segment, EXTENDED_XMP_SIGNATURE) ? start + EXTENDED_XMP_SIGNATURE.length + 40 : undefined;
        if (xmpStart === undefined) continue;
        if (isPrimary) stripRanges.push([segment.start, end]);
        if (xmpStart > end) continue;
        const packet = xmpDecoder.decode(data.subarray(xmpStart, end));
        if (isPrimary) {
          const gainmap = gContainerGainmap(packet, primaryEnd, data.length);
          if (gainmap) {
            hasGainmap = true;
            if (gainmap !== "declared") containerGainmaps.push(gainmap);
          }
        }
        const rendition = adobeGainmapRendition(packet);
        if (rendition) {
          hasGainmap = true;
          if (rendition !== "declared") renditions.add(rendition);
        } else if (packet.includes("http://ns.apple.com/HDRGainMap/1.0/") && packet.includes("urn:com:apple:photo:2020:aux:hdrgainmap")) {
          hasGainmap = true;
          renditions.add("sdr");
        }
      }
    }
  };
  inspectSegments(primary.segments, true);
  if (iccSegments.length && metadata.colorSpace !== "unsupported") metadata.colorSpace = jpegIccHasHdrTransfer(data, iccSegments) ? "unsupported" : "icc";
  if (mpfSegments.length || hasGainmap) {
    // Direction can live in an auxiliary header. The primary EOI is already
    // verified, so a missing auxiliary or unrelated trailer cannot truncate it.
    const inspectedOffsets = new Map<number, number>();
    const inspectIndexed = (images: [number, number][]) => {
      for (const [start, end] of images) {
        if (inspectedOffsets.size >= 256) break;
        if ((inspectedOffsets.get(start) ?? 0) >= end) continue;
        inspectSegments(scanJpeg(data, start, end, true).segments, false);
        inspectedOffsets.set(start, end);
      }
    };
    inspectIndexed(containerGainmaps);
    for (const mpf of mpfSegments) {
      if (inspectedOffsets.size >= 256) break;
      inspectIndexed(mpfImages(data, mpf, primaryEnd));
    }
    let offset = primaryEnd;
    for (let images = 0; images < 256 && offset < data.length; images++) {
      while (offset < data.length && data[offset] === 0) offset++;
      if (data[offset] !== 0xff || data[offset + 1] !== 0xd8) break;
      const auxiliary = scanJpeg(data, offset);
      inspectSegments(auxiliary.segments, false);
      if (auxiliary.end === undefined) break;
      offset = auxiliary.end;
    }
    if (renditions.has("hdr") || renditions.has("unknown") || hasGainmap && !renditions.has("sdr")) metadata.colorSpace = "unsupported";
    else metadata.jpegAuxiliary = { kind: hasGainmap ? "gainmap-sdr" : "mpf", primaryByteLength: primaryEnd, stripRanges };
  } else if (primaryEnd !== data.length) {
    metadata.jpegAuxiliary = { kind: "trailing-data", primaryByteLength: primaryEnd, stripRanges };
  }
}

/** Blob slices retain only the SDR JPEG codestream and its EXIF/ICC metadata. */
export function sdrJpegDecodeSource(source: Blob, metadata: ImageMetadata): Blob {
  const auxiliary = metadata.jpegAuxiliary;
  if (!auxiliary) return source;
  const parts: Blob[] = [];
  let start = 0;
  for (const [from, to] of auxiliary.stripRanges) {
    if (from < start || to < from || to > auxiliary.primaryByteLength) return invalid();
    parts.push(source.slice(start, from));
    start = to;
  }
  parts.push(source.slice(start, auxiliary.primaryByteLength));
  return new Blob(parts, { type: "image/jpeg" });
}

/**
 * Only call for a NEW serialization of a verified sRGB/unorm8 canvas. Removing
 * its redundant color declarations changes no encoded pixels and makes the
 * canonical SDR result reusable after selection in a later session. Unknown
 * source ICC profiles must still go through native color conversion first.
 */
export async function canonicalizeSrgbCanvasOutput(blob: Blob): Promise<Blob> {
  const data = new Uint8Array(await blob.arrayBuffer());
  const ranges: [number, number][] = [];
  if (blob.type === "image/jpeg") {
    const jpeg = scanJpeg(data, 0);
    if (jpeg.end !== data.length) return invalid();
    for (const segment of jpeg.segments) {
      if (segment.marker === 0xe2 && jpegSegmentStartsWith(data, segment, ICC_SIGNATURE)) ranges.push([segment.start, segment.end]);
    }
  } else if (blob.type === "image/png") {
    // Preserve every IDAT byte and CRC. Whole ancillary chunks can be removed
    // without recomputing checksums or invoking the image encoder again.
    inspectImageMetadata(data);
    for (let offset = 8; offset < data.length;) {
      const end = offset + 12 + be32(data, offset);
      if (["iCCP", "cICP", "gAMA", "cHRM"].includes(ascii(data, offset + 4, 4))) ranges.push([offset, end]);
      offset = end;
    }
  } else return invalid();
  if (!ranges.length) return blob;
  const parts: Blob[] = [];
  let start = 0;
  for (const [from, to] of ranges) { parts.push(blob.slice(start, from)); start = to; }
  parts.push(blob.slice(start));
  return new Blob(parts, { type: blob.type });
}

function exifOrientation(data: Uint8Array): number {
  // EXIF is optional metadata. Some screenshot exporters write an unspecified
  // orientation (including LONG/0); it must not invalidate the image container.
  // Only a well-formed SHORT orientation can override the native default.
  const start = ascii(data, 0, 6) === "Exif\0\0" ? 6 : 0;
  if (data.length < start + 8) return 1;
  const order = ascii(data, start, 2);
  if (order !== "II" && order !== "MM") return 1;
  const view = new DataView(data.buffer, data.byteOffset + start, data.byteLength - start);
  const little = order === "II";
  if (view.getUint16(2, little) !== 42) return 1;
  const offset = view.getUint32(4, little);
  if (offset < 8 || offset + 2 > view.byteLength) return 1;
  const count = view.getUint16(offset, little);
  if (offset + 2 + count * 12 > view.byteLength) return 1;
  for (let i = 0; i < count; i++) {
    const entry = offset + 2 + i * 12;
    if (view.getUint16(entry, little) !== 0x112) continue;
    if (view.getUint16(entry + 2, little) !== 3 || view.getUint32(entry + 4, little) !== 1) return 1;
    const value = view.getUint16(entry + 8, little);
    if (value < 1 || value > 8) return 1;
    return value;
  }
  return 1;
}

/** Identify a supported container from its first 12 bytes, independently of MIME. */
export function identifyImageFormat(data: Uint8Array): ImageFormat | undefined {
  if (data[0] === 0xff && data[1] === 0xd8) return "jpeg";
  if (ascii(data, 0, 8) === "\x89PNG\r\n\x1a\n") return "png";
  if (ascii(data, 0, 4) === "RIFF" && ascii(data, 8, 4) === "WEBP") return "webp";
  if (["GIF87a", "GIF89a"].includes(ascii(data, 0, 6))) return "gif";
}

export function inspectImageMetadata(data: Uint8Array): ImageMetadata {
  const metadata: ImageMetadata = { format: "jpeg", mime: "image/jpeg", width: 0, height: 0, orientation: 1, animated: false, hasAlpha: false, bitDepth: 8, colorSpace: "srgb" };
  if (data.length < 12) return invalid();
  const format = identifyImageFormat(data);
  if (format === "png") {
    metadata.format = "png";
    metadata.mime = "image/png";
    let end = false;
    let pixels = false;
    let colorPriority = 0;
    const setColor = (priority: number, space: ImageMetadata["colorSpace"], confirmed = false) => {
      if (priority < colorPriority) return;
      colorPriority = priority;
      metadata.colorSpace = space;
      metadata.sdrColorConfirmed = confirmed;
    };
    for (let offset = 8; offset < data.length;) {
      if (offset + 12 > data.length) return invalid();
      const length = be32(data, offset);
      const type = ascii(data, offset + 4, 4);
      const start = offset + 8;
      if (start + length + 4 > data.length) return invalid();
      if (offset === 8 && (type !== "IHDR" || length !== 13)) return invalid();
      if (type === "IHDR") {
        if (offset !== 8 || length !== 13) return invalid();
        metadata.width = be32(data, start);
        metadata.height = be32(data, start + 4);
        metadata.bitDepth = data[start + 8];
        const colorType = data[start + 9];
        if (![0, 2, 3, 4, 6].includes(colorType) || data[start + 10] !== 0 || data[start + 11] !== 0 || data[start + 12] > 1) return invalid();
        const validDepths = colorType === 3 ? [1, 2, 4, 8] : colorType === 0 ? [1, 2, 4, 8, 16] : [8, 16];
        if (!validDepths.includes(metadata.bitDepth)) return invalid();
        metadata.hasAlpha = colorType === 4 || colorType === 6;
      } else if (type === "acTL") {
        if (length !== 8 || be32(data, start) === 0) return invalid();
        metadata.animated = true;
      } else if (type === "tRNS") metadata.hasAlpha = true;
      else if (type === "iCCP") setColor(50, "icc");
      else if (type === "sRGB") {
        if (length !== 1 || data[start] > 3) return invalid();
        setColor(80, "srgb", true);
      }
      else if (type === "cICP") {
        if (length !== 4) return invalid();
        // PNG3 gives cICP precedence over all other color chunks. Full-range
        // sRGB and Display-P3 are SDR regardless of 8/16-bit sample precision.
        const sdr = [1, 12].includes(data[start]) && data[start + 1] === 13 && data[start + 2] === 0 && data[start + 3] === 1;
        setColor(100, sdr ? data[start] === 1 ? "srgb" : "icc" : "unsupported", sdr);
      } else if (type === "gAMA") {
        if (length !== 4 || be32(data, start) === 0) return invalid();
        if (be32(data, start) !== 45455) setColor(30, "icc");
      } else if (type === "cHRM") setColor(30, "icc");
      else if (type === "eXIf") metadata.orientation = exifOrientation(data.subarray(start, start + length));
      else if (type === "IDAT") pixels = true;
      else if (type === "IEND") {
        if (length !== 0 || start + 4 !== data.length) return invalid();
        end = true;
        break;
      }
      offset = start + length + 4;
    }
    if (!end || !pixels) return invalid();
  } else if (format === "jpeg") {
    inspectJpeg(data, metadata);
  } else if (format === "webp") {
    metadata.format = "webp";
    metadata.mime = "image/webp";
    if (le32(data, 4) + 8 !== data.length) return invalid();
    let pixels = false;
    for (let offset = 12; offset < data.length;) {
      if (offset + 8 > data.length) return invalid();
      const type = ascii(data, offset, 4);
      const length = le32(data, offset + 4);
      const start = offset + 8;
      if (start + length > data.length) return invalid();
      if (type === "VP8X") {
        if (length !== 10) return invalid();
        metadata.animated = !!(data[start] & 2);
        metadata.hasAlpha = !!(data[start] & 16);
        metadata.width = 1 + data[start + 4] + (data[start + 5] << 8) + (data[start + 6] << 16);
        metadata.height = 1 + data[start + 7] + (data[start + 8] << 8) + (data[start + 9] << 16);
      } else if (type === "VP8 ") {
        if (length < 10 || ascii(data, start + 3, 3) !== "\x9d\x01\x2a") return invalid();
        if (!metadata.width) {
          metadata.width = (data[start + 6] | data[start + 7] << 8) & 0x3fff;
          metadata.height = (data[start + 8] | data[start + 9] << 8) & 0x3fff;
        }
        pixels = true;
      } else if (type === "VP8L") {
        if (length < 5 || data[start] !== 0x2f) return invalid();
        const bits = le32(data, start + 1);
        if (!metadata.width) { metadata.width = 1 + (bits & 0x3fff); metadata.height = 1 + ((bits >>> 14) & 0x3fff); }
        metadata.hasAlpha ||= !!(bits & 0x10000000);
        pixels = true;
      } else if (type === "ANIM" || type === "ANMF") { metadata.animated = true; pixels = true; }
      else if (type === "ALPH") metadata.hasAlpha = true;
      else if (type === "ICCP") metadata.colorSpace = "icc";
      else if (type === "EXIF") metadata.orientation = exifOrientation(data.subarray(start, start + length));
      offset = start + length + (length & 1);
      if (offset > data.length) return invalid();
    }
    if (!pixels) return invalid();
  } else if (format === "gif") {
    metadata.format = "gif";
    metadata.mime = "image/gif";
    metadata.width = data[6] | data[7] << 8;
    metadata.height = data[8] | data[9] << 8;
    let offset = 13 + ((data[10] & 0x80) ? 3 * (1 << ((data[10] & 7) + 1)) : 0);
    let frames = 0;
    let end = false;
    while (offset < data.length) {
      const block = data[offset++];
      if (block === 0x3b) { end = true; break; }
      if (block === 0x2c) {
        if (offset + 9 > data.length) return invalid();
        const flags = data[offset + 8];
        offset += 9 + ((flags & 0x80) ? 3 * (1 << ((flags & 7) + 1)) : 0);
        if (offset >= data.length || data[offset] < 2 || data[offset] > 8) return invalid();
        offset++;
        frames++;
      } else if (block === 0x21) {
        const label = data[offset++];
        if (label === 0xf9 && data[offset] === 4) metadata.hasAlpha ||= !!(data[offset + 1] & 1);
      } else return invalid();
      while (true) {
        if (offset >= data.length) return invalid();
        const length = data[offset++];
        if (length === 0) break;
        offset += length;
        if (offset > data.length) return invalid();
      }
    }
    if (!end || frames === 0) return invalid();
    metadata.animated = frames > 1;
  } else throw new ImagePreparationError("IMAGE_UNSUPPORTED", "This image format cannot be prepared reliably in this browser. Convert it to SDR PNG or JPEG first.");
  if (!metadata.width || !metadata.height) return invalid();
  // Precision alone is not HDR. A 16-bit PNG with conventional sRGB/default
  // samples or explicit SDR cICP can be quantized by the native SDR canvas.
  if (metadata.bitDepth > 8 && (metadata.format !== "png" || metadata.colorSpace !== "srgb" && !metadata.sdrColorConfirmed)) metadata.colorSpace = "unsupported";
  return metadata;
}
