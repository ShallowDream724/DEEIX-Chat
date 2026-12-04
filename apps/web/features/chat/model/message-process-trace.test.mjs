import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { Script } from "node:vm";
import { isAssistantTextEvent } from "@deeix/core/chat/reply-process";
import { transformSync } from "next/dist/build/swc/index.js";

function loadModel(path, dependencies = {}) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const compiled = transformSync(source, {
    jsc: { parser: { syntax: "typescript" }, target: "es2022" }, module: { type: "commonjs" },
  }).code;
  const module = { exports: {} };
  const require = createRequire(import.meta.url);
  new Script(`(function(require, module, exports) { ${compiled}\n})`).runInThisContext()(
    (name) => dependencies[name] ?? (name.startsWith("@/") ? {} : require(name)),
    module,
    module.exports,
  );
  return module.exports;
}

const reasoningEffort = { normalizeMessageReasoningEffort: () => undefined };
const thread = loadModel("./chat-thread.ts", {
  "@/features/chat/model/chat-reasoning-effort": reasoningEffort,
  "@/shared/components/markdown/ui-blocks/ui-block-state": { isUIBlockState: () => false },
});
const submit = loadModel("./message-submit.ts");
const { settleCompletedExchange } = loadModel("./message-submit-exchange.ts", {
  "@/features/chat/model/chat-reasoning-effort": reasoningEffort,
  "@/features/chat/model/chat-thread": thread,
  "@/features/chat/model/message-submit": submit,
  "@/features/chat/utils/chat-runtime": { resolveGenerationErrorId: () => undefined },
});
const { insertAssistantTraceText } = loadModel("./message-process-trace.ts", {
  "@deeix/core/chat/reply-process": { isAssistantTextEvent },
});

const traceText = (seq, contentMarkdown) => ({
  eventID: `event-${seq}`, eventType: "assistant_text", phase: "assistant_text", stage: "assistant_text",
  seq, contentMarkdown, title: "", summary: "", status: "completed",
});
const legacySteps = [
  { key: "thinking", kind: "think", seq: 1 },
  { key: "first-tool", kind: "tool", seq: 3 },
  { key: "second-tool", kind: "tool", seq: 5 },
];
const trace = {
  status: "completed",
  enabled: true,
  events: [traceText(4, "Let me check a second source."), traceText(2, "**I'll look that up.**")],
};

test("completed and reloaded replies insert visible Markdown by event sequence", () => {
  const assistantMessage = {
    publicID: "answer",
    role: "assistant",
    status: "success",
    content: "Here is the final answer.",
    processTrace: trace,
  };
  const settled = settleCompletedExchange(
    { assistantStreaming: true, assistantText: `${trace.events.map((event) => event.contentMarkdown).join("")}${assistantMessage.content}` },
    { assistantMessage, userMessage: { publicID: "question" } },
    { assistantOnlyBranch: false, clientRunID: "run", terminalStreamError: null },
  );
  const reloaded = thread.mapServerMessage(assistantMessage);
  assert.equal(settled.assistantText, assistantMessage.content);
  assert.equal(reloaded.content, assistantMessage.content);
  for (const reply of [settled.assistantProcessTrace, reloaded.processTrace]) {
    const result = insertAssistantTraceText(legacySteps, reply.events, false);
    assert.deepEqual(result.map(({ key }) => key), [
      "thinking", "assistant-text:event-2", "first-tool", "assistant-text:event-4", "second-tool",
    ]);
    assert.deepEqual(result.flatMap(({ content }) => content ? [content] : []), [
      "**I'll look that up.**", "Let me check a second source.",
    ]);
  }
  const summary = { ...trace, detailOmitted: true };
  assert.equal(submit.toPendingProcessTrace(summary).detailOmitted, true);
  assert.equal(thread.mapProcessTrace(summary).detailOmitted, true);
});

test("the live body and old traces keep their existing timeline", () => {
  const mappedEvents = thread.mapProcessTrace(trace).events;
  assert.equal(insertAssistantTraceText(legacySteps, mappedEvents, true), legacySteps);
  const legacyEvent = { ...traceText(2, "Internal activity"), eventType: "process", phase: "process", stage: "process" };
  assert.equal(insertAssistantTraceText(legacySteps, [legacyEvent], false), legacySteps);
});
