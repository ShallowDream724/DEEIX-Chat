import type { SendMessageRequest, TemporaryChatMessageRequest } from "@deeix/api-contract";
import type { IndexedAttachment } from "./chat-api";
import type { ChatLocalAttachment, ChatMessage, ChatSendInput } from "./types";

export type GenerationTarget = {
  parent: string;
  source?: ChatMessage;
  branchReason?: "default" | "retry" | "edit";
  reuseUser?: boolean;
};

function settings(input: ChatSendInput) {
  return {
    controls: input.controls,
    options: input.options,
    knowledgeBaseIDs: input.knowledgeBaseIDs ?? [],
    selectedToolIDs: input.selectedToolIDs,
    skillIDs: input.skillIDs,
    uiComponentIDs: input.uiComponentIDs,
    htmlVisualPrompt: input.htmlVisualPrompt,
  };
}

export function savedPayload(
  input: ChatSendInput,
  model: string,
  runID: string,
  target: GenerationTarget,
): SendMessageRequest {
  const files = input.fileIDs ?? [];
  const attachments = input.attachments ?? [];
  const content = input.content.trim();
  return {
    ...settings(input),
    // Older and current servers require a nonempty content field; whitespace
    // keeps this attachment-only on the wire without adding a visible prompt.
    content: content || (files.length ? " " : ""),
    contentType: files.length === 0 ? "text"
      : content ? "mixed"
      : attachments.length === files.length && attachments.every((item) => item.fileKind === "image") ? "image" : "file",
    model,
    clientRunID: runID,
    fileIDs: files.length ? files : undefined,
    parentMessagePublicID: target.parent || undefined,
    sourceMessagePublicID: target.source?.publicID || undefined,
    branchReason: target.branchReason,
  };
}

export function temporaryPayload(
  input: ChatSendInput,
  model: string,
  sessionID: string,
  runID: string,
  ancestry: readonly ChatMessage[],
  filesByMessage: ReadonlyMap<string, ChatLocalAttachment[]>,
): { payload: TemporaryChatMessageRequest; attachments: IndexedAttachment[] } {
  const messages: TemporaryChatMessageRequest["messages"] = [];
  const attachments: IndexedAttachment[] = [];

  function append(role: "user" | "assistant", content: string, files: readonly ChatLocalAttachment[] = []) {
    const previous = messages.at(-1);
    const sameRole = previous?.role === role;
    const messageIndex = sameRole ? messages.length - 1 : messages.length;
    for (const attachment of files) attachments.push({ messageIndex, attachment });
    if (sameRole) previous.content = [previous.content, content].filter(Boolean).join("\n\n");
    else messages.push({ role, content });
  }

  for (const message of ancestry) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const files = filesByMessage.get(message.publicID);
    if (message.content.trim() || files?.length) append(message.role, message.content, files);
  }
  append("user", input.content.trim(), input.temporaryAttachments);

  return {
    payload: { ...settings(input), model, sessionID, clientRunID: runID, messages },
    attachments,
  };
}
