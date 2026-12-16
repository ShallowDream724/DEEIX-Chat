import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
import { isRecord } from "@deeix/core/type-guards";
import { transformSync } from "next/dist/build/swc/index.js";

const noOp = () => {};
const ref = (current) => ({ current });
const empty = [];
const pricing = { currency: "USD", mode: "token", inputUSDPerMTokens: 2, outputUSDPerMTokens: 5, tiers: [] };

function hookDispatcher() {
  const slots = [];
  let index = 0;
  let effects = [];
  const memo = (factory, deps) => {
    const i = index++;
    if (!slots[i] || deps.some((dep, position) => !Object.is(dep, slots[i].deps[position]))) slots[i] = { value: factory(), deps };
    return slots[i].value;
  };
  const hooks = {
    useRef: (initial) => memo(() => ref(initial), []),
    useState(initial) {
      const state = memo(() => ({ value: initial }), []);
      return [state.value, (next) => { state.value = typeof next === "function" ? next(state.value) : next; }];
    },
    useMemo: memo,
    useCallback: (callback, deps) => memo(() => callback, deps),
    useEffect(callback, deps) {
      const i = index++;
      const previous = slots[i];
      if (!previous || deps.some((dep, position) => !Object.is(dep, previous.deps[position]))) {
        effects.push(() => { previous?.cleanup?.(); slots[i] = { deps, cleanup: callback() }; });
      }
    },
  };
  hooks.useLayoutEffect = hooks.useEffect;
  return { hooks, render(callback) {
    index = 0;
    effects = [];
    const value = callback();
    for (const effect of effects) effect();
    return value;
  } };
}

const sourceRoot = new URL("../../../", import.meta.url);
const compiled = new Map();
function modules(mocks, globals) {
  const cache = new Map();
  function load(name) {
    if (Object.hasOwn(mocks, name)) return mocks[name];
    if (!name.startsWith("@/")) throw Error(`Unexpected module ${name}`);
    if (!cache.has(name)) {
      const module = { exports: {} };
      cache.set(name, module);
      let code = compiled.get(name);
      if (!code) {
        code = transformSync(readFileSync(new URL(`${name.slice(2)}.ts`, sourceRoot), "utf8"), {
          jsc: { parser: { syntax: "typescript" }, target: "es2022" }, module: { type: "commonjs" },
        }).code;
        compiled.set(name, code);
      }
      new Script(`(function(require, module, exports, window, document) { ${code}\n})`).runInThisContext()(
        load, module, module.exports, globals.window, globals.document,
      );
    }
    return cache.get(name).exports;
  }
  return load;
}

function scenario(cameraMode, serverRequiresSelection = false, submission = {}) {
  const { hooks, render: renderHooks } = hookDispatcher();
  const conversation = { publicID: cameraMode ? "saved-camera" : "ordinary", model: "source-model", title: "Saved chat", cameraMode };
  const requests = [];
  const reads = [];
  const messages = submission.messages ?? empty;
  let draft = "Could you explain the next step?";
  let quote = "quote-v1";
  let exchanges = {};
  class ApiError extends Error {
    constructor(code) { super(code); this.errorCode = code; }
  }
  const succeeded = { userMessage: { publicID: "user-1" }, assistantMessage: { publicID: "assistant-1", status: "success" } };
  const load = modules({
    react: hooks,
    "next-intl": { useTranslations: () => (key) => key },
    sonner: { toast: { error: noOp } },
    "@deeix/core": { UI_BLOCK_FORMAT_VERSION: 1 },
    "@deeix/core/type-guards": { isRecord },
    "@/entities/model": {},
    "@/shared/auth/resolve-access-token": { resolveAccessToken: async () => "test-token" },
    "@/shared/auth/session": { readSessionID: () => "test-session" },
    "@/shared/api/http-client": { ApiError },
    "@/shared/api/message-revision": {},
    "@/shared/lib/conversation-edit-conflict": {},
    "@/shared/api/conversation": {
      getConversation: async () => conversation,
      async listMessagesPage(_token, _id, { beforeID, pageSize }) {
        submission.historyReads?.push([beforeID, pageSize]);
        await submission.onHistoryRead?.(beforeID);
        return { results: submission.olderMessages?.filter((message) => message.id < beforeID).slice(-pageSize) ?? [] };
      },
      async getCameraQuestionConversation(_token, id) {
        reads.push(id);
        return {
          conversationID: id, mode: "standard", model: "source-model", requiresSelection: serverRequiresSelection,
          modes: [
            { id: "standard", model: "source-model", quote, pricing },
            { id: "advanced", model: "reasoning-model", quote },
          ],
        };
      },
      async streamMessage(_token, id, payload) {
        const body = JSON.parse(JSON.stringify(payload));
        requests.push({ id, body });
        if (cameraMode && body.cameraQuote !== quote) throw new ApiError("camera.explanation_mode_unavailable");
        return succeeded;
      },
      async streamImageGeneration(_token, id, payload) {
        requests.push({ id, body: payload });
        return succeeded;
      },
    },
    "@/shared/api/conversation-stream-error": { ConversationStreamDisconnectedError: class extends Error {} },
    "@/shared/lib/system-notifications": { notifyResponseCompletion: noOp },
    "@/shared/lib/input-limit": { getInputLimitReasons: () => empty },
    "@/shared/lib/secure-id": { createSecureUUID: () => "turn-1" },
    "@/features/chat/hooks/use-chat-exchange-sync": { useChatExchangeSync: noOp },
    "@/features/chat/hooks/use-chat-hidden-runs": { useChatHiddenRuns: () => ({ getStatus: noOp }) },
    "@/features/chat/hooks/use-chat-queue-dispatch": { useChatQueueDispatch: noOp },
    "@/features/chat/hooks/use-chat-stop-message": { useChatStopMessage: () => noOp },
    "@/features/chat/hooks/use-chat-submission-queue": { useChatSubmissionQueue: () => ({
      queuedSubmissions: empty, queuedSubmissionsRef: ref(empty), sendQueuedAfterCurrentRef: ref(new Set()), setQueuedSubmissions: noOp,
    }) },
    "@/features/chat/lib/reply-speech-stream": { registerReplySpeechStream: noOp },
    "@/features/chat/lib/response-completion": { publishResponseCompletion: noOp },
    "@/features/chat/model/conversation-metadata-refresh": {
      conversationTitleFromFirstUserMessage: () => "",
      shouldPollGeneratedConversationMetadata: () => false,
    },
    "@/features/chat/model/chat-task": { resolveChatSubmitDecision: () => ({ task: submission.task ?? "chat" }) },
    "@/features/chat/model/chat-thread": { toBranchKey: () => "root", mapServerMessage: (message) => ({ ...message, serverMessageID: message.id }) },
    "@/features/chat/model/media-image-preview": {},
    "@/features/chat/model/message-submit-exchange": {
      createInitialPendingExchange: (plan) => plan,
      settleCompletedExchange: (exchange) => exchange,
      failPendingExchange: (exchange) => exchange,
    },
    "@/features/chat/model/message-submit-media": {},
    "@/features/chat/model/message-submit-recovery": { SubmissionRecoveryError: class extends Error {} },
    "@/features/chat/utils/chat-runtime": { resolveErrorDetails: noOp, resolveGenerationErrorId: noOp, resolveErrorReason: noOp, resolveErrorSummary: noOp },
  }, { window: { location: { pathname: "/chat" } }, document: { visibilityState: "visible" } });
  const { useChatCameraQuestion } = load("@/features/chat/hooks/use-chat-camera-question");
  const { useChatMessageSubmit } = load("@/features/chat/hooks/use-chat-message-submit");
  const { useChatModelSwitchConfirmation } = load("@/features/chat/hooks/use-chat-model-switch-confirmation");
  const { canContinueChatReply } = load("@/features/chat/model/message-submit");
  const hasManualModelSelection = () => submission.manualSelection === true;
  const render = () => renderHooks(() => {
    const camera = useChatCameraQuestion(cameraMode ? conversation.publicID : undefined);
    const model = camera.state.active?.model ?? submission.model ?? conversation.model;
    const confirmation = useChatModelSwitchConfirmation(conversation.publicID, model, hasManualModelSelection);
    const submit = useChatMessageSubmit({
      conversationID: conversation.publicID, conversationScopeKey: `conversation:${conversation.publicID}`, activeConversation: conversation,
      cameraBinding: camera.state.active, onCameraQuoteRejected: camera.invalidate,
      selectedPlatformModelName: model, modelOptions: empty, confirmModelSwitch: confirmation.confirmModelSwitch,
      selectedToolIDs: submission.toolIDs ?? empty, selectedSkills: empty, selectedKnowledgeBaseIDs: empty, uiComponentIDs: empty, attachments: submission.attachments ?? empty,
      options: submission.options ?? { temperature: 0.7 }, draft, showConversationLayout: true, getComposerRevision: () => 1, restoreDraftOnFailure: false,
      setDraft: (value) => { draft = value; }, restoreSubmittedDraft: (_revision, value) => { draft = value; return true; },
      getPendingExchanges: () => exchanges, pendingExchanges: exchanges, setPendingExchanges: (update) => { exchanges = update(exchanges); },
      currentLeafMessage: messages.at(-1) ?? { publicID: "saved-parent" }, visibleMessages: messages, combinedMessages: messages, visibleMessageCount: 2,
      transferAttachments: noOp, releaseAttachments: noOp, setAttachments: noOp, startStream: noOp, setBranchSelections: noOp,
      reload: noOp, touchByPublicID: noOp, setShowConversationLayout: noOp, replaceMessage: noOp,
      resetStreamBuffer: noOp, flushStreamTextNow: noOp, flushUpstreamThinkNow: noOp,
    });
    return { camera, confirmation, submit };
  });
  return { requests, reads, render, canContinueChatReply, scenarioDraft: () => draft, updateQuote: (next) => { quote = next; }, async ready() {
    render(); await Promise.resolve(); await Promise.resolve();
    return render();
  } };
}

test("a stored camera conversation sends the current mode and quote through the ordinary streaming request", async () => {
  const saved = scenario("standard");
  const { camera, submit } = await saved.ready();
  assert.equal(camera.state.active.pricing, pricing);
  await submit.onSendMessage();
  assert.deepEqual(saved.reads, ["saved-camera"]);
  assert.equal(saved.requests[0].id, "saved-camera");
  assert.equal(saved.requests[0].body.parentMessagePublicID, "saved-parent");
  assert.equal(saved.requests[0].body.cameraMode, "standard");
  assert.equal(saved.requests[0].body.cameraQuote, "quote-v1");
  assert.equal(saved.requests[0].body.model, "source-model");
  assert.equal(saved.requests[0].body.options, undefined);
  await saved.render().submit.onRetryUserMessage({ role: "user", publicID: "user-1", content: "Retry this" });
  assert.equal(saved.requests[1].body.branchReason, "retry");
  assert.equal(saved.requests[1].body.cameraMode, "standard");
  assert.equal(saved.requests[1].body.cameraQuote, "quote-v1");
});

test("a changed quote preserves the composer and requires selection before another request", async () => {
  const saved = scenario("standard");
  const { submit } = await saved.ready();
  saved.updateQuote("quote-v2");
  await submit.onSendMessage();
  const ready = await saved.ready();
  assert.equal(ready.camera.state.active, undefined);
  assert.equal(saved.scenarioDraft(), "Could you explain the next step?");
  await ready.submit.onSendMessage();
  assert.equal(saved.requests.length, 1);
  ready.camera.select("advanced");
  await saved.render().submit.onSendMessage();
  assert.equal(saved.requests[1].body.cameraMode, "advanced");
  assert.equal(saved.requests[1].body.cameraQuote, "quote-v2");
  assert.equal(saved.requests[1].body.model, "reasoning-model");
});

test("a stored camera session that requires selection sends nothing, while ordinary chat retains its options", async () => {
  const saved = scenario("standard", true);
  await (await saved.ready()).submit.onSendMessage();
  assert.deepEqual(saved.requests, []);
  assert.equal(saved.scenarioDraft(), "Could you explain the next step?");
  const ordinary = scenario(undefined);
  await (await ordinary.ready()).submit.onSendMessage();
  assert.deepEqual(ordinary.reads, []);
  const { body } = ordinary.requests[0];
  assert.equal(body.cameraMode, undefined);
  assert.equal(body.cameraQuote, undefined);
  assert.deepEqual(body.options, { temperature: 0.7 });
});

test("retry sends the original question and attachments, while continue makes a new turn from the stopped reply", async () => {
  const question = {
    role: "user", publicID: "question", parentPublicID: null,
    content: "Read the attached notes", attachments: [{ fileID: "notes" }],
  };
  const reply = {
    role: "assistant", publicID: "previous-reply", parentPublicID: question.publicID,
    content: "First finding", status: "canceled", contentType: "markdown",
    processTrace: { enabled: true, tools: { title: "Earlier tool run" } },
  };
  const saved = scenario(undefined, false, {
    messages: [question, reply], model: "current-chat-model", toolIDs: [42], options: { __controls: { reasoning_effort: "high" } },
  });
  const { submit } = await saved.ready();
  await submit.onRetryAssistantMessage(reply);
  await saved.render().submit.onContinueAssistantMessage(reply);
  await saved.render().submit.onContinueAssistantMessage({ ...reply, status: "interrupted" });
  assert.equal(saved.requests.length, 3);
  const [retry, ...continuations] = saved.requests.map(({ body }) => body);
  assert.equal(retry.branchReason, "retry");
  assert.equal(retry.parentMessagePublicID, question.publicID);
  assert.equal(retry.sourceMessagePublicID, reply.publicID);
  assert.equal(retry.content, question.content);
  assert.deepEqual(retry.fileIDs, ["notes"]);
  assert.equal(retry.model, "current-chat-model");
  assert.deepEqual(retry.selectedToolIDs, [42]);
  assert.deepEqual(retry.controls, { reasoning_effort: "high" });
  for (const continuation of continuations) {
    assert.equal(continuation.branchReason, "continue");
    assert.equal(continuation.parentMessagePublicID, reply.publicID);
    assert.equal(continuation.sourceMessagePublicID, undefined);
    assert.equal(continuation.content, "continueGenerationPrompt");
    assert.equal(continuation.contentType, "continuation");
    assert.equal(continuation.fileIDs, undefined);
  }
});

test("continue cannot dispatch a media generation with the selected composer model", async () => {
  const saved = scenario(undefined, false, { task: "image_generation" });
  const { submit } = await saved.ready();
  await submit.onContinueAssistantMessage({
    role: "assistant", publicID: "chat-reply", status: "interrupted", contentType: "markdown", content: "Partial answer",
  });
  assert.deepEqual(saved.requests, []);
});

test("a model switch confirms only a submission that includes another model's history, with a single dispatch after approval", async () => {
  const question = { role: "user", publicID: "question", parentPublicID: null, content: "Original task" };
  const reply = { role: "assistant", publicID: "reply", parentPublicID: "question", content: "First result", status: "success", platformModelName: "astra" };
  const file = { fileID: "notes", fileName: "Notes.md" };
  const settings = { messages: [question, reply], model: "terra", manualSelection: true, attachments: [file] };
  const saved = scenario(undefined, false, settings);
  let state = await saved.ready();
  await state.submit.onRetryAssistantMessage(reply);
  assert.equal(saved.requests.length, 1, "retrying the first question excludes the original reply");
  state = saved.render();
  const initial = state.submit.onSendMessage();
  state = saved.render();
  assert.equal(state.confirmation.request.historyModel, "astra");
  assert.equal(state.confirmation.request.draft.attachments[0], file);
  state.confirmation.finishModelSwitch(false);
  await initial;
  assert.equal(saved.requests.length, 1);
  assert.equal(saved.scenarioDraft(), "Could you explain the next step?");
  state = saved.render();
  const first = state.submit.onSendMessage();
  await state.submit.onSendMessage();
  state = saved.render();
  state.confirmation.finishModelSwitch(true);
  state.confirmation.finishModelSwitch(true);
  await first;
  assert.equal(saved.requests.length, 2);
  assert.equal(saved.requests[1].body.model, "terra");
  assert.deepEqual(saved.requests[1].body.fileIDs, ["notes"]);
  await saved.render().submit.onSendMessage("Follow-up");
  assert.equal(saved.requests.length, 3, "the same switch is already confirmed");
  assert.equal(saved.render().confirmation.request, null);
});

test("continuation keeps the stopped reply and offers the original task as a new draft; restarting branches before all continuations", async () => {
  const firstQuestion = { role: "user", publicID: "root", parentPublicID: null, content: "Earlier question" };
  const firstAnswer = { role: "assistant", publicID: "root-reply", parentPublicID: "root", content: "Earlier answer", platformModelName: "terra" };
  const question = { role: "user", publicID: "question", parentPublicID: "root-reply", content: "Original task", attachments: [{ fileID: "original" }] };
  const stopped = { role: "assistant", publicID: "stopped", parentPublicID: "question", content: "First result", status: "canceled", platformModelName: "astra" };
  const synthetic = { role: "user", publicID: "continue", parentPublicID: "stopped", content: "Continue", branchReason: "continue" };
  const resumed = { role: "assistant", publicID: "resumed", parentPublicID: "continue", content: "Second result", status: "interrupted", platformModelName: "astra" };
  const saved = scenario(undefined, false, { messages: [firstQuestion, firstAnswer, question, stopped, synthetic, resumed], model: "terra", manualSelection: true });
  const state = await saved.ready();
  const pending = state.submit.onContinueAssistantMessage(resumed);
  const confirmation = saved.render().confirmation;
  assert.equal(confirmation.request.continuing, true);
  assert.equal(confirmation.request.draft.text, question.content);
  assert.equal(confirmation.request.draft.attachments[0].fileID, "original");
  confirmation.finishModelSwitch(false);
  await pending;
  assert.equal(saved.requests.length, 0);
  await saved.render().submit.onRetryAssistantMessage(resumed);
  const { body } = saved.requests[0];
  assert.equal(body.parentMessagePublicID, firstAnswer.publicID);
  assert.equal(body.sourceMessagePublicID, question.publicID);
  assert.equal(body.content, question.content);
  assert.deepEqual(body.fileIDs, ["original"]);
  assert.equal(saved.canContinueChatReply({ ...stopped, content: "", inlineAlert: { message: "Failed" } }), false);
  assert.equal(saved.canContinueChatReply({ ...stopped, content: "", hasResumableWork: true }), true);
  assert.equal(saved.canContinueChatReply({ ...stopped, content: "", processTrace: { events: [{ eventType: "tool" }] } }), true);
});

test("switching back to the history model dismisses a pending confirmation and submits without a warning", async () => {
  const question = { role: "user", publicID: "question", parentPublicID: null, content: "Original task" };
  const reply = { role: "assistant", publicID: "answer", parentPublicID: "question", content: "Existing result", platformModelName: "astra" };
  const config = { messages: [question, reply], model: "terra", manualSelection: true };
  const saved = scenario(undefined, false, config);
  const state = await saved.ready();
  const paused = state.submit.onSendMessage();
  assert.equal(saved.render().confirmation.request?.model, "terra");
  config.model = "astra";
  saved.render();
  await paused;
  const current = saved.render();
  assert.equal(current.confirmation.request, null);
  assert.equal(saved.requests.length, 0);
  await current.submit.onSendMessage();
  assert.equal(saved.requests.length, 1);
  assert.equal(saved.requests[0].body.model, "astra");
});

const olderAnswer = { id: 17, role: "assistant", publicID: "older-answer", parentPublicID: "older-question", content: "Earlier result", platformModelName: "astra" };
const originalTask = { id: 1500, role: "user", publicID: "question", parentPublicID: olderAnswer.publicID, parentServerMessageID: olderAnswer.id, content: "Original task", attachments: [{ fileID: "notes" }] };
const stoppedAnswer = { id: 2500, role: "assistant", publicID: "stopped", parentPublicID: originalTask.publicID, parentServerMessageID: originalTask.id, content: "First result", status: "canceled", platformModelName: "astra" };
const continuedTask = { role: "user", publicID: "continued", parentPublicID: stoppedAnswer.publicID, parentServerMessageID: stoppedAnswer.id, content: "Continue", branchReason: "continue" };
const continuationAnswer = { role: "assistant", publicID: "reply", parentPublicID: continuedTask.publicID, content: "Second result", status: "interrupted", platformModelName: "astra" };
const unrelatedAnswer = { id: 2499, role: "assistant", publicID: "alternate", content: "Unrelated result", platformModelName: "terra" };

test("an interrupted continuation or user retry restarts the original task and checks its actual branch history", async () => {
  for (const retryUser of [false, true]) {
    const historyReads = [];
    const saved = scenario(undefined, false, {
      messages: [continuedTask, continuationAnswer], olderMessages: [olderAnswer, originalTask, unrelatedAnswer, stoppedAnswer],
      historyReads, model: "terra", manualSelection: true,
    });
    const { submit } = await saved.ready();
    const pending = retryUser ? submit.onRetryUserMessage(continuedTask) : submit.onRetryAssistantMessage(continuationAnswer);
    const confirmation = await waitForConfirmation(saved);
    assert.deepEqual(historyReads, [[2501, 1], [1501, 1], [18, 1]]);
    assert.equal(confirmation.request.historyModel, "astra");
    confirmation.finishModelSwitch(true);
    await pending;
    assert.equal(saved.requests.length, 1);
    assert.equal(saved.requests[0].body.sourceMessagePublicID, originalTask.publicID);
    assert.equal(saved.requests[0].body.content, originalTask.content);
    assert.deepEqual(saved.requests[0].body.fileIDs, ["notes"]);
  }
});

async function waitForConfirmation(saved) {
  const confirmation = await new Promise((resolve) => setImmediate(() => resolve(saved.render().confirmation)));
  assert.ok(confirmation.request);
  return confirmation;
}

test("checking the history still loads an older assistant when the original task is already visible", async () => {
  const historyReads = [];
  const saved = scenario(undefined, false, {
    messages: [originalTask, stoppedAnswer], olderMessages: [olderAnswer], historyReads, model: "terra", manualSelection: true,
  });
  const { submit } = await saved.ready();
  const pending = submit.onRetryAssistantMessage(stoppedAnswer);
  const confirmation = await waitForConfirmation(saved);
  assert.deepEqual(historyReads, [[18, 1]]);
  assert.equal(confirmation.request.draft.text, originalTask.content);
  confirmation.finishModelSwitch(false);
  await pending;
  assert.deepEqual(saved.requests, []);
});

test("changing the selected model while an ancestor loads drops the previous submission", async () => {
  const load = Promise.withResolvers();
  const config = {
    messages: [originalTask, stoppedAnswer], olderMessages: [olderAnswer], model: "terra", manualSelection: true,
    onHistoryRead: () => load.promise,
  };
  const saved = scenario(undefined, false, config);
  const { submit } = await saved.ready();
  const pending = submit.onRetryAssistantMessage(stoppedAnswer);
  config.model = "astra";
  saved.render();
  load.resolve();
  await pending;
  assert.equal(saved.render().confirmation.request, null);
  assert.deepEqual(saved.requests, []);
});

test("regenerating a successful continuation reuses its user node and offers the original task when available", async () => {
  for (const originalAvailable of [true, false]) {
    const reply = { ...continuationAnswer, status: "success" };
    const saved = scenario(undefined, false, {
      messages: [continuedTask, reply], olderMessages: originalAvailable ? [originalTask, stoppedAnswer] : [unrelatedAnswer, stoppedAnswer],
      model: "terra", manualSelection: true,
    });
    const { submit } = await saved.ready();
    const pending = submit.onRetryAssistantMessage(reply);
    const confirmation = await waitForConfirmation(saved);
    assert.equal(confirmation.request.historyModel, "astra");
    assert.equal(confirmation.request.continuing, true);
    assert.equal(confirmation.request.draft?.text, originalAvailable ? originalTask.content : undefined);
    assert.equal(confirmation.request.draft?.attachments[0].fileID, originalAvailable ? "notes" : undefined);
    confirmation.finishModelSwitch(true);
    await pending;
    const { body } = saved.requests[0];
    assert.equal(body.parentMessagePublicID, continuedTask.publicID);
    assert.equal(body.sourceMessagePublicID, reply.publicID);
    assert.equal(body.content, continuedTask.content);
    assert.equal(body.fileIDs, undefined);
  }
});
