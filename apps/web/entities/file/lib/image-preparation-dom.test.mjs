import assert from "node:assert/strict";
import test from "node:test";
import { bytes, chunk, jpeg, png } from "./image-metadata-fixtures.mjs";
import { inspectImageMetadata } from "./image-metadata.ts";
import { prepareImageOnMainThread } from "./image-preparation-dom.ts";
import { processImageWorkerRequest } from "./image-preparation-worker.ts";

const policy = { maxDimension: 1536, version: "image-normalize-v1:1536" };

function prepareRequest(data, name = "original.jpeg") {
  return {
    kind: "prepare",
    source: new File([data], name, { lastModified: 123 }),
    inspection: { metadata: inspectImageMetadata(data), sourceSize: data.length, sourceSha256: "a".repeat(64) },
    policy,
  };
}

function mockDom(t, { width, height }) {
  const originalDocument = globalThis.document;
  const image = {
    naturalWidth: width,
    naturalHeight: height,
    removeAttribute(name) { assert.equal(name, "src"); delete this.src; },
  };
  const canvas = {
    context: { getImageData: () => assert.fail("Image preparation must not read canvas pixels"), drawImage: t.mock.fn() },
    getContext: t.mock.fn(() => canvas.context),
    toBlob: t.mock.fn(),
  };
  globalThis.document = { createElement: name => name === "canvas" ? canvas : image };
  t.after(() => { globalThis.document = originalDocument; });
  const create = t.mock.method(URL, "createObjectURL", () => "blob:source");
  const revoke = t.mock.method(URL, "revokeObjectURL", () => {});
  return { image, canvas, create, revoke };
}

test("DOM decode uses the oriented SDR JPEG primary, including native downsampling", async t => {
  const { image, canvas, create, revoke } = mockDom(t, { width: 1512, height: 2017 });
  const orientation = bytes([255, 225, 0, 34], Buffer.from("Exif\0\0"), [73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
  const primary = jpeg(4000, 3000, [orientation]);
  const request = prepareRequest(bytes(primary, [1, 2, 3]));
  assert.equal(request.inspection.metadata.orientation, 6);
  const pending = prepareImageOnMainThread(request, new AbortController().signal);
  const [decoderSource] = create.mock.calls[0].arguments;
  assert.equal(decoderSource.type, "image/jpeg");
  assert.deepEqual(new Uint8Array(await decoderSource.arrayBuffer()), primary);
  assert.equal(image.src, "blob:source");
  image.onload();
  await Promise.resolve();
  assert.deepEqual(canvas.getContext.mock.calls[0].arguments, ["2d", { alpha: false, colorSpace: "srgb", colorType: "unorm8" }]);
  assert.deepEqual(canvas.context.drawImage.mock.calls[0].arguments, [image, 0, 0, 1152, 1536]);
  const [respond, mime, quality] = canvas.toBlob.mock.calls[0].arguments;
  assert.deepEqual([mime, quality], ["image/jpeg", 0.9]);
  respond(new Blob([jpeg(1152, 1536)], { type: mime }));
  const prepared = await pending;
  assert.deepEqual([prepared.file.name, prepared.file.type, prepared.file.lastModified], ["original.jpg", "image/jpeg", 123]);
  assert.deepEqual([prepared.metadata.width, prepared.metadata.height, prepared.metadata.orientation, prepared.metadata.colorSpace], [1152, 1536, 1, "srgb"]);
  assert.equal(prepared.reusedOriginal, false);
  assert.equal(image.src, undefined);
  assert.equal(revoke.mock.callCount(), 1);
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
});

test("DOM decode rejects the wrong aspect ratio and never upscales a smaller decode", async t => {
  const { image, canvas, revoke } = mockDom(t, { width: 2000, height: 1700 });
  const request = prepareRequest(jpeg());
  const signal = new AbortController().signal;
  const wrongAspect = prepareImageOnMainThread(request, signal);
  const aspectRejected = assert.rejects(wrongAspect, { code: "IMAGE_CAPABILITY_UNAVAILABLE" });
  image.onload();
  await aspectRejected;
  image.naturalWidth = 1200;
  image.naturalHeight = 900;
  const tooSmall = prepareImageOnMainThread(request, signal);
  const sizeRejected = assert.rejects(tooSmall, { code: "IMAGE_CAPABILITY_UNAVAILABLE" });
  image.onload();
  await sizeRejected;
  assert.equal(canvas.getContext.mock.callCount(), 0);
  assert.equal(revoke.mock.callCount(), 2);
});

test("timed out DOM encoding releases the image URL and canvas before a late native callback", async t => {
  const { image, canvas, revoke } = mockDom(t, { width: 4000, height: 3000 });
  const controller = new AbortController();
  const pending = prepareImageOnMainThread(prepareRequest(png(4000, 3000), "transparent.png"), controller.signal);
  image.onload();
  await Promise.resolve();
  assert.equal(canvas.getContext.mock.calls[0].arguments[1].alpha, true);
  const [respond, mime] = canvas.toBlob.mock.calls[0].arguments;
  assert.equal(mime, "image/png");
  const timeout = new Error("Image operation timed out");
  const rejected = assert.rejects(pending, error => error === timeout);
  controller.abort(timeout);
  await rejected;
  assert.equal(image.onload, null);
  assert.equal(image.onerror, null);
  assert.equal(image.src, undefined);
  assert.equal(revoke.mock.callCount(), 1);
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
  respond(new Blob([png(1536, 1152)], { type: mime }));
});

test("DOM fallback does not flatten animation or accept conflicting canvas color space", async t => {
  const { image, canvas, create, revoke } = mockDom(t, { width: 4000, height: 3000 });
  const signal = new AbortController().signal;
  const animation = png(4000, 3000, [chunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0])]);
  await assert.rejects(prepareImageOnMainThread(prepareRequest(animation, "animated.png"), signal), { code: "IMAGE_ANIMATED" });
  assert.equal(create.mock.callCount(), 0);
  canvas.context.getContextAttributes = () => ({ colorSpace: "display-p3" });
  const pending = prepareImageOnMainThread(prepareRequest(jpeg()), signal);
  const rejected = assert.rejects(pending, { code: "IMAGE_CAPABILITY_UNAVAILABLE" });
  image.onload();
  await rejected;
  assert.equal(canvas.toBlob.mock.callCount(), 0);
  assert.equal(revoke.mock.callCount(), 1);
});

test("worker uses its bitmap when ImageDecoder support probing rejects and optional color metadata is absent", async t => {
  const original = { OffscreenCanvas: globalThis.OffscreenCanvas, ImageDecoder: globalThis.ImageDecoder, createImageBitmap: globalThis.createImageBitmap };
  t.after(() => Object.assign(globalThis, original));
  const close = t.mock.fn();
  globalThis.ImageDecoder = { async isTypeSupported() { throw new Error("ImageDecoder unavailable"); } };
  globalThis.createImageBitmap = async source => {
    assert.equal(source.type, "image/jpeg");
    return { width: 2017, height: 1512, close };
  };
  globalThis.OffscreenCanvas = class {
    getContext() { return { getImageData: () => assert.fail("Image preparation must not read canvas pixels"), drawImage() {} }; }
    async convertToBlob() { return new Blob([jpeg(1536, 1152)], { type: "image/jpeg" }); }
  };
  const request = prepareRequest(jpeg());
  const result = await processImageWorkerRequest(request);
  assert.equal(result.file.type, "image/jpeg");
  assert.equal(close.mock.callCount(), 1);

  const badFrameClosed = t.mock.fn();
  globalThis.ImageDecoder = class {
    static async isTypeSupported() { return true; }
    tracks = { ready: Promise.resolve() };
    async decode() { return { image: { displayWidth: 2000, displayHeight: 1700, colorSpace: {}, close: badFrameClosed } }; }
    close() {}
  };
  await processImageWorkerRequest(request);
  assert.equal(badFrameClosed.mock.callCount(), 1);
  assert.equal(close.mock.callCount(), 2);

  globalThis.createImageBitmap = async () => { throw new Error("Worker bitmap unavailable"); };
  await assert.rejects(processImageWorkerRequest(request), { code: "IMAGE_CAPABILITY_UNAVAILABLE" });
});
