import type { ConversationProjectResponse, ConversationResponse, PublicModelResponse, SendMessageResponse } from "@deeix/api-contract";
import { createToolDetailCache } from "@deeix/core/chat/tool-detail-cache";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatApiError, createChatApi, currentEditValue } from "./chat-api";
import { reconcileConversationTitle } from "./conversation-title";
import { type ActiveGeneration, followGeneration } from "./generation";
import { registerReplySpeechStream } from "../../../../web/features/chat/lib/reply-speech-stream";
import { mediaRequest, submissionTask } from "./media";
import { type GenerationTarget, savedPayload, temporaryPayload } from "./request";
import {
  type BranchSelections,
  attachmentFromLocal,
  chatMessage,
  makePendingMessage,
  mergeMessages,
  pathToMessage,
  selectBranch,
  visibleBranch,
} from "./thread";
import type { ChatClient, ChatLocalAttachment, ChatMessage, ChatSendInput } from "./types";
import type { UpstreamDebug } from "./upstream-debug";
import { useConversationHistory } from "./use-conversation-history";

const messagePageSize = 60;

type ThreadView = {
  conversation: ConversationResponse | null;
  project?: ConversationProjectResponse;
  rows: ChatMessage[];
  selections: BranchSelections;
  focus?: string;
  temporary: boolean;
  total: number;
  loading: boolean;
  loadingEarlier: boolean;
  optimisticUser: ChatMessage | null;
  visibleThrough?: string;
};

type ThreadScope = {
  controller: AbortController;
  temporaryID: string;
  localFiles: Map<string, ChatLocalAttachment[]>;
  view: ThreadView;
  editing: boolean;
  modelChosen?: boolean;
  opening?: { id: string; updated?: ConversationResponse };
  pendingRevision?: { key: string; id: string };
};

function createScope(temporary = false, project?: ConversationProjectResponse): ThreadScope {
  return {
    controller: new AbortController(),
    temporaryID: temporary ? randomUUID() : "",
    localFiles: new Map(),
    editing: false,
    view: {
      conversation: null, project, rows: [], selections: new Map(), temporary,
      total: 0, loading: false, loadingEarlier: false, optimisticUser: null,
    },
  };
}

function createRun(snapshot: ChatMessage, saved: boolean): ActiveGeneration {
  return {
    runID: snapshot.runID,
    controller: new AbortController(),
    launched: false,
    startedAt: performance.now(),
    stopRequested: false,
    cursor: 0,
    saved,
    snapshot: { ...snapshot, streaming: true },
    thoughtRound: "",
  };
}

function messageFileIDs(message: ChatMessage): string[] {
  return message.attachmentsList.flatMap((attachment) => attachment.fileID ? [attachment.fileID] : []);
}

type EditAttachments = Pick<ChatSendInput, "fileIDs" | "temporaryAttachments" | "attachments">;
type RetryOptions = Omit<ChatSendInput, "content">;

export function useChatRuntime(client: ChatClient, preferredModel = "", visible = true) {
  const api = useMemo(() => createChatApi(client), [client.origin, client.request]);
  const scopeRef = useRef<ThreadScope>(null);
  if (!scopeRef.current) scopeRef.current = createScope();
  const [view, setView] = useState(scopeRef.current.view);
  const [error, setError] = useState<string | null>(null);
  const [errorContext, setErrorContext] = useState<{ requestID?: string; debug?: UpstreamDebug }>();
  const [models, setModels] = useState<PublicModelResponse[]>([]);
  const catalog = useRef<PublicModelResponse[]>([]);
  const catalogRead = useRef({ time: 0, revision: -1 });
  const [selectedModel, updateSelectedModel] = useState("");
  const modelRef = useRef("");
  const modelChoiceRevision = useRef(0);
  const defaultModelRef = useRef("");
  const suggestedModel = useRef("");
  const preferred = useRef(preferredModel);
  preferred.current = preferredModel;
  const [streamingMessage, setStreamingMessage] = useState<ChatMessage | null>(null);
  const active = useRef<ActiveGeneration | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);

  const reportError = useCallback((cause: unknown, context?: { requestID?: string; debug?: UpstreamDebug }) => {
    if (!mounted.current) return;
    setError(cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "请求失败，请重试。");
    setErrorContext(context ?? (cause instanceof ChatApiError ? { requestID: cause.requestID, debug: cause.debug } : undefined));
  }, []);
  const savedTitles = useRef(new Map<string, { title: string }>());
  const { upsertConversation, removeConversation, ...history } = useConversationHistory(api, reportError, savedTitles.current);

  const readConversation = useCallback(async (id: string, signal?: AbortSignal) => {
    const titleAtRequest = savedTitles.current.get(id);
    const conversation = await api.getConversation(id, signal);
    return reconcileConversationTitle(conversation, titleAtRequest, savedTitles.current.get(id));
  }, [api]);

  const applyModel = useCallback((value: string) => {
    modelRef.current = value;
    updateSelectedModel(value);
  }, []);
  const setSelectedModel = useCallback((value: string) => {
    if (scopeRef.current) scopeRef.current.modelChosen = true;
    modelChoiceRevision.current += 1;
    applyModel(value);
  }, [applyModel]);

  useEffect(() => {
    mounted.current = true;
    if (scopeRef.current?.controller.signal.aborted) {
      scopeRef.current = createScope();
      setView(scopeRef.current.view);
    }
    return () => {
      mounted.current = false;
      scopeRef.current?.controller.abort();
      active.current?.controller.abort();
    };
  }, [api]);

  useEffect(() => {
    if (!visible) return;
    const revision = client.modelCatalogRevision ?? 0;
    if (revision === catalogRead.current.revision && Date.now() - catalogRead.current.time < 60_000) return;
    const controller = new AbortController();
    const choiceAtRequest = modelChoiceRevision.current;
    void Promise.all([
      api.listModels(controller.signal),
      api.defaultModel(controller.signal).catch(() => undefined),
    ]).then(([entries, candidate]) => {
      if (controller.signal.aborted) return;
      const options = entries ?? [];
      const previousDefault = defaultModelRef.current;
      const recommended = candidate?.platformModelName ?? "";
      suggestedModel.current = options.some((model) => model.platformModelName === recommended)
        ? recommended : options[0]?.platformModelName ?? "";
      defaultModelRef.current = options.some((model) => model.platformModelName === preferred.current)
        ? preferred.current : suggestedModel.current;
      catalog.current = options;
      catalogRead.current = { time: Date.now(), revision };
      const scope = scopeRef.current;
      const empty = !scope?.view.conversation && !scope?.view.rows.length && !active.current;
      const selectionAvailable = options.some((model) => model.platformModelName === modelRef.current);
      if (choiceAtRequest === modelChoiceRevision.current && (!selectionAvailable || (empty && !scope?.modelChosen && modelRef.current === previousDefault))) {
        applyModel(defaultModelRef.current);
      }
      setModels(options);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) reportError(cause);
    });
    return () => controller.abort();
  }, [api, applyModel, client, reportError, visible]);

  useEffect(() => {
    const previousDefault = defaultModelRef.current;
    defaultModelRef.current = catalog.current.some((model) => model.platformModelName === preferredModel)
      ? preferredModel : suggestedModel.current;
    const scope = scopeRef.current;
    if (!scope?.modelChosen && !scope?.view.conversation && !scope?.view.project && !scope?.view.rows.length && !active.current && modelRef.current === previousDefault) {
      applyModel(defaultModelRef.current);
    }
  }, [applyModel, preferredModel]);

  const currentScope = useCallback((scope: ThreadScope) =>
    scopeRef.current === scope && !scope.controller.signal.aborted, []);
  const patch = useCallback((scope: ThreadScope, state: Partial<ThreadView>) => {
    if (!currentScope(scope)) return;
    scope.view = { ...scope.view, ...state };
    setView(scope.view);
  }, [currentScope]);

  const clearError = useCallback(() => { setError(null); setErrorContext(undefined); }, []);

  const changeScope = useCallback((temporary: boolean, project?: ConversationProjectResponse) => {
    const scope = createScope(temporary, project);
    scopeRef.current?.controller.abort();
    active.current?.controller.abort();
    active.current = null;
    scopeRef.current = scope;
    setStreamingMessage(null);
    setBusy(false);
    clearError();
    setView(scope.view);
    return scope;
  }, [clearError]);

  const newConversation = useCallback((temporary = false, project?: ConversationProjectResponse) => {
    const projectDefault = temporary ? undefined : project?.defaultModel;
    const allowed = projectDefault && (!catalog.current.length || catalog.current.some((item) => item.platformModelName === projectDefault));
    changeScope(temporary, temporary ? undefined : project);
    applyModel(allowed ? projectDefault : defaultModelRef.current);
  }, [applyModel, changeScope]);

  const updateConversation = useCallback((conversation: ConversationResponse, moveToTop = false) => {
    if (!mounted.current) return;
    if (conversation.status === "active") upsertConversation(conversation, moveToTop);
    const scope = scopeRef.current;
    if (scope?.opening?.id === conversation.publicID) scope.opening.updated = conversation;
    if (scope && scope.view.conversation?.publicID === conversation.publicID) {
      const project = scope.view.project;
      patch(scope, { conversation, project: project?.publicID === conversation.projectID ? project : undefined });
    }
  }, [patch, upsertConversation]);

  const refreshMetadata = useCallback(async (scope: ThreadScope, id: string, pending: boolean) => {
    const title = scope.view.conversation?.title;
    const waits = pending ? [0, 800, 2000, 3500] : [0];
    for (const wait of waits) {
      if (wait) await new Promise<void>((resolve) => setTimeout(resolve, wait));
      if (!currentScope(scope)) return;
      const conversation = await readConversation(id, scope.controller.signal).catch(() => undefined);
      if (!currentScope(scope)) return;
      if (conversation) {
        updateConversation(conversation);
        if (!pending || conversation.title !== title) break;
      }
    }
  }, [currentScope, readConversation, updateConversation]);

  const commitExchange = useCallback((
    scope: ThreadScope,
    result: SendMessageResponse,
    options?: { target: GenerationTarget; user: ChatMessage; files?: ChatLocalAttachment[]; firstLatencyMS?: number; totalLatencyMS?: number },
    failure?: { requestID?: string; debug?: UpstreamDebug },
  ) => {
    let user = chatMessage(result.userMessage);
    let assistant = chatMessage(result.assistantMessage);
    if (failure && assistant.status !== "blocked") {
      assistant = { ...assistant, upstreamDebug: failure.debug, errorRequestID: assistant.errorRequestID || failure.requestID || "" };
    }
    const presentation = catalog.current.find((model) => model.platformModelName === assistant.platformModelName);
    if (presentation) {
      assistant = {
        ...assistant,
        modelIcon: assistant.modelIcon || presentation.icon || presentation.vendorIcon,
        modelVendor: assistant.modelVendor || presentation.vendor,
      };
    }
    if (scope.view.temporary && options) {
      user = { ...user, parentPublicID: options.target.parent, attachmentsList: options.user.attachmentsList };
      if (options.target.reuseUser) {
        user = options.user;
      } else if (options.files?.length) {
        scope.localFiles.set(user.publicID, options.files);
      }
      assistant = {
        ...assistant,
        parentPublicID: user.publicID,
        branchReason: options.target.branchReason || "default",
        firstLatencyMS: options.firstLatencyMS,
        latencyMS: options.totalLatencyMS ?? 0,
      };
    } else if (options?.firstLatencyMS !== undefined) {
      assistant = { ...assistant, firstLatencyMS: options.firstLatencyMS };
    }
    const previous = scope.view.rows;
    const rows = mergeMessages(previous, [user, assistant].filter((item) => item.publicID));
    const focus = assistant.publicID || user.publicID;
    patch(scope, {
      rows,
      focus,
      selections: selectBranch(rows, scope.view.selections, focus),
      optimisticUser: null,
      total: scope.view.total + rows.length - previous.length,
      visibleThrough: undefined,
    });
  }, [patch]);

  const recoverSavedMessages = useCallback(async (scope: ThreadScope, run: ActiveGeneration) => {
    const id = scope.view.conversation?.publicID;
    if (!id || !currentScope(scope)) return undefined;
    const page = await api.listMessages(id, messagePageSize, undefined, scope.controller.signal).catch(() => undefined);
    if (!page || !currentScope(scope)) return undefined;
    const prior = scope.view.rows;
    const latest = (page.results ?? []).map(chatMessage);
    const oldestID = latest[0]?.id;
    const rows = oldestID ? mergeMessages(prior.filter((item) => item.id < oldestID), latest) : latest;
    const assistant = latest.find((item) => item.role === "assistant" && item.runID === run.runID);
    const focus = assistant?.publicID ?? scope.view.focus;
    patch(scope, {
      rows, focus, total: page.total,
      selections: focus ? selectBranch(rows, scope.view.selections, focus) : scope.view.selections,
      optimisticUser: null,
      visibleThrough: undefined,
    });
    return assistant;
  }, [api, currentScope, patch]);

  const consume = useCallback(async (
    scope: ThreadScope,
    run: ActiveGeneration,
    start: () => Promise<Response>,
    options?: { target: GenerationTarget; user: ChatMessage; files?: ChatLocalAttachment[] },
  ) => {
    const attached = () => currentScope(scope) && active.current === run;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (attached()) setStreamingMessage(run.snapshot);
      }, 32);
    };
    try {
      const terminal = await followGeneration(api, run, start, publish);
      if (!attached()) return false;
      const reply = terminal.result?.assistantMessage;
      run.speech?.settle(reply?.status === "success" && !terminal.error ? reply.content : undefined, run.stopRequested);
      if (terminal.result) {
        commitExchange(scope, terminal.result, options && {
          ...options,
          firstLatencyMS: run.saved ? run.snapshot.firstLatencyMS : terminal.result.assistantMessage.latencyMS,
          totalLatencyMS: Math.max(0, Math.round(performance.now() - run.startedAt)),
        }, terminal.error ? { requestID: terminal.requestID, debug: terminal.debug } : undefined);
        const id = scope.view.conversation?.publicID;
        if (id) void refreshMetadata(scope, id, terminal.result.metadataRefreshHint === "pending");
      }
      // A failed reply already shows its error and request ID in the message itself.
      if (terminal.error && !run.stopRequested && !terminal.result?.assistantMessage.errorMessage) {
        reportError(terminal.error, { requestID: terminal.requestID, debug: terminal.debug });
      }
      if (terminal.result) return true;
      if (run.saved) return Boolean(await recoverSavedMessages(scope, run));
      return false;
    } catch (cause) {
      if (!attached()) return false;
      if (run.saved) {
        const assistant = run.launched ? await recoverSavedMessages(scope, run) : undefined;
        if (attached() && assistant?.status === "success") run.speech?.settle(assistant.content);
        if (attached() && !run.stopRequested && assistant?.status !== "success") reportError(cause);
        return Boolean(assistant);
      }
      if (options && run.stopRequested && run.launched) {
        // Temporary chats have no server transcript to reconcile after abort.
        commitExchange(scope, {
          userMessage: { ...options.user, status: "success" },
          assistantMessage: { ...run.snapshot, status: "interrupted" },
        }, {
          ...options,
          firstLatencyMS: run.snapshot.firstLatencyMS,
          totalLatencyMS: Math.max(0, Math.round(performance.now() - run.startedAt)),
        });
        return true;
      }
      if (!run.stopRequested) reportError(cause);
      return false;
    } finally {
      run.speech?.settle(undefined, attached() && run.stopRequested);
      if (timer !== undefined) clearTimeout(timer);
      if (attached()) {
        active.current = null;
        setStreamingMessage(null);
        setBusy(false);
        patch(scope, { optimisticUser: null, visibleThrough: undefined });
      }
    }
  }, [api, commitExchange, currentScope, patch, recoverSavedMessages, refreshMetadata, reportError]);

  const attachPendingLeaf = useCallback((scope: ThreadScope, leaf: ChatMessage | undefined) => {
    if (!leaf || leaf.role !== "assistant" || leaf.status !== "pending" || !leaf.runID || active.current) return;
    const run = createRun(leaf, true);
    run.launched = true;
    active.current = run;
    setBusy(true);
    setStreamingMessage(run.snapshot);
    const start = () => api.observeRun(run.runID, 0, run.controller.signal);
    void consume(scope, run, start);
  }, [api, consume]);

  const openConversation = useCallback(async (publicID: string, project?: ConversationProjectResponse) => {
    const scope = changeScope(false, project);
    scope.opening = { id: publicID };
    patch(scope, { loading: true });
    try {
      const signal = scope.controller.signal;
      const [loadedConversation, page] = await Promise.all([
        readConversation(publicID, signal),
        api.listMessages(publicID, messagePageSize, undefined, signal),
      ]);
      if (!currentScope(scope)) return false;
      const conversation = scope.opening?.updated ?? loadedConversation;
      if (!scope.modelChosen && conversation.model && (!catalog.current.length || catalog.current.some((model) => model.platformModelName === conversation.model))) {
        applyModel(conversation.model);
      }
      if (conversation.status === "active") upsertConversation(conversation);
      const rows = (page.results ?? []).map(chatMessage);
      patch(scope, { conversation, project: conversation.projectID === project?.publicID ? project : undefined, rows, total: page.total });
      attachPendingLeaf(scope, visibleBranch(rows, scope.view.selections).at(-1));
      return true;
    } catch (cause) {
      if (currentScope(scope)) reportError(cause);
      return false;
    } finally {
      scope.opening = undefined;
      patch(scope, { loading: false });
    }
  }, [api, applyModel, attachPendingLeaf, changeScope, currentScope, patch, readConversation, reportError, upsertConversation]);

  const loadEarlier = useCallback(async () => {
    const scope = scopeRef.current;
    if (!scope) return;
    const { conversation, rows, total, loadingEarlier } = scope.view;
    const oldestID = rows[0]?.id;
    if (!conversation || loadingEarlier || !oldestID || rows.length >= total) return;
    patch(scope, { loadingEarlier: true });
    try {
      const page = await api.listMessages(conversation.publicID, messagePageSize, oldestID, scope.controller.signal);
      if (!currentScope(scope)) return;
      const items = (page.results ?? []).map(chatMessage);
      const loaded = mergeMessages(scope.view.rows, items, true);
      patch(scope, { rows: loaded, total: items.length ? page.total : loaded.length });
    } catch (cause) {
      if (currentScope(scope)) reportError(cause);
    } finally {
      patch(scope, { loadingEarlier: false });
    }
  }, [api, currentScope, patch, reportError]);

  const startGeneration = useCallback(async (input: ChatSendInput, target: GenerationTarget) => {
    const scope = scopeRef.current;
    if (!scope || scope.view.loading || scope.editing || active.current) return false;
    const model = input.model?.trim() || modelRef.current || defaultModelRef.current;
    const content = input.content.trim();
    const files = input.temporaryAttachments ?? [];
    if (!content && !(scope.view.temporary ? files.length : input.fileIDs?.length)) return false;
    if (!model) {
      reportError(new Error("请选择一个模型。"));
      return false;
    }
    const selected = catalog.current.find((entry) => entry.platformModelName === model);
    const decision = submissionTask(selected, input, scope.view.temporary);
    if (decision.error) {
      reportError(decision.error);
      return false;
    }
    const task = decision.task;
    clearError();
    const runID = "run_" + randomUUID().replaceAll("-", "");
    const attachmentList = scope.view.temporary ? files.map(attachmentFromLocal) : input.attachments ?? [];
    const user = target.reuseUser && target.source
      ? scope.view.rows.find((row) => row.publicID === target.parent) : undefined;
    const pendingUser = user ?? {
      ...makePendingMessage({
        publicID: runID + "-user", role: "user", runID, content,
        parentPublicID: target.parent, branchReason: target.branchReason,
      }),
      status: "success",
      attachmentsList: attachmentList,
    };
    const assistant = makePendingMessage({
      publicID: runID + "-assistant", role: "assistant", runID, content: "",
      parentPublicID: pendingUser.publicID, platformModelName: model, branchReason: target.branchReason,
      contentType: task.startsWith("image_") ? "image" : task.startsWith("video_") ? "video" : "text",
      modelIcon: selected?.icon || selected?.vendorIcon || "",
      modelVendor: selected?.vendor || "",
    });
    const run = createRun(assistant, !scope.view.temporary);
    if (task === "chat") run.speech = registerReplySpeechStream(runID);
    active.current = run;
    setBusy(true);
    setStreamingMessage(run.snapshot);
    patch(scope, { optimisticUser: user ? null : pendingUser, visibleThrough: target.parent });

    const start = async () => {
      const signal = run.controller.signal;
      if (scope.view.temporary) {
        const ancestryEnd = target.reuseUser ? pendingUser.parentPublicID : target.parent;
        const ancestry = pathToMessage(scope.view.rows, ancestryEnd);
        const request = temporaryPayload(input, model, scope.temporaryID, runID, ancestry, scope.localFiles);
        const body = await api.prepareTemporaryRequest(request.payload, request.attachments, signal);
        if (signal.aborted) throw new Error("请求已取消。");
        run.launched = true;
        run.startedAt = performance.now();
        return api.startTemporaryRun(body, signal);
      }
      let conversation = scope.view.conversation;
      if (!conversation) {
        conversation = await api.createConversation(model, signal, scope.view.project?.publicID);
        if (!currentScope(scope) || signal.aborted) throw new Error("请求已取消。");
        patch(scope, { conversation });
        upsertConversation(conversation, true);
      }
      if (signal.aborted) throw new Error("请求已取消。");
      run.launched = true;
      run.startedAt = performance.now();
      if (task === "chat") {
        const project = scope.view.project;
        const request = project ? {
          ...input,
          selectedToolIDs: input.selectedToolIDs ?? (project.mcpDefaultMode === "custom" ? project.defaultMCPToolIDs : undefined),
          skillIDs: input.skillIDs ?? project.defaultSkillIDs,
          knowledgeBaseIDs: input.knowledgeBaseIDs ?? project.defaultKnowledgeBaseIDs,
        } : input;
        return api.startRun(conversation.publicID, savedPayload(request, model, runID, target), signal);
      }
      return api.startMediaRun(conversation.publicID, mediaRequest(task, input, model, runID, target, decision.options), signal);
    };
    return consume(scope, run, start, { target, user: pendingUser, files });
  }, [api, clearError, consume, currentScope, patch, reportError, upsertConversation]);

  const send = useCallback((input: ChatSendInput) => {
    const scope = scopeRef.current;
    if (!scope) return Promise.resolve(false);
    const leaf = visibleBranch(scope.view.rows, scope.view.selections, scope.view.focus).at(-1);
    return startGeneration(input, { parent: leaf?.publicID ?? "" });
  }, [startGeneration]);

  const stop = useCallback(async () => {
    const run = active.current;
    if (!run || run.stopRequested) return;
    run.stopRequested = true;
    if (!run.saved || !run.launched) {
      run.controller.abort();
      return;
    }
    // A stop can land before the POST registers its run. Retry the cancellation
    // briefly while leaving the read open for the server's persisted terminal.
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2200);
    try {
      for (const delay of [0, 180, 420]) {
        if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay));
        if (active.current !== run) return;
        if (controller.signal.aborted) break;
        const decision = await api.cancelRun(run.runID, controller.signal);
        if (decision?.canceled) {
          setTimeout(() => {
            if (active.current === run) run.controller.abort();
          }, 3200);
          return;
        }
      }
    } catch (cause) {
      if (active.current === run) reportError(cause);
    } finally {
      clearTimeout(timeout);
    }
    if (active.current === run) run.controller.abort();
  }, [api, reportError]);

  const selectVersion = useCallback((publicID: string) => {
    const scope = scopeRef.current;
    if (!scope || active.current || !scope.view.rows.some((message) => message.publicID === publicID)) return;
    const selections = selectBranch(scope.view.rows, scope.view.selections, publicID);
    patch(scope, { focus: publicID, selections });
    attachPendingLeaf(scope, visibleBranch(scope.view.rows, selections, publicID).at(-1));
  }, [attachPendingLeaf, patch]);

  const mutateMessage = useCallback(async (message: ChatMessage, operation: (scope: ThreadScope) => Promise<boolean>) => {
    const scope = scopeRef.current;
    if (!scope || scope.editing || active.current || !scope.view.rows.some((row) => row.publicID === message.publicID)) return false;
    scope.editing = true;
    try {
      return await operation(scope);
    } catch (cause) {
      if (currentScope(scope)) {
        if (currentEditValue(cause, "content") !== undefined) throw cause;
        reportError(cause);
      }
      return false;
    } finally {
      scope.editing = false;
    }
  }, [currentScope, reportError]);

  const reviseMessage = useCallback((message: ChatMessage, input: ChatSendInput, { resend = false, expectedContent = message.content } = {}) => {
    const scope = scopeRef.current;
    if (!scope?.view.rows.some((row) => row.publicID === message.publicID)) return Promise.resolve(false);
    const content = input.content.trim();
    const previousFileIDs = messageFileIDs(message);
    const fileIDs = input.fileIDs ?? previousFileIDs;
    const previousLocalFiles = scope.localFiles.get(message.publicID) ?? [];
    const retainedURIs = input.attachments?.map((attachment) => attachment.fileURL);
    const retainedFiles = retainedURIs
      ? previousLocalFiles.filter((attachment) => retainedURIs.includes(attachment.uri))
      : previousLocalFiles;
    const localFiles = [...new Map([...retainedFiles, ...(input.temporaryAttachments ?? [])]
      .map((attachment) => [attachment.uri, attachment])).values()];
    const attachments = input.attachments ?? (input.fileIDs
      ? message.attachmentsList.filter((item) => item.fileID && input.fileIDs?.includes(item.fileID))
      : message.attachmentsList);
    if (resend && message.role === "user") {
      return startGeneration({ ...input, fileIDs, attachments, temporaryAttachments: localFiles }, {
        parent: message.parentPublicID, source: message, branchReason: "edit",
      });
    }
    if (!content && (message.role !== "user" || !(scope.view.temporary ? localFiles.length : fileIDs.length))) {
      return Promise.resolve(false);
    }
    return mutateMessage(message, async (targetScope) => {
      const filesChanged = previousFileIDs.length !== fileIDs.length
        || previousFileIDs.some((id, index) => id !== fileIDs[index]);
      const signal = targetScope.controller.signal;
      if (targetScope.view.temporary) {
        const changed = {
          ...message, content, editedAt: new Date().toISOString(),
          attachmentsList: message.role === "user" ? localFiles.map(attachmentFromLocal) : message.attachmentsList,
        };
        if (localFiles.length) targetScope.localFiles.set(message.publicID, localFiles);
        else targetScope.localFiles.delete(message.publicID);
        patch(targetScope, { rows: mergeMessages(targetScope.view.rows, [changed]) });
      } else if (message.role === "user" && (filesChanged || !content)) {
        const conversationID = targetScope.view.conversation?.publicID;
        if (!conversationID) return false;
        // Generation settlement updates the stored user-message timestamp.
        // Read the exact source row before creating an attachment revision.
        const page = await api.listMessages(conversationID, 1, message.id + 1, signal);
        if (!currentScope(targetScope)) return false;
        const row = page.results?.[0];
        const source = row && chatMessage(row);
        if (!source || source.publicID !== message.publicID
          || JSON.stringify(messageFileIDs(source)) !== JSON.stringify(previousFileIDs)) {
          throw new Error("这条消息已更新，请重新打开会话后编辑。");
        }
        if (source.content !== expectedContent) {
          throw new ChatApiError("消息正文已更新", 409, "message.content_conflict", undefined, undefined, { currentContent: source.content });
        }
        const expectedUpdatedAt = source.updatedAt;
        const key = JSON.stringify([message.publicID, expectedUpdatedAt, content, fileIDs]);
        const revisionID = targetScope.pendingRevision?.key === key ? targetScope.pendingRevision.id : randomUUID();
        targetScope.pendingRevision = { key, id: revisionID };
        const data = await api.reviseMessage(message.publicID, { content, fileIDs, expectedUpdatedAt, revisionID }, signal)
          .catch((error: unknown) => {
            if (error instanceof ChatApiError && error.status < 500) targetScope.pendingRevision = undefined;
            throw error;
          });
        targetScope.pendingRevision = undefined;
        const rows = mergeMessages(targetScope.view.rows, [chatMessage(data.message)]);
        const focus = data.selectedLeafMessagePublicID;
        patch(targetScope, { rows, focus, selections: selectBranch(rows, targetScope.view.selections, focus), total: targetScope.view.total + 1 });
      } else {
        const updated = chatMessage(await api.editMessage(message.publicID, content, expectedContent, signal));
        patch(targetScope, { rows: mergeMessages(targetScope.view.rows, [updated]) });
      }
      return currentScope(targetScope);
    });
  }, [api, currentScope, mutateMessage, patch, startGeneration]);

  const editMessage = useCallback((message: ChatMessage, content: string, expectedContent: string, attachments?: EditAttachments) =>
    reviseMessage(message, { content, ...attachments }, { expectedContent }), [reviseMessage]);

  const retryMessage = useCallback((message: ChatMessage, options?: RetryOptions) => {
    const scope = scopeRef.current;
    if (!scope?.view.rows.some((row) => row.publicID === message.publicID)) return Promise.resolve(false);
    const reuseUser = message.role === "assistant";
    const user = reuseUser ? scope.view.rows.find((row) => row.publicID === message.parentPublicID) : message;
    if (!user || user.role !== "user") {
      reportError(new Error("请先加载这一轮的用户消息。"));
      return Promise.resolve(false);
    }
    return startGeneration({
      content: user.content, attachments: user.attachmentsList, fileIDs: messageFileIDs(user),
      temporaryAttachments: scope.localFiles.get(user.publicID), ...options,
    }, {
      parent: reuseUser ? user.publicID : user.parentPublicID,
      source: message, branchReason: "retry", reuseUser,
    });
  }, [reportError, startGeneration]);

  const continueMessage = useCallback((message: ChatMessage, options?: RetryOptions) => {
    if (message.role !== "assistant" || message.status !== "interrupted"
      || !scopeRef.current?.view.rows.some((row) => row.publicID === message.publicID)) return Promise.resolve(false);
    return startGeneration({ content: "请从中断的地方继续。", ...options }, { parent: message.publicID });
  }, [startGeneration]);

  const deleteMessage = useCallback((message: ChatMessage) => mutateMessage(message, async (scope) => {
    const conversation = scope.view.conversation;
    if (conversation) await api.deleteMessage(conversation.publicID, message.publicID, scope.controller.signal);
    const rows = scope.view.rows
      .filter((row) => row.publicID !== message.publicID)
      .map((row) => row.parentPublicID === message.publicID
        ? { ...row, parentPublicID: message.parentPublicID, parentMessageID: message.parentMessageID } : row);
    const focus = scope.view.focus === message.publicID ? undefined : scope.view.focus;
    scope.localFiles.delete(message.publicID);
    patch(scope, { rows, focus, total: Math.max(0, scope.view.total - 1) });
    if (conversation) void refreshMetadata(scope, conversation.publicID, false);
    return currentScope(scope);
  }), [api, currentScope, mutateMessage, patch, refreshMetadata]);

  const forkMessage = useCallback((message: ChatMessage) => mutateMessage(message, async (scope) => {
    const conversation = scope.view.conversation;
    if (!conversation) return false;
    const fork = await api.forkMessage(conversation.publicID, message.publicID, scope.controller.signal);
    if (!currentScope(scope)) return false;
    upsertConversation(fork, true);
    return openConversation(fork.publicID, scope.view.project);
  }), [api, currentScope, mutateMessage, openConversation, upsertConversation]);

  const setMessageFeedback = useCallback((message: ChatMessage, feedback: "up" | "down" | "") =>
    mutateMessage(message, async (scope) => {
      if (scope.view.temporary) return false;
      const data = await api.setMessageFeedback(message.publicID, feedback, scope.controller.signal);
      const current = scope.view.rows.find((row) => row.publicID === message.publicID);
      if (!current || !currentScope(scope)) return false;
      const rows = mergeMessages(scope.view.rows, [{
        ...current, myFeedback: data.myFeedback, thumbsUpCount: data.thumbsUpCount, thumbsDownCount: data.thumbsDownCount,
      }]);
      patch(scope, { rows });
      return true;
    }), [api, currentScope, mutateMessage, patch]);

  const mutateConversation = useCallback(async (operation: () => Promise<ConversationResponse>, savesTitle = false): Promise<ConversationResponse | false> => {
    try {
      const updated = await operation();
      if (savesTitle) savedTitles.current.set(updated.publicID, { title: updated.title });
      updateConversation(updated);
      return updated;
    } catch (cause) {
      if (currentEditValue(cause, "title") !== undefined) throw cause;
      reportError(cause);
      return false;
    }
  }, [reportError, updateConversation]);

  const renameConversation = useCallback((id: string, title: string, expectedTitle: string) =>
    title.trim() ? mutateConversation(() => api.renameConversation(id, title.trim(), expectedTitle), true) : Promise.resolve(false as const),
  [api, mutateConversation]);
  const regenerateTitle = useCallback((id: string) =>
    mutateConversation(() => api.regenerateTitle(id), true), [api, mutateConversation]);
  const setConversationStar = useCallback((id: string, starred: boolean) =>
    mutateConversation(() => api.setConversationStar(id, starred)), [api, mutateConversation]);
  const setConversationProject = useCallback((id: string, projectID: string) =>
    mutateConversation(() => api.setConversationProject(id, projectID)), [api, mutateConversation]);
  const updateConversationLabels = useCallback((id: string, labels: string[]) =>
    mutateConversation(() => api.updateConversationLabels(id, labels)), [api, mutateConversation]);
  const removeFromActiveHistory = useCallback((id: string, onCurrentRemoved?: () => void) => {
    removeConversation(id);
    const scope = scopeRef.current;
    if (scope?.view.conversation?.publicID === id || scope?.opening?.id === id) {
      newConversation();
      onCurrentRemoved?.();
    }
  }, [newConversation, removeConversation]);
  const setConversationArchive = useCallback(async (id: string, archived: boolean, onCurrentRemoved?: () => void) => {
    const result = await mutateConversation(() => api.setConversationArchive(id, archived));
    if (result && archived && mounted.current) removeFromActiveHistory(id, onCurrentRemoved);
    return result;
  }, [api, mutateConversation, removeFromActiveHistory]);
  const deleteConversation = useCallback(async (id: string, deleteFiles: boolean, onCurrentRemoved?: () => void) => {
    try {
      await api.deleteConversation(id, deleteFiles);
      if (!mounted.current) return false;
      removeFromActiveHistory(id, onCurrentRemoved);
      return true;
    } catch (cause) {
      reportError(cause);
      return false;
    }
  }, [api, removeFromActiveHistory, reportError]);
  const refreshConversation = useCallback((id: string) =>
    mutateConversation(() => readConversation(id)), [mutateConversation, readConversation]);
  const exportConversation = useCallback((id: string) => api.exportConversation(id), [api]);
  const getFileContent = useCallback((id: string, signal?: AbortSignal) => api.getFileContent(id, signal), [api]);
  const getMessageTrace = useCallback((id: string, signal?: AbortSignal) => api.getMessageTrace(id, signal), [api]);
  const toolDetails = useMemo(createToolDetailCache, [api]);
  const getToolCallDetail = useCallback(async (runID: string, callID: string, signal: AbortSignal) => {
    const key = JSON.stringify([runID, callID]);
    const cached = toolDetails.get(key);
    if (cached) return cached;
    const detail = await api.getToolCallDetail(runID, callID, signal);
    if (!signal.aborted) toolDetails.set(key, detail);
    return detail;
  }, [api, toolDetails]);

  const messages = useMemo(() => {
    const selected = visibleBranch(view.rows, view.selections, view.focus);
    if (view.visibleThrough !== undefined) {
      const parentIndex = selected.findIndex((row) => row.publicID === view.visibleThrough);
      const base = view.visibleThrough && parentIndex < 0
        ? pathToMessage(view.rows, view.visibleThrough) : selected.slice(0, parentIndex + 1);
      return view.optimisticUser ? [...base, view.optimisticUser] : base;
    }
    const leaf = selected.at(-1);
    return busy && leaf?.status === "pending" ? selected.slice(0, -1) : selected;
  }, [view.rows, view.selections, view.focus, view.optimisticUser, view.visibleThrough, busy]);

  return useMemo(() => ({
    ...history,
    conversation: view.conversation,
    messages, streamingMessage, models, selectedModel, setSelectedModel,
    project: view.project, temporary: view.temporary, loading: view.loading, loadingEarlier: view.loadingEarlier,
    hasEarlier: !view.temporary && view.rows.length < view.total,
    earlierCursor: view.rows[0]?.id,
    busy, error, errorContext, clearError, newConversation, openConversation, loadEarlier,
    send, stop, renameConversation, deleteConversation, regenerateTitle, setConversationStar, setConversationProject,
    setConversationArchive, updateConversationLabels, refreshConversation, exportConversation,
    editMessage, reviseMessage, deleteMessage, retryMessage, continueMessage, forkMessage,
    setMessageFeedback, selectVersion, getFileContent, getMessageTrace, getToolCallDetail,
  }), [
    history, view, messages, streamingMessage, models, selectedModel, setSelectedModel,
    busy, error, errorContext, clearError, newConversation, openConversation, loadEarlier,
    send, stop, renameConversation, deleteConversation, regenerateTitle, setConversationStar, setConversationProject,
    setConversationArchive, updateConversationLabels, refreshConversation, exportConversation,
    editMessage, reviseMessage, deleteMessage, retryMessage, continueMessage, forkMessage,
    setMessageFeedback, selectVersion, getFileContent, getMessageTrace, getToolCallDetail,
  ]);
}

export type ChatRuntime = ReturnType<typeof useChatRuntime>;
