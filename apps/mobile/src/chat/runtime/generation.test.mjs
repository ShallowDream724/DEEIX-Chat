import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chatMessage, makePendingMessage } from "./thread.ts";

const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL("./generation.ts", import.meta.url))],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  plugins: [{
    name: "native-multipart",
    setup(builder) {
      builder.onResolve({ filter: /native-multipart$/ }, () => ({ path: "multipart", namespace: "test" }));
      builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({ contents: "export function appendMultipartFile() {}" }));
    },
  }],
});
const { followGeneration } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);

const imagePrefix = "data:image/png;base64,";
const MiB = 1024 * 1024;

function createRun() {
  const snapshot = makePendingMessage({ publicID: "assistant", runID: "run", role: "assistant", content: "", parentPublicID: "user" });
  return { runID: "run", controller: new AbortController(), saved: true, launched: true, cursor: 0, snapshot };
}

function image(seq, index, b64_json = "AAAA") {
  return { type: "media_image_delta", seq, index, b64_json };
}

function stream(events) {
  const iterator = events[Symbol.iterator]();
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    pull(controller) {
      const { value, done } = iterator.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
    },
  }));
}

test("stream previews keep recent frames, original attachments and index order after reconnect", async () => {
  const run = createRun();
  const original = { fileName: "existing.png", fileURL: "/api/v1/files/existing/content" };
  run.snapshot.attachmentsList = [original];
  const initial = [image(1, 4), image(2, 1), image(3, 3), image(4, 2), image(5, 4, "BBBB"), image(6, 0)];
  const observed = [];
  const published = [];
  const terminal = await followGeneration({
    async observeRun(...args) {
      observed.push(args);
      return stream([image(6, 99), { type: "completed", seq: 7, data: { assistantMessage: { publicID: "assistant" } } }]);
    },
  }, run, async () => stream(initial), (message) => published.push(message.attachmentsList));

  assert.deepEqual(observed, [["run", 6, run.controller.signal]]);
  assert.equal(terminal.result.assistantMessage.publicID, "assistant");
  assert.equal(published.length, initial.length);
  assert.equal(Math.max(...published.map((attachments) => attachments.length)), 5);
  assert.equal(published.at(-1)[0], original);
  assert.deepEqual(published.at(-1).slice(1).map(({ fileName }) => fileName), [1, 3, 4, 5].map((number) => `图片预览 ${number}`));
  assert.equal(published.at(-1).at(-1).fileURL, `${imagePrefix}BBBB`);
});

test("stream preview URLs stay within budget and oversized frames preserve the last preview and final files", async () => {
  const run = createRun();
  const fileIDs = Array.from({ length: 12 }, (_, index) => `file-${index}`);
  const assistantMessage = { ...run.snapshot, status: "success", attachments: JSON.stringify(fileIDs.map((file_id) => ({ file_id }))) };
  const smallLength = 2 * MiB;
  const published = [];
  function* events() {
    for (let index = 0; index < fileIDs.length; index++) {
      yield image(index + 1, index, "A".repeat(smallLength));
    }
    yield image(13, 11, "B".repeat(9 * MiB));
    yield image(14, 11, "C".repeat(8 * MiB - imagePrefix.length));
    yield { type: "completed", seq: 15, data: { assistantMessage } };
  }
  const terminal = await followGeneration({}, run, async () => stream(events()), ({ attachmentsList }) => {
    published.push({
      count: attachmentsList.length,
      urlLength: attachmentsList.reduce((total, attachment) => total + attachment.fileURL.length, 0),
      lastPreviewStartsWith: attachmentsList.at(-1).fileURL[imagePrefix.length],
    });
  });

  assert.equal(published.length, fileIDs.length + 1);
  assert.deepEqual(published.at(-2), { count: 3, urlLength: 3 * (imagePrefix.length + smallLength), lastPreviewStartsWith: "A" });
  assert.deepEqual(published.at(-1), { count: 1, urlLength: 8 * MiB, lastPreviewStartsWith: "C" });
  assert.equal(Math.max(...published.map((snapshot) => snapshot.urlLength)), 8 * MiB);
  assert.deepEqual(chatMessage(terminal.result.assistantMessage).attachmentsList.map((attachment) => attachment.fileID), fileIDs);
});
