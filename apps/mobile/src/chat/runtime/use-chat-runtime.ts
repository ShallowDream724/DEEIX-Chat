import type { ConversationResponse, PublicModelResponse, SendMessageResponse } from "@deeix/api-contract";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatApiError, createChatApi } from "./chat-api";
import { type ActiveGeneration, followGeneration } from "./generation";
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
import { useConversationHistory } from "./use-conversation-history";

const messagePageSize = 60;

type ThreadView = {
  conversation: ConversationResponse | null;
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
  pendingRevision?: { key: string; id: string };
};

function createScope(temporary = false): ThreadScope {
  return {
    controller: new AbortController(),
    temporaryID: temporary ? randomUUID() : "",
    localFiles: new Map(),
    editing: false,
    view: {
      conversation: null, rows: [], selections: new Map(), temporary,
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

export function useChatRuntime(client: ChatClient) {
  const api = useMemo(() => createChatApi(client), [client.origin, client.request]);
  const scopeRef = useRef<ThreadScope>(null);
  if (!scopeRef.current) scopeRef.current = createScope();
  const [view, setView] = useState(scopeRef.current.view);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<PublicModelResponse[]>([]);
  const catalog = useRef<PublicModelResponse[]>([]);
  const [selectedModel, updateSelectedModel] = useState("");
  const modelRef = useRef("");
  const defaultModelRef = useRef("");
  const [streamingMessage, setStreamingMessage] = useState<ChatMessage | null>(null);
  const active = useRef<ActiveGeneration | null>(null);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);

  const reportError = useCallback((cause: unknown) => {
    if (!mounted.current) return;
    setError(cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "请求失败，请重试。");
  }, []);
  const { upsertConversation, removeConversation, ...history } = useConversationHistory(api, reportError);

  const setSelectedModel = useCallback((value: string) => {
    modelRef.current = value;
    updateSelectedModel(value);
  }, []);

  useEffect(() => {
    mounted.current = true;
    if (scopeRef.current?.controller.signal.aborted) {
      scopeRef.current = createScope();
      setView(scopeRef.current.view);
    }
    const controller = new AbortController();
    void Promise.all([
      api.listModels(controller.signal),
      api.defaultModel(controller.signal).catch(() => undefined),
    ]).then(([entries, candidate]) => {
      if (controller.signal.aborted) return;
      const options = entries ?? [];
      const defaultModel = candidate?.platformModelName ?? "";
      defaultModelRef.current = options.some((model) => model.platformModelName === defaultModel)
        ? defaultModel : options[0]?.platformModelName ?? "";
      catalog.current = options;
      if (!options.some((model) => model.platformModelName === modelRef.current)) {
        setSelectedModel(defaultModelRef.current);
      }
      setModels(options);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) reportError(cause);
    });
    return () => {
      mounted.current = false;
      controller.abort();
      scopeRef.current?.controller.abort();
      active.current?.controller.abort();
    };
  }, [api, reportError, setSelectedModel]);

  const currentScope = useCallback((scope: ThreadScope) =>
    scopeRef.current === scope && !scope.controller.signal.aborted, []);
  const patch = useCallback((scope: ThreadScope, state: Partial<ThreadView>) => {
    if (!currentScope(scope)) return;
    scope.view = { ...scope.view, ...state };
    setView(scope.view);
  }, [currentScope]);

  const clearError = useCallback(() => setError(null), []);

  const changeScope = useCallback((temporary: boolean) => {
    const scope = createScope(temporary);
    scopeRef.current?.controller.abort();
    active.current?.controller.abort();
    active.current = null;
    scopeRef.current = scope;
    setStreamingMessage(null);
    setBusy(false);
    setError(null);
    setView(scope.view);
    return scope;
  }, []);

  const newConversation = useCallback((temporary = false) => {
    changeScope(temporary);
  }, [changeScope]);

  const updateConversation = useCallback((conversation: ConversationResponse, moveToTop = false) => {
    if (!mounted.current) return;
    if (conversation.status === "active") upsertConversation(conversation, moveToTop);
    const scope = scopeRef.current;
    if (scope && scope.view.conversation?.publicID === conversation.publicID) patch(scope, { conversation });
  }, [patch, upsertConversation]);

  const refreshMetadata = useCallback(async (scope: ThreadScope, id: string, pending: boolean) => {
    const title = scope.view.conversation?.title;
    const waits = pending ? [0, 800, 2000, 3500] : [0];
    for (const wait of waits) {
      if (wait) await new Promise<void>((resolve) => setTimeout(resolve, wait));
      if (!currentScope(scope)) return;
      const conversation = await api.getConversation(id, scope.controller.signal).catch(() => undefined);
      if (!currentScope(scope)) return;
      if (conversation) {
        updateConversation(conversation);
        if (!pending || conversation.title !== title) break;
      }
    }
  }, [api, currentScope, updateConversation]);

  const commitExchange = useCallback((
    scope: ThreadScope,
    result: SendMessageResponse,
    options?: { target: GenerationTarget; user: ChatMessage; files?: ChatLocalAttachment[]; firstLatencyMS?: number; totalLatencyMS?: number },
  ) => {
    let user = chatMessage(result.userMessage);
    let assistant = chatMessage(result.assistantMessage);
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
      if (terminal.result) {
        commitExchange(scope, terminal.result, options && {
          ...options,
          firstLatencyMS: run.saved ? run.snapshot.firstLatencyMS : terminal.result.assistantMessage.latencyMS,
          totalLatencyMS: Math.max(0, Math.round(performance.now() - run.startedAt)),
        });
        const id = scope.view.conversation?.publicID;
        if (id) void refreshMetadata(scope, id, terminal.result.metadataRefreshHint === "pending");
      }
      if (terminal.error && !run.stopRequested) {
        reportError(terminal.requestID ? `${terminal.error}（${terminal.requestID}）` : terminal.error);
      }
      if (terminal.result) return true;
      if (run.saved) return Boolean(await recoverSavedMessages(scope, run));
      return false;
    } catch (cause) {
      if (!attached()) return false;
      if (run.saved) {
        const assistant = run.launched ? await recoverSavedMessages(scope, run) : undefined;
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

  const openConversation = useCallback(async (publicID: string) => {
    const scope = changeScope(false);
    patch(scope, { loading: true });
    try {
      const signal = scope.controller.signal;
      const [conversation, page] = await Promise.all([
        api.getConversation(publicID, signal),
        api.listMessages(publicID, messagePageSize, undefined, signal),
      ]);
      if (!currentScope(scope)) return false;
      if (conversation.model && (!catalog.current.length || catalog.current.some((model) => model.platformModelName === conversation.model))) {
        setSelectedModel(conversation.model);
      }
      if (conversation.status === "active") upsertConversation(conversation);
      const rows = (page.results ?? []).map(chatMessage);
      patch(scope, { conversation, rows, total: page.total });
      attachPendingLeaf(scope, visibleBranch(rows, scope.view.selections).at(-1));
      return true;
    } catch (cause) {
      if (currentScope(scope)) reportError(cause);
      return false;
    } finally {
      patch(scope, { loading: false });
    }
  }, [api, attachPendingLeaf, changeScope, currentScope, patch, reportError, setSelectedModel, upsertConversation]);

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
        conversation = await api.createConversation(model, signal);
        if (!currentScope(scope) || signal.aborted) throw new Error("请求已取消。");
        patch(scope, { conversation });
        upsertConversation(conversation, true);
      }
      if (signal.aborted) throw new Error("请求已取消。");
      run.launched = true;
      run.startedAt = performance.now();
      if (task === "chat") return api.startRun(conversation.publicID, savedPayload(input, model, runID, target), signal);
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
      if (currentScope(scope)) reportError(cause);
      return false;
    } finally {
      scope.editing = false;
    }
  }, [currentScope, reportError]);

  const reviseMessage = useCallback((message: ChatMessage, input: ChatSendInput, { resend = false } = {}) => {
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
        if (!source || source.publicID !== message.publicID || source.content !== message.content
          || JSON.stringify(messageFileIDs(source)) !== JSON.stringify(previousFileIDs)) {
          throw new Error("这条消息已更新，请重新打开会话后编辑。");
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
        const updated = chatMessage(await api.editMessage(message.publicID, content, signal));
        patch(targetScope, { rows: mergeMessages(targetScope.view.rows, [updated]) });
      }
      return currentScope(targetScope);
    });
  }, [api, currentScope, mutateMessage, patch, startGeneration]);

  const editMessage = useCallback((message: ChatMessage, content: string, attachments?: EditAttachments) =>
    reviseMessage(message, { content, ...attachments }), [reviseMessage]);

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
    return openConversation(fork.publicID);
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

  const mutateConversation = useCallback(async (operation: () => Promise<ConversationResponse>) => {
    try {
      updateConversation(await operation());
      return true;
    } catch (cause) {
      reportError(cause);
      return false;
    }
  }, [reportError, updateConversation]);

  const renameConversation = useCallback((id: string, title: string) =>
    title.trim() ? mutateConversation(() => api.renameConversation(id, title.trim())) : Promise.resolve(false),
  [api, mutateConversation]);
  const regenerateTitle = useCallback((id: string) =>
    mutateConversation(() => api.regenerateTitle(id)), [api, mutateConversation]);
  const setConversationStar = useCallback((id: string, starred: boolean) =>
    mutateConversation(() => api.setConversationStar(id, starred)), [api, mutateConversation]);
  const deleteConversation = useCallback(async (id: string) => {
    try {
      await api.deleteConversation(id);
      if (!mounted.current) return false;
      removeConversation(id);
      if (scopeRef.current?.view.conversation?.publicID === id) newConversation();
      return true;
    } catch (cause) {
      reportError(cause);
      return false;
    }
  }, [api, newConversation, removeConversation, reportError]);
  const getFileContent = useCallback((id: string, signal?: AbortSignal) => api.getFileContent(id, signal), [api]);
  const getMessageTrace = useCallback((id: string, signal?: AbortSignal) => api.getMessageTrace(id, signal), [api]);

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
    temporary: view.temporary, loading: view.loading, loadingEarlier: view.loadingEarlier,
    hasEarlier: !view.temporary && view.rows.length < view.total,
    busy, error, clearError, newConversation, openConversation, loadEarlier,
    send, stop, renameConversation, deleteConversation, regenerateTitle, setConversationStar,
    editMessage, reviseMessage, deleteMessage, retryMessage, continueMessage, forkMessage,
    setMessageFeedback, selectVersion, getFileContent, getMessageTrace,
  }), [
    history, view, messages, streamingMessage, models, selectedModel, setSelectedModel,
    busy, error, clearError, newConversation, openConversation, loadEarlier,
    send, stop, renameConversation, deleteConversation, regenerateTitle, setConversationStar,
    editMessage, reviseMessage, deleteMessage, retryMessage, continueMessage, forkMessage,
    setMessageFeedback, selectVersion, getFileContent, getMessageTrace,
  ]);
}

export type ChatRuntime = ReturnType<typeof useChatRuntime>;
