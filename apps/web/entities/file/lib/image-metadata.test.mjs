import assert from "node:assert/strict";
import test from "node:test";
import { inspectImageMetadata, sdrJpegDecodeSource } from "./image-metadata.ts";
import { IMAGE_WORKING_BYTE_LIMIT, planImagePreparation } from "./image-preparation-plan.ts";
import { bytes, u32, chunk, png, jpeg } from "./image-metadata-fixtures.mjs";

const segment = (marker, payload) => bytes([255, marker, (payload.length + 2) >>> 8, (payload.length + 2) & 255], payload);
const xmp = packet => segment(225, bytes(Buffer.from("http://ns.adobe.com/xap/1.0/\0"), Buffer.from(packet)));
const adobeXmp = properties => xmp(`<rdf:Description xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/" ${properties}/>`);
const mpf = segment(226, Buffer.from("MPF\0"));
const iso = (...info) => segment(226, bytes(Buffer.from("urn:iso:std:iso:ts:21496:-1\0"), ...info));
const isoVersion = [0, 0, 0, 0];
const policy = { maxDimension: 1536, version: "image-normalize-v1:1536" };

test("container signatures override MIME guesses and PNG alpha/depth are explicit", () => {
  const metadata = inspectImageMetadata(png());
  assert.equal(metadata.format, "png");
  assert.equal(metadata.hasAlpha, true);
  assert.equal(metadata.width, 800);
  assert.equal(inspectImageMetadata(png(800, 600, [], 16)).colorSpace, "srgb");
  assert.equal(inspectImageMetadata(png(800, 600, [chunk("tRNS", [0])], 8, 2)).hasAlpha, true);
  assert.throws(() => inspectImageMetadata(new Uint8Array(100)), { code: "IMAGE_UNSUPPORTED" });
  assert.throws(() => inspectImageMetadata(png().subarray(0, 35)), { code: "IMAGE_INVALID" });
});

test("APNG, GIF and WebP animation are identified without a pixel decode", () => {
  assert.equal(inspectImageMetadata(png(10, 10, [chunk("acTL", bytes(u32(2), u32(0)))])).animated, true);
  const header = bytes(Buffer.from("GIF89a"), [1, 0, 1, 0, 0, 0, 0]);
  const frame = [44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 68, 1, 0];
  assert.equal(inspectImageMetadata(bytes(header, frame, [59])).animated, false);
  assert.equal(inspectImageMetadata(bytes(header, frame, frame, [59])).animated, true);
  const webpChunk = (type, content) => bytes(Buffer.from(type), [content.length, 0, 0, 0], content);
  const body = bytes(Buffer.from("WEBP"), webpChunk("VP8X", [2, 0, 0, 0, 0, 0, 0, 0, 0, 0]), webpChunk("ANMF", []));
  const webp = bytes(Buffer.from("RIFF"), [body.length, 0, 0, 0], body);
  assert.equal(inspectImageMetadata(webp).animated, true);
  assert.throws(() => planImagePreparation(inspectImageMetadata(webp), webp.length, { maxDimension: 1536, version: "image-normalize-v1:1536" }), { code: "IMAGE_ANIMATED" });
});

test("EXIF orientation, HDR/gain-map exclusions, and JPEG dimensions are inspected", () => {
  const exif = bytes(Buffer.from("Exif\0\0II"), [42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
  const segment = bytes([255, 225, (exif.length + 2) >>> 8, (exif.length + 2) & 255], exif);
  const metadata = inspectImageMetadata(jpeg(4000, 3000, [segment]));
  assert.equal(metadata.orientation, 6);
  assert.deepEqual([metadata.width, metadata.height], [4000, 3000]);
  assert.equal(inspectImageMetadata(jpeg(100, 100, [bytes([255, 226, 0, 6], Buffer.from("MPF\0"))])).jpegAuxiliary.kind, "mpf");
  assert.equal(inspectImageMetadata(png(100, 100, [chunk("cICP", [9, 16, 0, 1])])).colorSpace, "unsupported");
});

test("optional EXIF cannot reject decodable screenshots, while valid rotation and container checks remain", () => {
  const exif = (type, value, count = 1) => bytes(Buffer.from("Exif\0\0II"), [42, 0, 8, 0, 0, 0, 1, 0, 18, 1, type, 0, count, 0, 0, 0, value, 0, 0, 0, 0, 0, 0, 0]);
  const withExif = data => jpeg(1320, 2868, [bytes([255, 225, (data.length + 2) >>> 8, (data.length + 2) & 255], data)]);
  // Both user-provided screenshots use TIFF LONG / count 1 / value 0.
  for (const data of [exif(4, 0), exif(3, 0), exif(3, 9), exif(3, 6, 2), exif(4, 6), exif(3, 6).subarray(0, 20), bytes(Buffer.from("Exif\0\0"))]) {
    const source = withExif(data);
    const metadata = inspectImageMetadata(source);
    assert.equal(metadata.orientation, 1);
    assert.deepEqual([metadata.width, metadata.height], [1320, 2868]);
    assert.throws(() => inspectImageMetadata(source.subarray(0, source.length - 2)), { code: "IMAGE_INVALID" });
  }
  for (let value = 1; value <= 8; value++) assert.equal(inspectImageMetadata(withExif(exif(3, value))).orientation, value);
  const bigEndian = bytes(Buffer.from("Exif\0\0MM"), [0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, 8, 0, 0, 0, 0, 0, 0]);
  assert.equal(inspectImageMetadata(withExif(bigEndian)).orientation, 8);
  const outOfBounds = exif(3, 6); outOfBounds.fill(255, 10, 14);
  assert.equal(inspectImageMetadata(withExif(outOfBounds)).orientation, 1);
});

test("plans resize once, preserve aspect and alpha, round JPEG decode upward, and honor 0", () => {
  const metadata = inspectImageMetadata(jpeg());
  const plan = planImagePreparation(metadata, 1024, { maxDimension: 1536, version: "image-normalize-v1:1536" });
  assert.deepEqual([plan.width, plan.height, plan.decodeWidth, plan.decodeHeight, plan.mime], [1536, 1152, 2000, 1500, "image/jpeg"]);
  const disabled = planImagePreparation(metadata, 1024, { maxDimension: 0, version: "image-normalize-v1:0" });
  assert.equal(disabled.reuse, true);
  const alpha = planImagePreparation(inspectImageMetadata(png(4000, 3000)), 1024, { maxDimension: 1536, version: "image-normalize-v1:1536" });
  assert.equal(alpha.mime, "image/png");
  const rotated = planImagePreparation({ ...metadata, orientation: 6 }, 1024, { maxDimension: 1536, version: "image-normalize-v1:1536" });
  assert.deepEqual([rotated.width, rotated.height], [1152, 1536]);
  assert.throws(() => planImagePreparation({ ...metadata, width: 30000, height: 30000 }, 1024, { maxDimension: 1536, version: "image-normalize-v1:1536" }), { code: "IMAGE_MEMORY_LIMIT" });
  assert.throws(() => planImagePreparation(metadata, 1024, { maxDimension: 100, version: "image-normalize-v1:1536" }), { code: "IMAGE_UNSUPPORTED" });
});

test("8K 29 MiB input fits its own bounded decode reservation", () => {
  const plan = planImagePreparation(inspectImageMetadata(png(7680, 4320)), 29 * 1024 * 1024, { maxDimension: 1536, version: "image-normalize-v1:1536" });
  assert.deepEqual([plan.width, plan.height], [1536, 864]);
  assert.ok(plan.workingBytes < 256 * 1024 * 1024);
  assert.ok(plan.workingBytes > 128 * 1024 * 1024);
});

test("a 10 MiB 48-megapixel camera JPEG fits the bounded decode plan", () => {
  const sourceSize = 10 * 1024 * 1024;
  const metadata = inspectImageMetadata(jpeg(8000, 6000, [mpf]));
  const plan = planImagePreparation(metadata, sourceSize, policy);
  assert.deepEqual([plan.width, plan.height, plan.reuse], [1536, 1152, false]);
  assert.ok(plan.workingBytes >= 8000 * 6000 * 4);
  assert.ok(plan.workingBytes < IMAGE_WORKING_BYTE_LIMIT);
  assert.throws(() => planImagePreparation(inspectImageMetadata(jpeg(12000, 9000)), sourceSize, policy), { code: "IMAGE_MEMORY_LIMIT" });
});

test("SDR PNG16 must normalize to PNG8; color chunks use PNG3 precedence", () => {
  const policy = { maxDimension: 1536, version: "image-normalize-v1:1536" };
  const source = png(800, 600, [chunk("sRGB", [0])], 16);
  const metadata = inspectImageMetadata(source);
  assert.equal(metadata.bitDepth, 16);
  assert.equal(metadata.colorSpace, "srgb");
  const plan = planImagePreparation(metadata, source.length, policy);
  assert.equal(plan.reuse, false);
  assert.equal(plan.mime, "image/png");
  assert.ok(plan.workingBytes >= 800 * 600 * 16);
  const displayP3 = inspectImageMetadata(png(800, 600, [chunk("cICP", [12, 13, 0, 1])], 16));
  assert.equal(displayP3.colorSpace, "icc");
  assert.equal(displayP3.sdrColorConfirmed, true);
  assert.equal(planImagePreparation(displayP3, 1024, policy).reuse, false);
  const unknownIcc = inspectImageMetadata(png(800, 600, [chunk("iCCP", [1])], 16));
  assert.equal(unknownIcc.colorSpace, "unsupported");
  const hdr = inspectImageMetadata(png(800, 600, [chunk("cICP", [9, 16, 0, 1]), chunk("sRGB", [0])], 16));
  assert.equal(hdr.colorSpace, "unsupported");
  assert.throws(() => planImagePreparation(hdr, 1024, policy), { code: "IMAGE_COLOR_UNSUPPORTED" });
});

test("ordinary MPF and known SDR gain-map bases are isolated; unknown or HDR bases reject", async () => {
  const primary = jpeg(800, 600, [mpf, adobeXmp('hdrgm:Version="1.0"')]);
  const secondary = jpeg(100, 100, [adobeXmp('hdrgm:Version="1.0" hdrgm:BaseRenditionIsHDR="False"')]);
  const data = bytes(primary, secondary);
  const metadata = inspectImageMetadata(data);
  assert.equal(metadata.jpegAuxiliary.kind, "gainmap-sdr");
  assert.equal(metadata.jpegAuxiliary.primaryByteLength, primary.length);
  assert.equal(planImagePreparation(metadata, data.length, { maxDimension: 1536, version: "image-normalize-v1:1536" }).reuse, false);
  const clean = new Uint8Array(await sdrJpegDecodeSource(new Blob([data]), metadata).arrayBuffer());
  assert.equal(inspectImageMetadata(clean).jpegAuxiliary, undefined);
  assert.equal(Buffer.from(clean).includes(Buffer.from("hdrgm")), false);
  assert.equal(Buffer.from(clean).includes(Buffer.from("MPF\0")), false);
  assert.equal(inspectImageMetadata(bytes(jpeg(800, 600, [mpf]), jpeg(100, 100))).jpegAuxiliary.kind, "mpf");
  const hdr = jpeg(100, 100, [adobeXmp('hdrgm:Version="1.0" hdrgm:BaseRenditionIsHDR="True"')]);
  const hdrBase = inspectImageMetadata(bytes(primary, hdr));
  assert.equal(hdrBase.colorSpace, "unsupported");
  assert.equal(inspectImageMetadata(bytes(primary, hdr.subarray(0, hdr.length - 2))).colorSpace, "unsupported");
  assert.equal(inspectImageMetadata(bytes(jpeg(800, 600, [mpf, iso(isoVersion)]), jpeg(100, 100))).colorSpace, "unsupported");
  assert.equal(inspectImageMetadata(bytes(jpeg(800, 600, [mpf, adobeXmp('hdrgm:Version="2.0"')]), secondary)).colorSpace, "unsupported");
  assert.equal(inspectImageMetadata(data.subarray(0, data.length - 2)).jpegAuxiliary.kind, "gainmap-sdr");
  assert.throws(() => inspectImageMetadata(primary.subarray(0, primary.length - 2)), { code: "IMAGE_INVALID" });
});

test("MPF and Motion Photo JPEGs retain their EXIF and ICC as optional tails are removed", async () => {
  const exif = segment(225, bytes(Buffer.from("Exif\0\0II"), [42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]));
  const icc = segment(226, bytes(Buffer.from("ICC_PROFILE\0"), [1, 1], Buffer.from("camera-display-p3-profile")));
  const motion = xmp('<rdf:Description xmlns:Camera="http://ns.google.com/photos/1.0/camera/" Camera:MotionPhoto="1"/>');
  const expected = jpeg(4000, 3000, [exif, icc]);
  const video = bytes(u32(24), Buffer.from("ftypmp42"), u32(0), Buffer.from("mp42mp41"));
  for (const [declarations, trailer, kind] of [
    [[motion], video, "trailing-data"],
    [[mpf, motion], bytes([0, 0], jpeg(300, 200), video), "mpf"],
    [[mpf], bytes(Buffer.from("vendor attachment"), video), "mpf"],
    [[mpf], bytes([255, 216, 255, 225, 0, 15], Buffer.from("cut short")), "mpf"],
    [[mpf, motion, adobeXmp('hdrgm:Version="1.0"')], bytes(jpeg(300, 200), video), "gainmap-sdr"],
  ]) {
    const primary = jpeg(4000, 3000, [exif, ...declarations, icc]);
    const source = bytes(primary, trailer);
    const metadata = inspectImageMetadata(source);
    assert.equal(metadata.animated, false);
    assert.equal(metadata.orientation, 6);
    assert.equal(metadata.colorSpace, "icc");
    assert.equal(metadata.jpegAuxiliary.kind, kind);
    assert.equal(metadata.jpegAuxiliary.primaryByteLength, primary.length);
    assert.deepEqual(new Uint8Array(await sdrJpegDecodeSource(new Blob([source]), metadata).arrayBuffer()), expected);
  }
});

test("maximum-sized APP1 XMP and vendor segments cannot misclassify ordinary SDR camera metadata", () => {
  const description = '<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" dc:identifier="camera_21496.jpg"/>';
  const maxXmp = xmp(description.padEnd(65533 - Buffer.byteLength("http://ns.adobe.com/xap/1.0/\0")));
  const maxVendor = segment(225, bytes(Buffer.from("vendor hdrgm:Version 21496"), new Uint8Array(65533 - Buffer.byteLength("vendor hdrgm:Version 21496"))));
  assert.equal(maxXmp.length, 65537);
  assert.equal(maxVendor.length, 65537);
  const metadata = inspectImageMetadata(jpeg(4000, 3000, [maxVendor, maxXmp]));
  assert.equal(metadata.colorSpace, "srgb");
  assert.equal(metadata.jpegAuxiliary, undefined);
});

test("ISO gain maps distinguish SDR bases from HDR bases and support indexed auxiliary gaps", () => {
  const channel = bytes(u32(0), u32(1), u32(2), u32(1), u32(1), u32(1), u32(0), u32(1), u32(0), u32(1));
  const versionedIso = (base, alt, flags = 0x40) => iso(isoVersion, [flags], u32(base), u32(1), u32(alt), u32(1), channel);
  const sdr = jpeg(400, 300, [versionedIso(0, 3)]);
  const hdr = jpeg(400, 300, [versionedIso(3, 0)]);
  const primary = jpeg(4000, 3000, [mpf, iso(isoVersion)]);
  assert.equal(inspectImageMetadata(bytes(primary, sdr)).jpegAuxiliary.kind, "gainmap-sdr");
  const oldSdr = jpeg(400, 300, [iso(isoVersion, [0x48], u32(1), u32(0), u32(3), new Uint8Array(20))]);
  assert.equal(inspectImageMetadata(bytes(primary, oldSdr)).jpegAuxiliary.kind, "gainmap-sdr");
  const conflicting = jpeg(4000, 3000, [mpf, iso(isoVersion), adobeXmp('hdrgm:Version="1.0"')]);
  for (const aux of [hdr, jpeg(400, 300, [versionedIso(0, 3, 0x44)])]) {
    const source = bytes(conflicting, aux);
    assert.throws(() => planImagePreparation(inspectImageMetadata(source), source.length, policy), { code: "IMAGE_COLOR_UNSUPPORTED" });
  }

  const gap = Buffer.from("camera-private-data");
  const indexedPrimary = (offset, size) => jpeg(4000, 3000, [segment(226, bytes(
    Buffer.from("MPF\0MM"), [0, 42], u32(8), [0, 1],
    [0xb0, 0x02, 0, 7], u32(32), u32(26), u32(0),
    new Uint8Array(16), u32(0), u32(size), u32(offset), u32(0),
  )), iso(isoVersion)]);
  const tiffStart = 10;
  const offset = indexedPrimary(0, 0).length + gap.length - tiffStart;
  assert.equal(inspectImageMetadata(bytes(indexedPrimary(offset, sdr.length), gap, sdr)).jpegAuxiliary.kind, "gainmap-sdr");
  assert.equal(inspectImageMetadata(bytes(indexedPrimary(offset, hdr.length), gap, hdr)).colorSpace, "unsupported");
  assert.equal(inspectImageMetadata(bytes(indexedPrimary(0xffffffff, sdr.length), gap, sdr)).colorSpace, "unsupported");

  const directory = xmp(`<rdf:Description xmlns:C="http://ns.google.com/photos/1.0/container/" xmlns:I="http://ns.google.com/photos/1.0/container/item/">
    <C:Directory><rdf:Seq><rdf:li><C:Item I:Mime="image/jpeg" I:Semantic="Primary" I:Padding="${gap.length}"/></rdf:li>
    <rdf:li><C:Item I:Mime="image/jpeg" I:Semantic="GainMap" I:Length="${hdr.length}"/></rdf:li></rdf:Seq></C:Directory></rdf:Description>`);
  const gContainer = jpeg(4000, 3000, [directory, adobeXmp('hdrgm:Version="1.0"')]);
  assert.equal(inspectImageMetadata(bytes(gContainer, gap, sdr)).jpegAuxiliary.kind, "gainmap-sdr");
  assert.equal(inspectImageMetadata(bytes(gContainer, gap, hdr)).colorSpace, "unsupported");
});

test("JPEG ICC profiles retain SDR conversion and reject explicit PQ or HLG transfers", () => {
  const iccParts = transfer => {
    const profile = new Uint8Array(156);
    profile.set(u32(profile.length));
    profile.set(Buffer.from("acsp"), 36);
    profile.set(bytes(u32(1), Buffer.from("cicp"), u32(144), u32(12), Buffer.from("cicp"), u32(0), [12, transfer, 0, 1]), 128);
    const part = (index, data) => segment(226, bytes(Buffer.from("ICC_PROFILE\0"), [index, 2], data));
    return [part(2, profile.subarray(150)), part(1, profile.subarray(0, 150))];
  };
  assert.equal(inspectImageMetadata(jpeg(100, 100, iccParts(13))).colorSpace, "icc");
  for (const transfer of [16, 18]) {
    const source = jpeg(100, 100, iccParts(transfer));
    assert.throws(() => planImagePreparation(inspectImageMetadata(source), source.length, policy), { code: "IMAGE_COLOR_UNSUPPORTED" });
  }
});

test("complete JPEGs with private trailers normalize the primary image without accepting truncation", async () => {
  const primary = jpeg(1080, 2400);
  for (const trailer of [bytes([0, 0]), bytes(Buffer.from("screenshot-metadata")), jpeg(2, 2), bytes([255])]) {
    const source = bytes(primary, trailer);
    const metadata = inspectImageMetadata(source);
    assert.deepEqual([metadata.width, metadata.height], [1080, 2400]);
    assert.equal(metadata.jpegAuxiliary.kind, "trailing-data");
    const clean = new Uint8Array(await sdrJpegDecodeSource(new Blob([source]), metadata).arrayBuffer());
    assert.deepEqual(clean, primary);
    assert.equal(inspectImageMetadata(clean).jpegAuxiliary, undefined);
    assert.equal(planImagePreparation(metadata, source.length, { maxDimension: 1536, version: "image-normalize-v1:1536" }).reuse, false);
  }
  assert.throws(() => inspectImageMetadata(primary.subarray(0, primary.length - 1)), { code: "IMAGE_INVALID" });
  assert.throws(() => inspectImageMetadata(primary.subarray(0, primary.length - 2)), { code: "IMAGE_INVALID" });
  // A trailer cannot repair a truncated segment or substitute for an EOI.
  assert.throws(() => inspectImageMetadata(bytes(primary.subarray(0, 12), Buffer.from("metadata"))), { code: "IMAGE_INVALID" });
});
