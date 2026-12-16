"use client";

import { useTranslations } from "next-intl";
import * as React from "react";
import { toast } from "sonner";
import { buildChildrenIndex, toBranchKey } from "@/features/chat/model/chat-thread";
import { createChatMessageAncestry } from "@/features/chat/model/chat-message-ancestry";
import {
  canContinueChatReply,
  isOriginalUserMessage,
  resolvePersistedPublicID,
  toPendingAttachments,
} from "@/features/chat/model/message-submit";
import type { QueuedChatSubmission } from "@/features/chat/model/message-submit-branching";
import type { PendingAttachment } from "@/features/chat/types/chat-runtime";
import type { ChatAreaMessage, UserMessageEditMode } from "@/features/chat/types/messages";
import { messageAttachmentIDsEqual } from "@/features/chat/model/message-edit-draft";
import { saveMessageRevision } from "@/shared/api/message-revision";
import { createSecureUUID } from "@/shared/lib/secure-id";
import { readSessionID } from "@/shared/auth/session";
import { captureMessageActionScope } from "@/features/chat/model/message-action-scope";
import { resolveErrorMessage } from "@/features/chat/utils/chat-runtime";
import { deleteConversationMessage, forkConversationFromMessage, listMessagesPage, updateMessage } from "@/shared/api/conversation";
import { ApiError } from "@/shared/api/http-client";
import { currentEditValue } from "@/shared/lib/conversation-edit-conflict";
import type { ConversationDTO, ConversationOptions, MessageBranchReason, MessageDTO } from "@/shared/api/conversation-types";
import { resolveAccessToken } from "@/shared/auth/resolve-access-token";

export type SubmitChatMessageInput = {
  content: string;
  currentAttachments: PendingAttachment[];
  resetComposer: boolean;
  parentMessagePublicID?: string | null;
  sourceMessagePublicID?: string | null;
  branchReason?: MessageBranchReason;
  queuedSubmission?: QueuedChatSubmission;
  optionsOverride?: ConversationOptions;
  newConversationDraft?: { text: string; attachments: PendingAttachment[] } | null;
  ancestry?: ReturnType<typeof createChatMessageAncestry>;
};

function originalQuestionDraft(question: ChatAreaMessage | undefined) {
  return question ? { text: question.content, attachments: toPendingAttachments(question) } : null;
}

/**
 * Message-level actions: retry user/assistant messages, continue interrupted generations, edit user/assistant messages,
 * fork a new conversation from a message, and switch between sibling branches.
 */
export function useChatMessageActions({
  submitMessage,
  combinedMessages,
  replaceMessage,
  onConversationForked,
  conversationIDRef,
  setBranchSelections,
  reload,
}: {
  submitMessage: (input: SubmitChatMessageInput) => Promise<boolean>;
  combinedMessages: ChatAreaMessage[];
  replaceMessage: (message: MessageDTO) => void;
  onConversationForked?: (conversation: ConversationDTO) => Promise<void> | void;
  conversationIDRef: React.RefObject<string | null>;
  setBranchSelections: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  reload: () => void;
}) {
  const t = useTranslations("chat.submit");
  const captureScope = React.useCallback(() => captureMessageActionScope(() => conversationIDRef.current, readSessionID), [conversationIDRef]);

  const startAncestry = React.useCallback((isCurrentScope: () => boolean) =>
    createChatMessageAncestry(combinedMessages, conversationIDRef.current, isCurrentScope), [combinedMessages, conversationIDRef]);

  const onRetryUserMessage = React.useCallback(
    async (message: ChatAreaMessage) => {
      const isCurrentScope = captureScope();
      const ancestry = startAncestry(isCurrentScope);
      const original = ancestry.find(message, isOriginalUserMessage);
      const question = original instanceof Promise ? await original : original;
      if (!isCurrentScope()) return;
      const sourceMessagePublicID = resolvePersistedPublicID(question?.publicID);
      if (!question || !sourceMessagePublicID) {
        toast.error(t("retryReplyFailed"), { description: t("continueReplyUnavailable") });
        return;
      }
      await submitMessage({
        content: question.content.trim(),
        currentAttachments: toPendingAttachments(question),
        resetComposer: false,
        parentMessagePublicID: question.parentPublicID,
        sourceMessagePublicID,
        branchReason: "retry",
        ancestry,
      });
    },
    [captureScope, startAncestry, submitMessage, t],
  );

  // Retries the turn with the composer's current settings, including its reasoning effort.
  const onRetryAssistantMessage = React.useCallback(
    async (message: ChatAreaMessage) => {
      const isCurrentScope = captureScope();
      const ancestry = startAncestry(isCurrentScope);
      const direct = ancestry.findParent(message);
      const directParent = direct instanceof Promise ? await direct : direct;
      const original = directParent?.role === "user" ? ancestry.find(directParent, isOriginalUserMessage) : undefined;
      const originalQuestion = original instanceof Promise ? await original : original;
      const retryContinuation = directParent?.role === "user" && directParent.branchReason === "continue" &&
        (message.status?.trim().toLowerCase() || "success") === "success";
      const question = retryContinuation ? directParent : originalQuestion;
      if (!isCurrentScope()) return;
      if (!question) {
        toast.error(t("retryReplyFailed"), { description: t("retryReplyMissingUser") });
        return;
      }
      const directReply = question.publicID === message.parentPublicID;
      const sourceMessagePublicID = resolvePersistedPublicID(directReply ? message.publicID : question.publicID);
      const questionID = resolvePersistedPublicID(question.publicID);
      if (!questionID || !sourceMessagePublicID) {
        toast.error(t("retryReplyFailed"), { description: t("continueReplyUnavailable") });
        return;
      }
      await submitMessage({
        content: question.content.trim(),
        currentAttachments: toPendingAttachments(question),
        resetComposer: false,
        parentMessagePublicID: directReply ? questionID : question.parentPublicID,
        sourceMessagePublicID,
        branchReason: "retry",
        newConversationDraft: retryContinuation ? originalQuestionDraft(originalQuestion) : undefined,
        ancestry,
      });
    },
    [captureScope, startAncestry, submitMessage, t],
  );

  const onContinueAssistantMessage = React.useCallback(
    async (message: ChatAreaMessage) => {
      const parentPublicID = resolvePersistedPublicID(message.publicID);
      if (!parentPublicID || message.role !== "assistant" || !canContinueChatReply(message)) {
        toast.error(t("continueReplyFailed"), { description: t("continueReplyUnavailable") });
        return;
      }
      const isCurrentScope = captureScope();
      const ancestry = startAncestry(isCurrentScope);
      const original = ancestry.find(message, isOriginalUserMessage);
      const question = original instanceof Promise ? await original : original;
      if (!isCurrentScope()) return;
      await submitMessage({
        content: t("continueGenerationPrompt"),
        currentAttachments: [],
        resetComposer: false,
        parentMessagePublicID: parentPublicID,
        branchReason: "continue",
        newConversationDraft: originalQuestionDraft(question),
        ancestry,
      });
    },
    [captureScope, startAncestry, submitMessage, t],
  );

  const saveMessageInPlace = React.useCallback(
    async (message: ChatAreaMessage, content: string, failureKey: "editReplyFailed" | "editMessageFailed") => {
      const isCurrentScope = captureScope();
      const messagePublicID = resolvePersistedPublicID(message.publicID);
      const nextContent = content.trim();
      if (!messagePublicID || !nextContent) {
        toast.error(t(failureKey), { description: t("continueReplyUnavailable") });
        return false;
      }
      const token = await resolveAccessToken();
      if (!token) {
        if (isCurrentScope()) toast.error(t(failureKey), { description: t("signInRequired") });
        return false;
      }
      try {
        const updated = await updateMessage(token, messagePublicID, { content: nextContent, expectedContent: message.content });
        if (isCurrentScope()) replaceMessage(updated);
        return true;
      } catch (error) {
        if (isCurrentScope() && currentEditValue(error, "content") !== undefined) {
          reload();
          throw error;
        }
        if (isCurrentScope()) toast.error(t(failureKey), { description: t("retryLater") });
        return false;
      }
    },
    [captureScope, reload, replaceMessage, t],
  );

  const onEditUserMessage = React.useCallback(
    async (message: ChatAreaMessage, content: string, mode: UserMessageEditMode, attachments = toPendingAttachments(message), revisionID = createSecureUUID()) => {
      const isCurrentScope = captureScope();
      if (mode === "save") {
        if (!messageAttachmentIDsEqual(attachments, message.attachments ?? []) || !content.trim()) {
          const messagePublicID = resolvePersistedPublicID(message.publicID);
          if (!messagePublicID || !message.updatedAt || (!content.trim() && attachments.length === 0)) return false;
          const token = await resolveAccessToken();
          if (!token) {
            if (isCurrentScope()) toast.error(t("editMessageFailed"), { description: t("signInRequired") });
            return false;
          }
          try {
            const result = await saveMessageRevision(token, messagePublicID, { content: content.trim(), fileIDs: attachments.map((item) => item.fileID), expectedUpdatedAt: message.updatedAt, revisionID });
            if (isCurrentScope()) {
              setBranchSelections((current) => isCurrentScope() ? { ...current, [toBranchKey(message.parentPublicID)]: result.selectedLeafMessagePublicID } : current);
              reload();
            }
            return true;
          } catch (error) {
            if (isCurrentScope() && error instanceof ApiError && error.errorCode === "message.edit_state_invalid") {
              const conversationID = conversationIDRef.current;
              if (conversationID && message.serverMessageID) {
                const page = await listMessagesPage(token, conversationID, { beforeID: message.serverMessageID + 1, pageSize: 1, trace: "summary" }).catch(() => null);
                const current = page?.results[0];
                if (isCurrentScope() && current?.publicID === messagePublicID) {
                  replaceMessage(current);
                  if (current.content !== message.content) {
                    throw new ApiError(error.message, 409, { currentContent: current.content }, "message.content_conflict");
                  }
                }
              }
            }
            if (isCurrentScope()) toast.error(t("editMessageFailed"), { description: resolveErrorMessage(error, t("retryLater")) });
            return false;
          }
        }
        return saveMessageInPlace(message, content, "editMessageFailed");
      }
      const sourceMessagePublicID = resolvePersistedPublicID(message.publicID);
      if (!sourceMessagePublicID) {
        toast.error(t("retryReplyFailed"), { description: t("continueReplyUnavailable") });
        return false;
      }
      const ok = await submitMessage({
        content: content.trim(),
        currentAttachments: attachments,
        resetComposer: false,
        parentMessagePublicID: message.parentPublicID,
        sourceMessagePublicID,
        branchReason: "edit",
      });
      return ok;
    },
    [captureScope, conversationIDRef, reload, replaceMessage, saveMessageInPlace, setBranchSelections, submitMessage, t],
  );

  const onEditAssistantMessage = React.useCallback(
    (message: ChatAreaMessage, content: string) => saveMessageInPlace(message, content, "editReplyFailed"),
    [saveMessageInPlace],
  );

  const onForkMessage = React.useCallback(
    async (message: ChatAreaMessage) => {
      const messagePublicID = resolvePersistedPublicID(message.publicID);
      const conversationPublicID = conversationIDRef.current?.trim() || "";
      if (!messagePublicID || !conversationPublicID) {
        toast.error(t("forkFailed"), { description: t("continueReplyUnavailable") });
        return;
      }
      const token = await resolveAccessToken();
      if (!token) {
        toast.error(t("forkFailed"), { description: t("signInRequired") });
        return;
      }
      try {
        const forked = await forkConversationFromMessage(token, conversationPublicID, messagePublicID);
        await onConversationForked?.(forked);
      } catch (error) {
        toast.error(t("forkFailed"), {
          description: resolveErrorMessage(error, t("retryLater")),
        });
      }
    },
    [conversationIDRef, onConversationForked, t],
  );

  const onDeleteMessage = React.useCallback(
    async (message: ChatAreaMessage) => {
      const messagePublicID = resolvePersistedPublicID(message.publicID);
      const conversationPublicID = conversationIDRef.current?.trim() || "";
      if (!messagePublicID || !conversationPublicID) {
        toast.error(t("deleteMessageFailed"), { description: t("continueReplyUnavailable") });
        return;
      }
      const token = await resolveAccessToken();
      if (!token) {
        toast.error(t("deleteMessageFailed"), { description: t("signInRequired") });
        return;
      }
      try {
        await deleteConversationMessage(token, conversationPublicID, messagePublicID);
        // splice reconnects subsequent messages and branch selection converges on its own, so a full refresh suffices.
        reload();
      } catch (error) {
        toast.error(t("deleteMessageFailed"), {
          description: resolveErrorMessage(error, t("retryLater")),
        });
      }
    },
    [conversationIDRef, reload, t],
  );

  const onCycleMessageBranch = React.useCallback(
    (parentPublicID: string | null, direction: "previous" | "next") => {
      const siblings = buildChildrenIndex(combinedMessages).get(toBranchKey(parentPublicID)) ?? [];
      if (siblings.length <= 1) {
        return;
      }
      setBranchSelections((prev) => {
        const parentKey = toBranchKey(parentPublicID);
        const selectedPublicID = prev[parentKey] || siblings[siblings.length - 1]?.publicID;
        const currentIndex = siblings.findIndex((item) => item.publicID === selectedPublicID);
        if (currentIndex < 0) {
          return prev;
        }
        const nextIndex = direction === "previous" ? currentIndex - 1 : currentIndex + 1;
        if (nextIndex < 0 || nextIndex >= siblings.length) {
          return prev;
        }
        return {
          ...prev,
          [parentKey]: siblings[nextIndex].publicID,
        };
      });
    },
    [combinedMessages, setBranchSelections],
  );

  return {
    onRetryUserMessage,
    onRetryAssistantMessage,
    onContinueAssistantMessage,
    onEditUserMessage,
    onEditAssistantMessage,
    onForkMessage,
    onDeleteMessage,
    onCycleMessageBranch,
  };
}
