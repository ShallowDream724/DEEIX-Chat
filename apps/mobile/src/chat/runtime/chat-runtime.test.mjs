import assert from "node:assert/strict";
import test from "node:test";
import { mediaRequest, submissionTask } from "./media.ts";
import { savedPayload, temporaryPayload } from "./request.ts";
import { readChatStream } from "./stream.ts";
import { chatMessage, makePendingMessage, mergeMessages, selectBranch, visibleBranch } from "./thread.ts";

function message(publicID, parentPublicID, id, role, content = publicID) {
  return makePendingMessage({ publicID, parentPublicID, id, role, content, runID: "", status: "success" });
}

test("tail pagination preserves a different selected branch when the root becomes available", () => {
  const root = message("root", "", 1, "user");
  const original = message("original", "root", 2, "assistant");
  const followUp = message("follow-up", "original", 3, "user");
  const retry = message("retry", "root", 4, "assistant");
  const tail = [original, followUp, retry];
  assert.deepEqual(visibleBranch(tail, new Map()).map((row) => row.publicID), ["retry"]);
  const selected = selectBranch(tail, new Map(), "original");
  const merged = mergeMessages(tail, [root], true);
  const result = visibleBranch(merged, selected, "original");
  assert.deepEqual(result.map((row) => row.publicID), ["root", "original", "follow-up"]);
  assert.deepEqual(result[1].versionIDs, ["original", "retry"]);
  assert.strictEqual(result[2], followUp);
});

test("saved send forwards server options, attachment references and retry ancestry", () => {
  const target = {
    parent: "question",
    source: message("answer", "question", 2, "assistant"),
    branchReason: "retry",
    reuseUser: true,
  };
  const body = savedPayload({
    content: "  solve  ",
    fileIDs: ["stored-question"],
    controls: { reasoning: "high" },
    skillIDs: [7],
    selectedToolIDs: [9],
    knowledgeBaseIDs: ["kb1"],
  }, "example", "run_1", target);
  assert.equal(body.contentType, "mixed");
  assert.equal(body.content, "solve");
  assert.equal(body.parentMessagePublicID, "question");
  assert.equal(body.sourceMessagePublicID, "answer");
  assert.deepEqual(body.fileIDs, ["stored-question"]);
  assert.deepEqual(body.controls, { reasoning: "high" });
  assert.deepEqual(body.skillIDs, [7]);
  assert.deepEqual(body.selectedToolIDs, [9]);
  assert.deepEqual(body.knowledgeBaseIDs, ["kb1"]);
});

test("attachment-only sends satisfy the server binding without displaying substitute text", () => {
  const body = savedPayload({
    content: "",
    fileIDs: ["image"],
    attachments: [{ fileID: "image", fileName: "image.png", fileKind: "image" }],
  }, "vision", "run_1", { parent: "" });
  assert.ok(body.content.length > 0);
  assert.equal(body.content.trim(), "");
  assert.equal(body.contentType, "image");
  assert.equal(chatMessage({
    ...message("posted", "", 1, "user", body.content),
    attachments: JSON.stringify([{ file_id: "image", file_name: "image.png" }]),
  }).content, "");
});

test("history preserves canonical image metadata and legacy attachment aliases", () => {
  const history = chatMessage({
    ...message("posted", "", 1, "user", ""),
    attachments: JSON.stringify([
      { file_id: "photo-id", file_name: "120459034.jpg", kind: "file", mime_type: "image/jpeg", detected_mime: "application/octet-stream", file_size: 321 },
      { fileId: "other-image", name: "生成结果", fileCategory: "image", fileUrl: "/api/v1/files/other-image/content", sizeBytes: "1024" },
      { fileID: "notes", fileName: "notes.txt", mimeType: "text/plain" },
    ]),
  });
  assert.deepEqual(history.attachmentsList.map(({ fileID, fileName, mimeType, fileKind, fileURL, sizeBytes }) => [fileID, fileName, mimeType, fileKind, fileURL, sizeBytes]), [
    ["photo-id", "120459034.jpg", "image/jpeg", "image", undefined, 321],
    ["other-image", "生成结果", undefined, "image", "/api/v1/files/other-image/content", 1024],
    ["notes", "notes.txt", "text/plain", "file", undefined, undefined],
  ]);
});

test("temporary transcript preserves multipart attachment indexes after a canceled empty answer", () => {
  const first = message("first", "", 0, "user", "");
  const canceled = message("canceled", "first", 0, "assistant", "");
  const figure = { uri: "file:///first.png", name: "first.png", mimeType: "image/png" };
  const newer = { uri: "file:///new.png", name: "new.png", mimeType: "image/png" };
  const { payload, attachments } = temporaryPayload(
    { content: "explain", temporaryAttachments: [newer] }, "model", "scope", "run",
    [first, canceled], new Map([["first", [figure]]]),
  );
  assert.deepEqual(payload.messages, [{ role: "user", content: "explain" }]);
  assert.deepEqual(attachments, [
    { messageIndex: 0, attachment: figure },
    { messageIndex: 0, attachment: newer },
  ]);
});

test("media requests select real generation, editing and extension endpoints", () => {
  function catalogModel(kinds, protocols = [], capabilities = {}) {
    return {
      kindsJSON: JSON.stringify(kinds), protocolsJSON: JSON.stringify(protocols),
      capabilitiesJSON: JSON.stringify(capabilities),
    };
  }
  const image = catalogModel(["image_gen", "image_edit"], ["openai_image_generations", "openai_image_edits"]);
  const video = catalogModel(["video_gen"], ["xai_video", "xai_video_extensions"],
    { mediaTasks: { video_extension: { defaultOptions: { duration: 8 } } } });
  const prompt = { content: "solve" };
  const reference = { ...prompt, fileIDs: ["img"], attachments: [{ fileID: "img", fileName: "image.png", mimeType: "image/png" }] };
  const sourceVideo = { ...prompt, fileIDs: ["vid"], attachments: [{ fileID: "vid", fileName: "source.mp4", mimeType: "video/mp4" }] };
  const cases = [
    [image, prompt, "image_generation", "/media/images/generations/stream"],
    [image, reference, "image_edit", "/media/images/edits/stream"],
    [video, reference, "video_generation", "/media/videos/generations/stream"],
    [video, sourceVideo, "video_extension", "/media/videos/extensions/stream"],
  ];
  for (const [model, input, task, endpoint] of cases) {
    const decision = submissionTask(model, input, false);
    assert.equal(decision.task, task);
    assert.equal(decision.error, undefined);
    const request = mediaRequest(task, input, "fixture", "run", { parent: "ancestor" }, decision.options);
    assert.equal(request.endpoint, endpoint);
    assert.equal(request.payload.parentMessagePublicID, "ancestor");
    if (task === "video_extension") {
      assert.equal(request.payload.sourceVideoFileID, "vid");
      assert.deepEqual(request.payload.options, { duration: 8 });
    }
  }
  assert.match(submissionTask(image, prompt, true).error, /临时对话/);
  assert.equal(submissionTask(catalogModel(["chat"]), reference, false).task, "chat");
});

test("the mobile reader delivers Unicode deltas before terminal and accepts a truncated suffix after terminal", async () => {
  const encoder = new TextEncoder();
  const result = { userMessage: { publicID: "user" }, assistantMessage: { publicID: "assistant" } };
  const delta = encoder.encode(JSON.stringify({ type: "delta", delta: '题图 🧮 {"quoted":true}' }) + "\n");
  let controller;
  const body = new ReadableStream({ start(value) { controller = value; } });
  const eventController = new AbortController();
  let receivedDelta;
  const firstEvent = new Promise((resolve) => { receivedDelta = resolve; });
  const pending = readChatStream(new Response(body), {
    signal: eventController.signal,
    onEvent(event) { if (event.type === "delta") receivedDelta(event.delta); },
  });
  for (const byte of delta) controller.enqueue(Uint8Array.of(byte));
  assert.equal(await firstEvent, '题图 🧮 {"quoted":true}');
  controller.enqueue(encoder.encode(JSON.stringify({ type: "completed", data: result }) + "\n{"));
  assert.deepEqual(await pending, { result });
});

test("explicit abort stops a pending read and incomplete generations reject", async () => {
  let canceled = false;
  const body = new ReadableStream({ cancel() { canceled = true; } });
  const controller = new AbortController();
  const pending = readChatStream(new Response(body), {
    signal: controller.signal, onEvent() { assert.fail("no events expected"); },
  });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(canceled, true);
  await assert.rejects(readChatStream(new Response('{"type":"delta","delta":"partial"}\n{"type":'), {
    signal: new AbortController().signal, onEvent() {},
  }), /连接中断/);
});
