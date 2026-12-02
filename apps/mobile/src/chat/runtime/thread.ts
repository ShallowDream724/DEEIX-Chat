import type { MessageResponse } from "@deeix/api-contract";
import { isRecord, readString } from "@deeix/core/type-guards";
import type { ChatLocalAttachment, ChatMessage, ChatMessageAttachment } from "./types";

export type BranchSelections = ReadonlyMap<string, string>;

export function attachmentFromLocal(attachment: ChatLocalAttachment): ChatMessageAttachment {
  return {
    fileName: attachment.name,
    mimeType: attachment.mimeType,
    fileKind: attachment.mimeType?.startsWith("image/") ? "image" : "file",
    fileURL: attachment.uri || undefined,
    sizeBytes: attachment.size,
  };
}

function positiveNumber(value: unknown) {
  const number = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function parseAttachments(source: unknown): ChatMessageAttachment[] {
  let entries = source;
  if (typeof source === "string" && source) {
    try { entries = JSON.parse(source); }
    catch { return []; }
  }
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const field = (...keys: string[]) => keys.map((key) => readString(entry, key)?.trim()).find(Boolean);
    const fileID = field("file_id", "fileID", "fileId");
    const fileURL = field("file_url", "fileURL", "fileUrl", "url");
    const detected = field("detected_mime", "detectedMime");
    const declared = field("mime_type", "mimeType");
    const mimeType = detected && !/^application\/octet-stream(?:;|$)/i.test(detected) ? detected : declared || detected;
    const fileKind = field("kind", "file_kind", "fileKind")?.toLowerCase();
    const category = field("file_category", "fileCategory")?.toLowerCase();
    const image = fileKind === "image" || category === "image" || /^image\//i.test(mimeType ?? "");
    const name = field("file_name", "fileName", "name");
    if (!fileID && !fileURL && !name) return [];
    const duration = positiveNumber(entry.duration_seconds ?? entry.durationSeconds);
    return [{
      fileID,
      fileName: name || (image ? "图片" : "附件"),
      mimeType,
      fileKind: image ? "image" as const : "file" as const,
      fileURL,
      sizeBytes: positiveNumber(entry.file_size ?? entry.size_bytes ?? entry.sizeBytes ?? entry.fileSize),
      durationSeconds: duration ? Math.ceil(duration) : undefined,
    }];
  });
}

export function chatMessage(message: MessageResponse): ChatMessage {
  const attachmentsList = parseAttachments(message.attachments);
  return {
    ...message,
    content: message.role === "user" && attachmentsList.length && !message.content.trim() ? "" : message.content,
    attachmentsList,
    versionIDs: [message.publicID],
    versionIndex: 0,
    streaming: false,
  };
}

export function makePendingMessage(input: Pick<MessageResponse, "publicID" | "content" | "role" | "runID" | "parentPublicID"> & Partial<MessageResponse>): ChatMessage {
  const now = new Date().toISOString();
  return chatMessage({
    attachments: "",
    branchReason: "default",
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    contentType: "text",
    conversationID: 0,
    createdAt: now,
    editedAt: null,
    errorCode: "",
    errorMessage: "",
    errorRequestID: "",
    id: 0,
    inputTokens: 0,
    latencyMS: 0,
    modelIcon: "",
    modelVendor: "",
    myFeedback: "",
    outputTokens: 0,
    parentMessageID: null,
    platformModelName: "",
    reasoningEffort: null,
    reasoningTokens: 0,
    sourceMessageID: null,
    sourcePublicID: "",
    status: "pending",
    thumbsDownCount: 0,
    thumbsUpCount: 0,
    tokenUsage: 0,
    updatedAt: now,
    upstreamModelName: "",
    userID: 0,
    ...input,
  });
}

export function mergeMessages(
  current: readonly ChatMessage[],
  updates: readonly ChatMessage[],
  prepend = false,
): ChatMessage[] {
  if (prepend) {
    const loaded = new Set(current.map((item) => item.publicID));
    return [...updates.filter((item) => !loaded.has(item.publicID)), ...current];
  }
  const indexed = new Map(current.map((item) => [item.publicID, item]));
  for (const update of updates) indexed.set(update.publicID, update);
  return [...indexed.values()].sort((a, b) => a.id - b.id);
}

export function selectBranch(
  messages: readonly ChatMessage[],
  selections: BranchSelections,
  publicID: string,
): BranchSelections {
  const indexed = new Map(messages.map((message) => [message.publicID, message]));
  const result = new Map(selections);
  let cursor = indexed.get(publicID);
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor.publicID)) {
    seen.add(cursor.publicID);
    result.set(cursor.parentPublicID || "", cursor.publicID);
    cursor = indexed.get(cursor.parentPublicID);
  }
  return result;
}

export function visibleBranch(
  messages: readonly ChatMessage[],
  explicit: BranchSelections,
  focus?: string,
): ChatMessage[] {
  const children = new Map<string, ChatMessage[]>();
  const indexed = new Map<string, ChatMessage>();
  for (const message of messages) {
    indexed.set(message.publicID, message);
    const key = message.parentPublicID || "";
    const siblings = children.get(key);
    if (siblings) siblings.push(message);
    else children.set(key, [message]);
  }

  const defaultSelection = new Map<string, string>();
  const ancestors = new Set<string>();
  let cursor = (focus ? indexed.get(focus) : undefined) ?? messages.at(-1);
  let root = "";
  while (cursor && !ancestors.has(cursor.publicID)) {
    ancestors.add(cursor.publicID);
    root = cursor.parentPublicID || "";
    defaultSelection.set(root, cursor.publicID);
    cursor = indexed.get(root);
  }

  const visited = new Set<string>();
  const result: ChatMessage[] = [];
  while (true) {
    const siblings = children.get(root);
    if (!siblings?.length) break;
    const selectedID = explicit.get(root);
    const preferred = siblings.findIndex((message) => message.publicID === selectedID);
    const selectionIndex = preferred >= 0 ? preferred : siblings.findIndex((message) => message.publicID === defaultSelection.get(root));
    const index = selectionIndex >= 0 ? selectionIndex : siblings.length - 1;
    const message = siblings[index];
    if (visited.has(message.publicID)) break;
    visited.add(message.publicID);
    let visible = siblings.length > 1
      ? { ...message, versionIDs: siblings.map((item) => item.publicID), versionIndex: index }
      : message;
    const previous = result.at(-1);
    if (visible.role === "assistant" && previous?.role === "user" && visible.branchReason !== "retry") {
      const inputTokens = visible.inputTokens || previous.inputTokens;
      const cacheReadTokens = visible.cacheReadTokens || previous.cacheReadTokens;
      const cacheWriteTokens = visible.cacheWriteTokens || previous.cacheWriteTokens;
      if (inputTokens !== visible.inputTokens || cacheReadTokens !== visible.cacheReadTokens || cacheWriteTokens !== visible.cacheWriteTokens) {
        visible = { ...visible, inputTokens, cacheReadTokens, cacheWriteTokens };
      }
    }
    result.push(visible);
    root = message.publicID;
  }
  return result;
}

export function pathToMessage(messages: readonly ChatMessage[], publicID: string): ChatMessage[] {
  const indexed = new Map(messages.map((message) => [message.publicID, message]));
  const path: ChatMessage[] = [];
  const seen = new Set<string>();
  let cursor = indexed.get(publicID);
  while (cursor && !seen.has(cursor.publicID)) {
    seen.add(cursor.publicID);
    path.push(cursor);
    cursor = indexed.get(cursor.parentPublicID);
  }
  return path.reverse();
}
