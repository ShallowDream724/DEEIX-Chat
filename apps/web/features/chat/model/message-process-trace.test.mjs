import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { Script } from "node:vm";
import * as replyProcess from "@deeix/core/chat/reply-process";
import { transformSync } from "next/dist/build/swc/index.js";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

function loadModel(path, dependencies = {}) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const compiled = transformSync(source, {
    jsc: {
      parser: { syntax: "typescript", tsx: path.endsWith(".tsx") },
      transform: { react: { runtime: "automatic" } },
      target: "es2022",
    },
    module: { type: "commonjs" },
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
const sharedDependencies = { "@deeix/core/chat/reply-process": replyProcess };
const processTrace = loadModel("./message-process-trace.ts", sharedDependencies);
const { insertAssistantTraceText } = processTrace;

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

const childrenOnly = ({ children }) => children;
const omit = () => null;
const { MessageAgentTrace } = loadModel("../components/message/message-agent-trace.tsx", {
  ...sharedDependencies,
  "lucide-react": { Sparkles: omit },
  "@/components/animate-ui/icons/chevron-down": { ChevronDown: omit },
  "@/components/ui/accordion": {
    Accordion: childrenOnly, AccordionItem: childrenOnly, AccordionTrigger: childrenOnly, AccordionContent: childrenOnly,
  },
  "@/components/ui/marker": { Marker: childrenOnly, MarkerContent: childrenOnly },
  "@/features/chat/components/message/message-agent-trace-step": { AgentTraceStep: ({ title }) => title },
  "@/features/chat/components/message/message-agent-tool-step": {
    AgentToolStepRow: omit,
    buildToolGroupSteps: (events) => events.map(({ event }) => ({ key: event.eventID, toolStatus: event.status })),
    isToolChainStepActive: ({ toolStatus }) => toolStatus === "streaming",
  },
  "@/features/chat/hooks/use-chat-elapsed-duration": { useChatElapsedDurationMS: omit },
  "@/features/chat/hooks/use-chat-trace-labels": {
    useChatTraceLabels: () => ({
      think: { rowDone: "Thought", duration: (time) => time },
      run: {
        titleDone: "Processed",
        titleActive: "Processing",
        duration: (time) => `Elapsed ${time}`,
        thinkRounds: String,
        toolCalls: String,
        labelSeparator: " · ",
      },
    }),
  },
  "@/features/chat/model/duration": loadModel("./duration.ts", sharedDependencies),
  "@/features/chat/model/message-process-trace": processTrace,
  "@/lib/utils": { cn: () => "" },
  "@/shared/components/markdown/streamdown-render": { StreamdownRender: ({ content }) => content },
  "@/shared/hooks/use-auto-expand-disclosure": { useAutoExpandDisclosure: () => ({ open: true }) },
});

test("the Web trace header uses the observed span of completed agent events", () => {
  const time = (seconds) => new Date(seconds * 1000).toISOString();
  const thinking = { status: "completed", contentMarkdown: "Thought", roundID: "round", startedAt: time(1) };
  const tools = { status: "completed", roundID: "round", startedAt: time(4) };
  const mapped = thread.mapProcessTrace({
    enabled: true,
    status: "completed",
    upstreamThink: thinking,
    tools,
    events: [
      { ...thinking, eventType: "think", seq: 1, eventID: "think", endedAt: time(3) },
      { ...traceText(2, "I will check"), startedAt: time(3), endedAt: time(60) },
      { ...tools, eventType: "tool", seq: 3, eventID: "tool", endedAt: time(6) },
    ],
  });
  const props = { events: mapped.events, activeThinkBlock: mapped.upstreamThink, activeToolBlock: mapped.tools };
  const completed = renderToStaticMarkup(createElement(MessageAgentTrace, { ...props, autoCollapseReady: true, messageStreaming: false }));
  assert.match(completed, /Processed.*Elapsed 5\.0s/);
  const active = renderToStaticMarkup(createElement(MessageAgentTrace, { ...props, autoCollapseReady: false, messageStreaming: true }));
  assert.match(active, /Processing/);
  assert.doesNotMatch(active, /Elapsed|I will check/);
  const unknown = renderToStaticMarkup(createElement(MessageAgentTrace, {
    ...props,
    events: mapped.events.map((event) => event.eventID === "tool" ? { ...event, endedAt: undefined } : event),
    autoCollapseReady: true,
    messageStreaming: false,
  }));
  assert.match(unknown, /Processed/);
  assert.doesNotMatch(unknown, /Elapsed/);
});
