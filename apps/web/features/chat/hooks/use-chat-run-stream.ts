"use client";

import { UI_BLOCK_FORMAT_VERSION } from "@deeix/core";
import { splitControlSelections } from "@/features/chat/model/chat-model-controls";
import { useTranslations } from "next-intl";
import * as React from "react";
import { toast } from "sonner";
import type { ChatSubmitTask } from "@/features/chat/model/chat-task";
import type { ChatCameraBinding } from "@/features/chat/model/chat-camera-question";
import { buildMediaImagePreviewMarkdown } from "@/features/chat/model/media-image-preview";
import { mergeProcessTraceSnapshot, toPendingProcessTrace } from "@/features/chat/model/message-submit";
import { settleCompletedExchange } from "@/features/chat/model/message-submit-exchange";
import { publishLiveReplySpeech, publishResponseCompletion } from "@/features/chat/lib/response-completion";
import { registerReplySpeechStream } from "@/features/chat/lib/reply-speech-stream";
import { recoverSubmittedRun, SubmissionRecoveryError } from "@/features/chat/model/message-submit-recovery";
import {
  resolveMediaStatusLabel,
  resolveVideoExtensionOptions,
} from "@/features/chat/model/message-submit-media";
import type { PendingAttachment, PendingExchange } from "@/features/chat/types/chat-runtime";
import {
  type ConversationStreamOptions,
  ConversationStreamServerError,
  getConversationRunStatuses,
  resumeMessageGenerationStream,
  streamMessage as streamConversationMessage,
  streamImageEdit,
  streamImageGeneration,
  streamVideoExtension,
  streamVideoGeneration,
} from "@/shared/api/conversation";
import { ConversationStreamDisconnectedError } from "@/shared/api/conversation-stream-error";
import { ApiError } from "@/shared/api/http-client";
import type {
  ConversationOptions,
  MediaImageRequest,
  MediaVideoExtensionRequest,
  MediaVideoRequest,
  MessageBranchReason,
  MessageUIStateInput,
  SendMessageRequest,
  SendMessageResult,
  StreamMessageEvent,
} from "@/shared/api/conversation-types";
import type { SkillSummaryDTO } from "@/shared/api/skills-types";

// Streaming execution of a single generation: register stream event callbacks, dispatch the request by task type, and settle the exchange on completion.
export function useChatRunStream({
  updatePendingExchange,
  enqueueUpstreamThinkDelta,
  enqueueStreamText,
  flushStreamTextNow,
  flushUpstreamThinkNow,
  resetStreamBuffer,
  setStreamTextSnapshot,
  onConversationRunFinished,
}: {
  updatePendingExchange: (
    exchangeKey: string,
    update: (current: PendingExchange) => PendingExchange,
  ) => void;
  enqueueUpstreamThinkDelta: (
    exchangeKey: string,
    event: Extract<StreamMessageEvent, { type: "upstream_think_delta" }>,
  ) => void;
  enqueueStreamText: (exchangeKey: string, delta: string) => void;
  flushStreamTextNow: (exchangeKey: string) => void;
  flushUpstreamThinkNow: (exchangeKey: string) => void;
  resetStreamBuffer: (exchangeKey?: string) => void;
  setStreamTextSnapshot: (exchangeKey: string, content: string) => void;
  onConversationRunFinished?: (runID: string) => void;
}) {
  const t = useTranslations("chat.submit");

  const runStream = React.useCallback(
    async ({
      token,
      conversationID,
      submitTask,
      exchangeKey,
      clientRunID,
      content,
      options,
      effectiveAttachments,
      platformModelName,
      cameraBinding,
      selectedToolIDs,
      selectedSkills,
      selectedKnowledgeBaseIDs,
      uiComponentIDs,
      uiStates,
      htmlVisualPromptEnabled,
      parentMessagePublicID,
      sourceMessagePublicID,
      branchReason,
      assistantOnlyBranch,
      signal,
      shouldNotify,
    }: {
      token: string;
      conversationID: string;
      submitTask: ChatSubmitTask;
      exchangeKey: string;
      clientRunID: string;
      content: string;
      options: ConversationOptions;
      effectiveAttachments: PendingAttachment[];
      platformModelName: string;
      cameraBinding?: ChatCameraBinding;
      selectedToolIDs: number[];
      selectedSkills: SkillSummaryDTO[];
      selectedKnowledgeBaseIDs: string[];
      uiComponentIDs: number[];
      uiStates?: MessageUIStateInput[];
      htmlVisualPromptEnabled: boolean;
      parentMessagePublicID: string | null;
      sourceMessagePublicID: string | null;
      branchReason: MessageBranchReason;
      assistantOnlyBranch: boolean;
      signal: AbortSignal;
      shouldNotify: () => boolean;
    }): Promise<SendMessageResult> => {
      let terminalStreamError: Extract<StreamMessageEvent, { type: "error" }> | null = null;
      let recovered = false;
      let speechCursor = 0;
      const speech = submitTask === "chat" ? registerReplySpeechStream(clientRunID) : undefined;
      const notifySpeech = () => { if (speech?.hasText && shouldNotify()) publishLiveReplySpeech(conversationID, speech); };
      const streamOptions: ConversationStreamOptions = {
        signal,
        onEventSeq: (seq) => { speechCursor = Math.max(speechCursor, seq); },
        onTerminal: () => {
          onConversationRunFinished?.(clientRunID);
        },
        onInterrupted: (event) => {
          terminalStreamError = event;
        },
        onFileProc: (message) => {
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            assistantFileProc: true,
            assistantActivityLabel: message.trim() || t("processingAttachments"),
          }));
        },
        onRagSearch: (message) => {
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            assistantFileProc: true,
            assistantActivityLabel: message.trim() || t("retrievingContent"),
          }));
        },
        onMediaStatus: (event) => {
          const activityLabel = resolveMediaStatusLabel(event.status, event.message, event.content_type, t);
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            assistantFileProc: true,
            assistantActivityLabel: activityLabel,
          }));
        },
        onMediaImageDelta: (event) => {
          const previewMarkdown = buildMediaImagePreviewMarkdown(event, t("imagePreviewAlt"));
          if (!previewMarkdown) {
            return;
          }
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            assistantPending: false,
            assistantStreaming: true,
            assistantFileProc: false,
            assistantActivityLabel: undefined,
            assistantText: previewMarkdown,
          }));
        },
        onCompactDone: (event) => {
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            compactDone: {
              method: event.method,
              freed_tokens: event.freed_tokens,
              summary_preview: event.summary_preview,
            },
          }));
        },
        onProcessUpdate: (event) => {
          speech?.process(event);
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            assistantFileProc: false,
            assistantActivityLabel: undefined,
            assistantProcessTrace: event.trace
              ? mergeProcessTraceSnapshot(current.assistantProcessTrace, toPendingProcessTrace(event.trace))
              : current.assistantProcessTrace,
          }));
        },
        onToolTurnStarted: speech?.toolStarted,
        onUpstreamThinkDelta: (event) => {
          enqueueUpstreamThinkDelta(exchangeKey, event);
        },
        onDelta: (delta) => {
          speech?.append(delta);
          notifySpeech();
          // Always clear assistantFileProc so batched React updates cannot keep the file_proc spinner alive.
          updatePendingExchange(exchangeKey, (current) =>
            current.assistantFileProc
              ? { ...current, assistantFileProc: false, assistantActivityLabel: undefined }
              : current,
          );
          enqueueStreamText(exchangeKey, delta);
        },
        onTextSnapshot: (content) => {
          speech?.replace(content);
          notifySpeech();
          setStreamTextSnapshot(exchangeKey, content);
        },
        onUsage: (event) => {
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            assistantInputTokens: event.input_tokens > 0 ? event.input_tokens : current.assistantInputTokens,
            assistantOutputTokens: event.output_tokens > 0 ? event.output_tokens : current.assistantOutputTokens,
            assistantCacheReadTokens:
              event.cache_read_tokens > 0 ? event.cache_read_tokens : current.assistantCacheReadTokens,
            assistantCacheWriteTokens:
              event.cache_write_tokens > 0 ? event.cache_write_tokens : current.assistantCacheWriteTokens,
            assistantReasoningTokens:
              event.reasoning_tokens > 0 ? event.reasoning_tokens : current.assistantReasoningTokens,
          }));
        },
        onModerationChecking: () => {
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            assistantFileProc: true,
            assistantActivityLabel: t("moderationChecking"),
          }));
        },
        onModerationBlocked: (event) => {
          speech?.discard();
          const categories = Array.isArray(event.categories) ? event.categories : [];
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            assistantPending: false,
            assistantStreaming: false,
            assistantFileProc: false,
            assistantActivityLabel: undefined,
            assistantText: "",
            assistantAttachments: [],
            assistantProcessTrace: undefined,
            assistantStatus: "blocked",
            assistantErrorCode: "content_moderation.blocked",
            assistantErrorMessage: t("moderationBlocked"),
            assistantInlineAlert: {
              title: t("moderationBlocked"),
              message: [
                t("moderationBlockedDescription"),
                event.eventID ? t("moderationEventId", { id: event.eventID }) : "",
                categories.length > 0 ? t("moderationCategories", { categories: categories.join(", ") }) : "",
                event.billedReason ? t("moderationBlockedBilled") : "",
              ]
                .filter(Boolean)
                .join("\n"),
            },
          }));
          if (shouldNotify()) {
            toast.error(t("moderationBlocked"), {
              description: t("moderationBlockedDescription"),
            });
          }
        },
      };

      // Control selections only apply to chat; media requests keep their raw task options.
      const { options: rawOptions, controls } = splitControlSelections(options);
      const baseOptions = rawOptions ?? {};
      const effectiveOptions = submitTask === "video_extension" ? resolveVideoExtensionOptions(baseOptions) : baseOptions;
      const commonStreamPayload = {
        model: platformModelName,
        options: Object.keys(effectiveOptions).length > 0 ? effectiveOptions : undefined,
        clientRunID,
        fileIDs: effectiveAttachments.length > 0 ? effectiveAttachments.map((item) => item.fileID) : undefined,
        parentMessagePublicID: parentMessagePublicID || undefined,
        sourceMessagePublicID: sourceMessagePublicID || undefined,
        branchReason: branchReason === "continue" ? undefined : branchReason,
      };
      let completed: SendMessageResult;
      try {
      if (submitTask === "chat") {
        const chatPayload: SendMessageRequest = {
          ...commonStreamPayload,
          branchReason,
          cameraMode: cameraBinding?.id,
          cameraQuote: cameraBinding?.quote,
          contentType: branchReason === "continue" ? "continuation" : effectiveAttachments.length > 0 ? "mixed" : "text",
          content,
          controls,
          selectedToolIDs: selectedToolIDs.length > 0 ? selectedToolIDs : undefined,
          skillIDs: selectedSkills.length > 0 ? selectedSkills.map((skill) => skill.id) : undefined,
          knowledgeBaseIDs: selectedKnowledgeBaseIDs,
          htmlVisualPrompt: htmlVisualPromptEnabled || undefined,
          uiComponentIDs: uiComponentIDs.length > 0 ? uiComponentIDs : undefined,
          uiBlockVersion: uiComponentIDs.length > 0 ? UI_BLOCK_FORMAT_VERSION : undefined,
          uiStates: uiStates && uiStates.length > 0 ? uiStates : undefined,
        };
        completed = await streamConversationMessage(token, conversationID, chatPayload, streamOptions);
      } else if (submitTask === "video_generation") {
        const mediaPayload: MediaVideoRequest = {
          ...commonStreamPayload,
          prompt: content,
        };
        completed = await streamVideoGeneration(token, conversationID, mediaPayload, streamOptions);
      } else if (submitTask === "video_extension") {
        const sourceVideoFileID = effectiveAttachments[0]?.fileID;
        if (!sourceVideoFileID) {
          throw new Error("video extension source is missing");
        }
        const mediaPayload: MediaVideoExtensionRequest = {
          model: commonStreamPayload.model,
          options: commonStreamPayload.options,
          clientRunID: commonStreamPayload.clientRunID,
          parentMessagePublicID: commonStreamPayload.parentMessagePublicID,
          sourceMessagePublicID: commonStreamPayload.sourceMessagePublicID,
          branchReason: commonStreamPayload.branchReason,
          prompt: content,
          sourceVideoFileID,
        };
        completed = await streamVideoExtension(token, conversationID, mediaPayload, streamOptions);
      } else {
        const mediaPayload: MediaImageRequest = {
          ...commonStreamPayload,
          prompt: content,
        };
        completed =
          submitTask === "image_generation"
            ? await streamImageGeneration(token, conversationID, mediaPayload, streamOptions)
            : await streamImageEdit(token, conversationID, mediaPayload, streamOptions);
      }
      } catch (error) {
        if (!(error instanceof ConversationStreamDisconnectedError) || signal.aborted) { speech?.settle(); throw error; }
        const recovery = await recoverSubmittedRun({
          accepted: error.accepted,
          signal,
          queryStatus: async (querySignal) => {
            const statuses = await getConversationRunStatuses(token, [clientRunID], querySignal);
            return statuses.find((item) => item.runID === clientRunID)?.status;
          },
          readResult: (querySignal) => resumeMessageGenerationStream(token, clientRunID, {
            signal: querySignal,
            afterSeq: speechCursor,
            onEventSeq: streamOptions.onEventSeq,
            onDelta: (delta) => { speech?.append(delta); notifySpeech(); },
            onTextSnapshot: (content) => { speech?.replace(content); notifySpeech(); },
            onToolTurnStarted: speech?.toolStarted,
            onProcessUpdate: speech?.process,
            onInterrupted: streamOptions.onInterrupted,
            onModerationBlocked: streamOptions.onModerationBlocked,
          }),
          isTerminalError: (recoveryError) => recoveryError instanceof ConversationStreamServerError ||
            (recoveryError instanceof ApiError && recoveryError.errorCode === "content_moderation.blocked"),
        }).catch((failure) => { speech?.settle(); throw failure; });
        if (recovery.kind !== "completed") { speech?.settle(); throw new SubmissionRecoveryError(recovery, { cause: error }); }
        completed = recovery.result;
        recovered = true;
      }

      flushStreamTextNow(exchangeKey);
      flushUpstreamThinkNow(exchangeKey);
      resetStreamBuffer(exchangeKey);
      updatePendingExchange(exchangeKey, (current) =>
        settleCompletedExchange(current, completed, {
          assistantOnlyBranch,
          clientRunID,
          terminalStreamError,
          t,
        }),
      );
      const status = completed.assistantMessage.status || "success";
      speech?.settle(status === "success" && !terminalStreamError ? completed.assistantMessage.content : undefined);
      if (recovered && !signal.aborted) notifySpeech();
      if (!recovered && !signal.aborted && !terminalStreamError && shouldNotify() && status === "success") {
        publishResponseCompletion({ conversationID, messageID: completed.assistantMessage.publicID, content: completed.assistantMessage.content, speechStream: speech });
      }
      return completed;
    },
    [
      enqueueStreamText,
      enqueueUpstreamThinkDelta,
      flushStreamTextNow,
      flushUpstreamThinkNow,
      onConversationRunFinished,
      resetStreamBuffer,
      setStreamTextSnapshot,
      t,
      updatePendingExchange,
    ],
  );

  return { runStream };
}
