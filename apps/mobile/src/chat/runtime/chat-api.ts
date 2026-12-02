import type {
  ChatFilePolicyResponse,
  ConversationDefaultModelCandidateResponse,
  ConversationExportResponse,
  ConversationResponse,
  ConversationToolCallDetailResponse,
  CreateConversationRequest,
  MessageFeedbackResponse,
  MessageListResponseDoc,
  MessageProcessTraceDetailResponse,
  MessageResponse,
  MessageRevisionResponse,
  PublicModelResponse,
  SaveMessageRevisionRequest,
  SendMessageRequest,
  SetConversationArchiveRequest,
  SetConversationProjectRequest,
  TemporaryChatMessageRequest,
  UpdateConversationLabelsRequest,
} from "@deeix/api-contract";
import { appendMultipartFile } from "../../pictures/native-multipart";
import type { MediaRequest } from "./media";
import type { ChatClient, ChatLocalAttachment } from "./types";
import { readUpstreamDebug, type UpstreamDebug } from "./upstream-debug";

const apiPrefix = "/api/v1";

export class ChatApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = "", readonly requestID?: string, readonly debug?: UpstreamDebug, readonly details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function checked(response: Response): Promise<Response> {
  if (response.ok) return response;
  const body = (await response.json().catch(() => null)) as {
    errorMsg?: string;
    message?: string;
    errorCode?: string;
    requestId?: string;
    details?: unknown;
  } | null;
  throw new ChatApiError(
    body?.errorMsg || body?.message || `请求失败（${response.status}）`,
    response.status,
    body?.errorCode,
    body?.requestId,
    readUpstreamDebug(body?.details),
    body?.details,
  );
}

export function currentEditValue(error: unknown, field: "title" | "content"): string | undefined {
  const code = field === "title" ? "conversation.title_conflict" : "message.content_conflict";
  if (!(error instanceof ChatApiError) || error.status !== 409 || error.code !== code) return;
  const key = field === "title" ? "currentTitle" : "currentContent";
  const details = error.details as Record<string, unknown> | undefined;
  const value = details?.[key];
  return typeof value === "string" ? value : undefined;
}

type Page<T> = { total: number; results: T[] };
type ConversationFilter = { project?: string; status?: string; starred?: string; query?: string };
export type IndexedAttachment = { messageIndex: number; attachment: ChatLocalAttachment };

export function createChatApi(client: ChatClient) {
  const conversationPath = (id: string) => `/conversations/${encodeURIComponent(id)}`;
  const messagePath = (id: string) => `/messages/${encodeURIComponent(id)}`;
  const runPath = (id: string) => `/conversation-runs/${encodeURIComponent(id)}`;
  const request = async (path: string, init?: RequestInit) =>
    checked(await client.request(apiPrefix + path, init));
  const json = async <T>(
    path: string,
    method = "GET",
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> => {
    const response = await request(path, {
      method,
      signal,
      ...(body === undefined ? {} : {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    const envelope = (await response.json()) as { data: T };
    return envelope.data;
  };

  const stream = (path: string, body: string | FormData, signal: AbortSignal) =>
    request(path, {
      method: "POST",
      signal,
      headers: typeof body === "string" ? { "Content-Type": "application/json" } : undefined,
      body,
    });

  return {
    listConversations(page: number, size: number, filter: ConversationFilter = {}, signal?: AbortSignal) {
      const params = new URLSearchParams({
        page: String(page), page_size: String(size), status: filter.status || "active",
      });
      if (filter.project) params.set("project", filter.project);
      if (filter.starred) params.set("starred", filter.starred);
      if (filter.query?.trim()) params.set("q", filter.query.trim());
      return json<Page<ConversationResponse>>(`/conversations?${params}`, "GET", undefined, signal);
    },
    listModels(signal?: AbortSignal) {
      return json<PublicModelResponse[]>("/models", "GET", undefined, signal);
    },
    defaultModel(signal?: AbortSignal) {
      return json<ConversationDefaultModelCandidateResponse>("/conversations/default-model-candidate", "GET", undefined, signal);
    },
    getConversation(id: string, signal?: AbortSignal) {
      return json<ConversationResponse>(conversationPath(id), "GET", undefined, signal);
    },
    createConversation(model: string, signal?: AbortSignal, projectID?: string) {
      const body = { model, projectID } satisfies CreateConversationRequest;
      return json<ConversationResponse>("/conversations", "POST", body, signal);
    },
    renameConversation(id: string, title: string, expectedTitle: string) {
      return json<ConversationResponse>(conversationPath(id) + "/title", "PATCH", { title, expectedTitle });
    },
    regenerateTitle(id: string) {
      return json<ConversationResponse>(conversationPath(id) + "/title/regenerate", "POST");
    },
    setConversationStar(id: string, starred: boolean) {
      return json<ConversationResponse>(conversationPath(id) + "/star", "PATCH", { starred });
    },
    setConversationArchive(id: string, archived: boolean) {
      const body = { archived } satisfies SetConversationArchiveRequest;
      return json<ConversationResponse>(conversationPath(id) + "/archive", "PATCH", body);
    },
    setConversationProject(id: string, projectID: string) {
      const body = { projectID } satisfies SetConversationProjectRequest;
      return json<ConversationResponse>(conversationPath(id) + "/project", "PATCH", body);
    },
    updateConversationLabels(id: string, labels: string[]) {
      const body = { labels } satisfies UpdateConversationLabelsRequest;
      return json<ConversationResponse>(conversationPath(id) + "/labels", "PATCH", body);
    },
    deleteConversation(id: string, deleteFiles = false) {
      return json<unknown>(conversationPath(id) + (deleteFiles ? "?delete_files=true" : ""), "DELETE");
    },
    exportConversation(id: string) {
      return json<ConversationExportResponse>(conversationPath(id) + "/export");
    },
    listMessages(id: string, size: number, beforeID?: number, signal?: AbortSignal) {
      const params = new URLSearchParams({ page_size: String(size), trace: "summary" });
      if (beforeID) params.set("before_id", String(beforeID));
      else params.set("tail", "true");
      return json<MessageListResponseDoc["data"]>(`${conversationPath(id)}/messages?${params}`, "GET", undefined, signal);
    },
    editMessage(id: string, content: string, expectedContent: string, signal?: AbortSignal) {
      return json<MessageResponse>(messagePath(id), "PATCH", { content, expectedContent }, signal);
    },
    reviseMessage(id: string, body: SaveMessageRevisionRequest, signal?: AbortSignal) {
      return json<MessageRevisionResponse>(messagePath(id) + "/revisions", "POST", body, signal);
    },
    deleteMessage(conversation: string, id: string, signal?: AbortSignal) {
      return json<unknown>(conversationPath(conversation) + messagePath(id), "DELETE", undefined, signal);
    },
    forkMessage(conversation: string, id: string, signal?: AbortSignal) {
      return json<ConversationResponse>(conversationPath(conversation) + messagePath(id) + "/fork", "POST", undefined, signal);
    },
    setMessageFeedback(id: string, feedback: "up" | "down" | "", signal?: AbortSignal) {
      return json<MessageFeedbackResponse>(messagePath(id) + "/feedback", "PUT", { feedback }, signal);
    },
    getMessageTrace(id: string, signal?: AbortSignal) {
      return json<MessageProcessTraceDetailResponse>(messagePath(id) + "/trace", "GET", undefined, signal);
    },
    getToolCallDetail(runID: string, callID: string, signal?: AbortSignal) {
      return json<ConversationToolCallDetailResponse>(`${runPath(runID)}/tool-calls/${encodeURIComponent(callID)}`, "GET", undefined, signal);
    },
    getFileContent(id: string, signal?: AbortSignal) {
      return request(`/files/${encodeURIComponent(id)}/content`, { signal });
    },
    startRun(id: string, payload: SendMessageRequest, signal: AbortSignal) {
      return stream(conversationPath(id) + "/messages/stream", JSON.stringify(payload), signal);
    },
    startMediaRun(id: string, request: MediaRequest, signal: AbortSignal) {
      return stream(conversationPath(id) + request.endpoint, JSON.stringify(request.payload), signal);
    },
    async prepareTemporaryRequest(payload: TemporaryChatMessageRequest, files: IndexedAttachment[], signal: AbortSignal) {
      const body = JSON.stringify(payload);
      if (files.length === 0) return body;
      const policy = await json<ChatFilePolicyResponse>("/runtime/chat-file-policy", "GET", undefined, signal);
      const attachmentLimit = policy.temporaryChatMaxAttachments || 20;
      if (files.length > attachmentLimit) {
        throw new Error(`临时对话最多携带 ${attachmentLimit} 个附件。`);
      }
      const form = new FormData();
      form.append("payload", body);
      form.append("attachmentMessageIndexes", JSON.stringify(files.map((entry) => entry.messageIndex)));
      for (const entry of files) appendMultipartFile(form, "attachments", entry.attachment);
      return form;
    },
    startTemporaryRun(body: string | FormData, signal: AbortSignal) {
      return stream("/temporary-chat/messages/stream", body, signal);
    },
    observeRun(runID: string, after: number, signal: AbortSignal) {
      const params = new URLSearchParams({ snapshot: "true", after: String(after) });
      return request(`${runPath(runID)}/stream?${params}`, { signal });
    },
    cancelRun(runID: string, signal?: AbortSignal) {
      return json<{ canceled: boolean }>(runPath(runID) + "/cancel", "POST", undefined, signal);
    },
  };
}

export type ChatApi = ReturnType<typeof createChatApi>;
