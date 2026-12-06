import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Script } from "node:vm";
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

function scenario(cameraMode, serverRequiresSelection = false) {
  const { hooks, render: renderHooks } = hookDispatcher();
  const conversation = { publicID: cameraMode ? "saved-camera" : "ordinary", model: "source-model", title: "Saved chat", cameraMode };
  const requests = [];
  const reads = [];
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
    "@/shared/auth/resolve-access-token": { resolveAccessToken: async () => "test-token" },
    "@/shared/api/http-client": { ApiError },
    "@/shared/api/conversation": {
      getConversation: async () => conversation,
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
    "@/features/chat/hooks/use-chat-message-actions": { useChatMessageActions: ({ submitMessage }) => ({
      onRetryUserMessage: () => submitMessage({ content: "Retry this", currentAttachments: empty, resetComposer: false, branchReason: "retry" }),
    }) },
    "@/features/chat/lib/reply-speech-stream": { registerReplySpeechStream: noOp },
    "@/features/chat/lib/response-completion": { publishResponseCompletion: noOp },
    "@/features/chat/model/conversation-metadata-refresh": {
      conversationTitleFromFirstUserMessage: () => "",
      shouldPollGeneratedConversationMetadata: () => false,
    },
    "@/features/chat/model/chat-model-controls": {
      mergeChatOptionsOverride: (base, extra) => ({ ...base, ...extra }),
      splitControlSelections: (options) => ({ options }),
    },
    "@/features/chat/model/conversation-options": { sanitizeConversationOptions: (value) => value },
    "@/features/chat/model/chat-task": { resolveChatSubmitDecision: () => ({ task: "chat" }) },
    "@/features/chat/model/chat-thread": { toBranchKey: () => "root" },
    "@/features/chat/model/media-image-preview": {},
    "@/features/chat/model/message-submit": { resolvePersistedPublicID: (value) => value, resolveDefaultSubmissionParentMessage: noOp },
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
  const render = () => renderHooks(() => {
    const camera = useChatCameraQuestion(cameraMode ? conversation.publicID : undefined);
    const submit = useChatMessageSubmit({
      conversationID: conversation.publicID, conversationScopeKey: `conversation:${conversation.publicID}`, activeConversation: conversation,
      cameraBinding: camera.state.active, onCameraQuoteRejected: camera.invalidate,
      selectedPlatformModelName: camera.state.active?.model ?? conversation.model, modelOptions: empty,
      selectedToolIDs: empty, selectedSkills: empty, selectedKnowledgeBaseIDs: empty, uiComponentIDs: empty, attachments: empty,
      options: { temperature: 0.7 }, draft, showConversationLayout: true, getComposerRevision: () => 1, restoreDraftOnFailure: false,
      setDraft: (value) => { draft = value; }, restoreSubmittedDraft: (_revision, value) => { draft = value; return true; },
      getPendingExchanges: () => exchanges, pendingExchanges: exchanges, setPendingExchanges: (update) => { exchanges = update(exchanges); },
      currentLeafMessage: { publicID: "saved-parent" }, visibleMessages: empty, combinedMessages: empty, visibleMessageCount: 2,
      transferAttachments: noOp, releaseAttachments: noOp, setAttachments: noOp, startStream: noOp, setBranchSelections: noOp,
      reload: noOp, touchByPublicID: noOp, setShowConversationLayout: noOp, replaceMessage: noOp,
      resetStreamBuffer: noOp, flushStreamTextNow: noOp, flushUpstreamThinkNow: noOp,
    });
    return { camera, submit };
  });
  return { requests, reads, render, scenarioDraft: () => draft, updateQuote: (next) => { quote = next; }, async ready() {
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
  await saved.render().submit.onRetryUserMessage();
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
