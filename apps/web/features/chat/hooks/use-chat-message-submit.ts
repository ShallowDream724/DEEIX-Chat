"use client";

import type { RestoreSubmittedDraft } from "@/features/chat/hooks/use-chat-composer-state";
import { getInputLimitReasons, type InputLimitReason } from "@/shared/lib/input-limit";

import { useTranslations } from "next-intl";
import * as React from "react";
import { toast } from "sonner";
import { useChatExchangeSync } from "@/features/chat/hooks/use-chat-exchange-sync";
import { useChatHiddenRuns } from "@/features/chat/hooks/use-chat-hidden-runs";
import { type SubmitChatMessageInput, useChatMessageActions } from "@/features/chat/hooks/use-chat-message-actions";
import type { ConfirmChatModelSwitch } from "@/features/chat/hooks/use-chat-model-switch-confirmation";
import { useChatQueueDispatch } from "@/features/chat/hooks/use-chat-queue-dispatch";
import { useChatRunStream } from "@/features/chat/hooks/use-chat-run-stream";
import { useChatStopMessage } from "@/features/chat/hooks/use-chat-stop-message";
import { useChatSubmissionQueue } from "@/features/chat/hooks/use-chat-submission-queue";
import { resolveChatSubmitDecision } from "@/features/chat/model/chat-task";
import { createChatMessageAncestry } from "@/features/chat/model/chat-message-ancestry";
import { toBranchKey } from "@/features/chat/model/chat-thread";
import type { ChatCameraBinding } from "@/features/chat/model/chat-camera-question";
import {
  conversationTitleFromFirstUserMessage,
  isPlaceholderConversationTitle,
  refreshGeneratedConversationMetadata,
  shouldPollGeneratedConversationMetadata,
} from "@/features/chat/model/conversation-metadata-refresh";
import { sanitizeConversationOptions } from "@/features/chat/model/conversation-options";
import {
  resolveDefaultSubmissionParentMessage,
  resolvePersistedPublicID,
} from "@/features/chat/model/message-submit";
import { captureMessageActionScope } from "@/features/chat/model/message-action-scope";
import {
  type ActiveStream,
  type BranchScope,
  branchRunIsVisible,
  branchScopeID,
  branchScopeIsVisible,
  branchScopesEqual,
  buildBranchScopePath,
  clearCancelSettlementTimer,
  createClientRunID,
  findLastVisibleActiveStream,
  findVisibleActiveStreamByRunID,
  isFailedBranchParentStatus,
  MAX_CONCURRENT_RUNS,
  type QueuedChatSubmission,
  replaceCompletedBranchSelection,
} from "@/features/chat/model/message-submit-branching";
import {
  abortPendingExchange,
  createInitialPendingExchange,
  detachPendingExchange,
  failPendingExchange,
} from "@/features/chat/model/message-submit-exchange";
import { resolveSubmitBlockDescription } from "@/features/chat/model/message-submit-media";
import { planChatSubmission } from "@/features/chat/model/message-submit-plan";
import { SubmissionRecoveryError } from "@/features/chat/model/message-submit-recovery";
import type {
  ChatModelOption,
  PendingAttachment,
  PendingExchange,
  PendingExchangeMap,
} from "@/features/chat/types/chat-runtime";
import type { ChatAreaMessage } from "@/features/chat/types/messages";
import {
  resolveErrorDetails,
  resolveGenerationErrorId,
  resolveErrorReason,
  resolveErrorSummary,
} from "@/features/chat/utils/chat-runtime";
import { getConversation } from "@/shared/api/conversation";
import type {
  ConversationDTO,
  ConversationOptions,
  MessageDTO,
  MessageUIStateInput,
  SendMessageResult,
  StreamMessageEvent,
} from "@/shared/api/conversation-types";
import { ApiError } from "@/shared/api/http-client";
import type { SkillSummaryDTO } from "@/shared/api/skills-types";
import { resolveAccessToken } from "@/shared/auth/resolve-access-token";
import { readSessionID } from "@/shared/auth/session";
import { notifyResponseCompletion } from "@/shared/lib/system-notifications";

export function useChatMessageSubmit({
  conversationID,
  conversationScopeKey,
  activeConversation,
  cameraBinding,
  onCameraQuoteRejected,
  confirmModelSwitch,
  selectedPlatformModelName,
  modelOptions,
  selectedToolIDs,
  selectedSkills,
  selectedKnowledgeBaseIDs,
  uiComponentIDs,
  htmlVisualPromptEnabled,
  options,
  draft,
  attachments,
  getComposerRevision,
  restoreSubmittedDraft,
  onInputLimit,
  uploading,
  restoreDraftOnFailure,
  autoGenerateLabels,
  autoGenerateTitle,
  prependNewConversation,
  onConversationCreated,
  onConversationForked,
  touchByPublicID,
  reload,
  replaceMessage,
  setDraft,
  setAttachments,
  releaseAttachments,
  transferAttachments,
  getPendingExchanges,
  pendingExchanges,
  setPendingExchanges,
  setBranchSelections,
  showConversationLayout,
  setShowConversationLayout,
  visibleMessageCount,
  currentLeafMessage,
  visibleMessages,
  combinedMessages,
  serverMessagePublicIDs,
  enqueueUpstreamThinkDelta,
  enqueueStreamText,
  flushStreamTextNow,
  flushUpstreamThinkNow,
  resetStreamBuffer,
  setStreamTextSnapshot,
  startStream,
  activeGenerationRunsRef,
  activeGenerationRunsRevision,
  onActiveGenerationRunsChange,
  onConversationRunDetached,
  onConversationRunFinished,
  onConversationRunStarted,
  resumeGenerationActive = false,
  collectUIStates,
}: {
  conversationID: string | null;
  conversationScopeKey: string;
  activeConversation: ConversationDTO | null;
  cameraBinding?: ChatCameraBinding;
  onCameraQuoteRejected?: (conversationID: string) => void;
  confirmModelSwitch?: ConfirmChatModelSwitch;
  selectedPlatformModelName: string;
  modelOptions: ChatModelOption[];
  selectedToolIDs: number[];
  selectedSkills: SkillSummaryDTO[];
  selectedKnowledgeBaseIDs: string[];
  uiComponentIDs: number[];
  htmlVisualPromptEnabled: boolean;
  options: ConversationOptions;
  draft: string;
  attachments: PendingAttachment[];
  getComposerRevision: () => number;
  restoreSubmittedDraft: RestoreSubmittedDraft;
  onInputLimit: (reasons: readonly InputLimitReason[]) => void;
  uploading: boolean;
  restoreDraftOnFailure: boolean;
  autoGenerateLabels: boolean;
  autoGenerateTitle: boolean;
  prependNewConversation: (platformModelName: string) => Promise<ConversationDTO | null | undefined>;
  onConversationCreated?: (conversationPublicID: string) => void;
  onConversationForked?: (conversation: ConversationDTO) => Promise<void> | void;
  touchByPublicID: (publicID: string, patch: Partial<ConversationDTO>) => void;
  reload: () => void;
  replaceMessage: (message: MessageDTO) => void;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  setAttachments: React.Dispatch<React.SetStateAction<PendingAttachment[]>>;
  releaseAttachments: (items: PendingAttachment[]) => void;
  transferAttachments: (items: PendingAttachment[]) => void;
  getPendingExchanges: () => PendingExchangeMap;
  pendingExchanges: PendingExchangeMap;
  setPendingExchanges: React.Dispatch<React.SetStateAction<PendingExchangeMap>>;
  setBranchSelections: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  showConversationLayout: boolean;
  setShowConversationLayout: React.Dispatch<React.SetStateAction<boolean>>;
  visibleMessageCount: number;
  currentLeafMessage: ChatAreaMessage | null;
  visibleMessages: ChatAreaMessage[];
  combinedMessages: ChatAreaMessage[];
  serverMessagePublicIDs: Set<string>;
  enqueueUpstreamThinkDelta: (exchangeKey: string, event: Extract<StreamMessageEvent, { type: "upstream_think_delta" }>) => void;
  enqueueStreamText: (exchangeKey: string, delta: string) => void;
  flushStreamTextNow: (exchangeKey: string) => void;
  flushUpstreamThinkNow: (exchangeKey: string) => void;
  resetStreamBuffer: (exchangeKey?: string) => void;
  setStreamTextSnapshot: (exchangeKey: string, content: string) => void;
  startStream: (exchangeKey: string, runID?: string) => void;
  activeGenerationRunsRef?: React.RefObject<Set<string>>;
  activeGenerationRunsRevision: number;
  onActiveGenerationRunsChange?: () => void;
  onConversationRunDetached?: (runID: string) => void;
  onConversationRunFinished?: (runID: string) => void;
  onConversationRunStarted?: (runID: string, conversationPublicID: string) => void;
  resumeGenerationActive?: boolean;
  // Interactive component state on the branch being continued, attached to chat turns.
  collectUIStates?: (messages: readonly ChatAreaMessage[]) => MessageUIStateInput[];
}) {
  const t = useTranslations("chat.submit");
  const activeStreamsRef = React.useRef(new Map<string, ActiveStream>());
  const conversationIDRef = React.useRef(conversationID);
  const conversationScopeKeyRef = React.useRef(conversationScopeKey);
  const activeConversationRef = React.useRef(activeConversation);
  const nextModelRunSequenceRef = React.useRef(new Map<string, number>());
  const latestCompletedModelRunSequenceRef = React.useRef(new Map<string, number>());
  const optimisticMessageCountsRef = React.useRef(new Map<string, number>());
  const {
    queuedSubmissions,
    setQueuedSubmissions,
    queuedSubmissionsRef,
    sendQueuedAfterCurrentRef,
    dispatchingQueuedSubmissionIDsRef,
    settledQueuedSubmissionIDsRef,
    onDeleteQueuedMessage,
    onEditQueuedMessage,
    onGuideQueuedMessage,
  } = useChatSubmissionQueue({ releaseAttachments });
  const isRunActive = React.useCallback((runID: string) => activeStreamsRef.current.has(runID), []);
  const {
    getStatus: getHiddenParentRunStatus,
    revision: hiddenParentRunStatusRevision,
  } = useChatHiddenRuns({
    queuedParents: queuedSubmissions,
    getPendingExchanges,
    isRunActive,
  });
  const visibleBranchScopePath = React.useMemo(
    () => buildBranchScopePath(visibleMessages),
    [visibleMessages],
  );
  const visibleBranchScopePathRef = React.useRef(visibleBranchScopePath);
  const visibleMessagesRef = React.useRef(visibleMessages);
  const combinedMessagesRef = React.useRef(combinedMessages);
  visibleBranchScopePathRef.current = visibleBranchScopePath;
  visibleMessagesRef.current = visibleMessages;
  combinedMessagesRef.current = combinedMessages;
  const sending = React.useMemo(
    () =>
      Array.from(activeStreamsRef.current.values()).some((active) =>
        branchRunIsVisible(
          active,
          active.runID,
          conversationScopeKey,
          visibleBranchScopePath,
          visibleMessages,
        ),
      ),
    [activeGenerationRunsRevision, conversationScopeKey, visibleBranchScopePath, visibleMessages],
  );

  const syncActiveRuns = React.useCallback(() => {
    onActiveGenerationRunsChange?.();
  }, [onActiveGenerationRunsChange]);

  const updatePendingExchange = React.useCallback(
    (exchangeKey: string, update: (current: PendingExchange) => PendingExchange) => {
      setPendingExchanges((current) => {
        const exchange = current[exchangeKey];
        if (!exchange) {
          return current;
        }
        const nextExchange = update(exchange);
        return nextExchange === exchange ? current : { ...current, [exchangeKey]: nextExchange };
      });
    },
    [setPendingExchanges],
  );

  React.useEffect(() => {
    conversationIDRef.current = conversationID;
  }, [conversationID]);

  React.useEffect(() => {
    conversationScopeKeyRef.current = conversationScopeKey;
  }, [conversationScopeKey]);

  React.useEffect(() => {
    activeConversationRef.current = activeConversation;
  }, [activeConversation]);

  useChatExchangeSync({
    conversationScopeKey,
    pendingExchanges,
    setPendingExchanges,
    serverMessagePublicIDs,
    combinedMessages,
    setBranchSelections,
  });

  const { runStream } = useChatRunStream({
    updatePendingExchange,
    enqueueUpstreamThinkDelta,
    enqueueStreamText,
    flushStreamTextNow,
    flushUpstreamThinkNow,
    resetStreamBuffer,
    setStreamTextSnapshot,
    onConversationRunFinished,
  });

  const submitMessage = React.useCallback(
    async ({
      content,
      currentAttachments,
      resetComposer,
      parentMessagePublicID,
      sourceMessagePublicID,
      branchReason,
      queuedSubmission,
      optionsOverride,
      originalDraft,
      newConversationDraft,
      ancestry,
    }: SubmitChatMessageInput & { originalDraft?: string }) => {
      const destination = queuedSubmission ? queuedSubmission.conversation : activeConversationRef.current;
      const targetID = queuedSubmission ? queuedSubmission.conversationPublicID : conversationIDRef.current;
      const attemptedBinding = queuedSubmission ? queuedSubmission.cameraBinding : cameraBinding;
      const binding = attemptedBinding?.conversationID === targetID ? attemptedBinding : undefined;
      if ((destination?.cameraMode || attemptedBinding) && !binding) {
        toast.error(t("selectCameraMode"));
        return false;
      }
      const planResult = planChatSubmission({
        content,
        currentAttachments,
        parentMessagePublicID,
        sourceMessagePublicID,
        branchReason,
        queuedSubmission,
        optionsOverride: binding ? undefined : optionsOverride,
        attachmentFallbackContent: t("attachmentOnlyContent"),
        uploading,
        modelOptions,
        selectedPlatformModelName: binding?.model ?? selectedPlatformModelName,
        options: binding ? {} : options,
        selectedToolIDs,
        selectedSkills,
        selectedKnowledgeBaseIDs,
        uiComponentIDs,
        htmlVisualPromptEnabled,
        visibleConversationScopeKey: conversationScopeKeyRef.current,
        visibleBranchScopePath: visibleBranchScopePathRef.current,
        visibleMessages: visibleMessagesRef.current,
        combinedMessages: ancestry?.loadedMessages.length ? [...ancestry.loadedMessages, ...combinedMessages] : combinedMessages,
        activeStreams: Array.from(activeStreamsRef.current.values()),
      });
      if (!planResult.ok) {
        const { block } = planResult;
        const queuedVisible = !queuedSubmission || branchRunIsVisible(
          queuedSubmission,
          queuedSubmission.clientRunID,
          conversationScopeKeyRef.current,
          visibleBranchScopePathRef.current,
          visibleMessagesRef.current,
        );
        if (queuedSubmission) {
          const revision = queuedSubmission.composerRevision;
          const restored = queuedVisible && revision !== undefined && restoreDraftOnFailure
            && restoreSubmittedDraft(revision, queuedSubmission.originalDraft ?? content, currentAttachments, queuedSubmission.conversationPublicID);
          if (!restored) releaseAttachments(currentAttachments);
        }
        if (block.kind === "concurrent_limit") {
          toast.error(t("concurrentGenerationLimit", { count: MAX_CONCURRENT_RUNS }));
        } else if (block.kind === "continue_requires_chat_model") {
          toast.error(t("continueReplyFailed"), { description: t("continueRequiresChatModel") });
        } else if (block.kind === "media_unsupported" && queuedVisible) {
          onInputLimit([{ dimension: "modelTaskUnsupported", description: resolveSubmitBlockDescription(block.reason, t) }]);
        } else if (block.kind === "no_model") {
          toast.error(t("noModel"), { description: t("selectModelFirst") });
        }
        return false;
      }
      const { plan } = planResult;
      if (confirmModelSwitch && !queuedSubmission && !binding && plan.submitTask === "chat") {
        const revision = getComposerRevision();
        const leafID = visibleBranchScopePathRef.current.at(-1);
        const isCurrentScope = captureMessageActionScope(() => conversationScopeKeyRef.current, readSessionID);
        const isCurrent = () => isCurrentScope() && leafID === visibleBranchScopePathRef.current.at(-1) &&
          (!resetComposer || revision === getComposerRevision());
        const approval = confirmModelSwitch({
          model: plan.platformModelName,
          historyModel: () => (ancestry ?? createChatMessageAncestry(combinedMessagesRef.current, targetID, isCurrent)).historyModel(
            plan.resolvedParentPublicID,
            plan.continuing,
            plan.resolvedSourcePublicID,
          ),
          continuing: plan.continuing,
          isCurrent,
          draft: plan.continuing ? newConversationDraft ?? undefined : {
            text: originalDraft ?? content,
            attachments: currentAttachments,
          },
        });
        if (typeof approval !== "boolean") {
          if (!await approval || !isCurrent()) return false;
        } else if (!approval) return false;
      }
      // Snapshot before the optimistic exchange joins the branch: the server keeps
      // only blocks on the new message's own ancestor chain, so retries and edits
      // can send the whole visible branch.
      const turnUIStates = plan.submitTask === "chat" ? collectUIStates?.(visibleMessagesRef.current) : undefined;
      const {
        payloadContent,
        platformModelName,
        clientRunID,
        exchangeKey,
        shouldFollowSubmittedBranch,
        effectiveAttachments,
        resolvedParentPublicID,
        assistantOnlyBranch,
        tempUserPublicID,
        tempAssistantPublicID,
        pendingUserPublicID,
      } = plan;
      let targetConversationScopeKey = plan.targetConversationScopeKey;
      let targetBranchScope = plan.targetBranchScope;
      const wasConversationMode = showConversationLayout || visibleMessageCount > 0;
      const createdAt = new Date().toISOString();
      let terminalResultReceived = false;
      let shouldKeepConversationLayout = false;
      const streamAbortController = new AbortController();
      let targetConversationID = targetID;
      let targetConversation = destination;
      let metadataRefreshInFlight = false;
      let modelRunSequence = 0;

      activeGenerationRunsRef?.current.add(clientRunID);
      if (shouldFollowSubmittedBranch) {
        setShowConversationLayout(true);
      }
      activeStreamsRef.current.set(clientRunID, {
        controller: streamAbortController,
        runID: clientRunID,
        ...targetBranchScope,
        accessToken: null,
        cancelRequested: false,
        cancelSettlementTimer: null,
      });
      if (targetConversationID) {
        onConversationRunStarted?.(clientRunID, targetConversationID);
      }
      syncActiveRuns();
      if (resetComposer) {
        setDraft("");
        transferAttachments(currentAttachments);
        setAttachments([]);
      }
      const composerRevision = resetComposer ? getComposerRevision() : queuedSubmission?.composerRevision;
      startStream(exchangeKey, clientRunID);
      setPendingExchanges((current) => ({
        ...current,
        [exchangeKey]: createInitialPendingExchange(plan, targetConversationID?.trim() || null, createdAt),
      }));
      if (shouldFollowSubmittedBranch) {
        setBranchSelections((prev) => ({
          ...prev,
          ...(assistantOnlyBranch ? {} : { [toBranchKey(resolvedParentPublicID)]: pendingUserPublicID }),
          [pendingUserPublicID]: tempAssistantPublicID,
        }));
      }

      try {
        const token = await resolveAccessToken();
        if (streamAbortController.signal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        if (!token) {
          throw new Error(t("signInRequired"));
        }
        const activeStream = activeStreamsRef.current.get(clientRunID);
        if (activeStream?.controller === streamAbortController) {
          activeStream.accessToken = token;
        }
        let metadataFallbackTitle = "";
        const startMetadataRefresh = (result?: SendMessageResult | null) => {
          if (
            !targetConversationID ||
            metadataRefreshInFlight ||
            !shouldPollGeneratedConversationMetadata(
              targetConversation,
              result,
              autoGenerateLabels,
              metadataFallbackTitle,
              autoGenerateTitle,
            )
          ) {
            return;
          }
          metadataRefreshInFlight = true;
          void refreshGeneratedConversationMetadata(
            token,
            targetConversationID,
            targetConversation,
            autoGenerateLabels,
            metadataFallbackTitle,
            touchByPublicID,
            autoGenerateTitle,
          )
            .catch(() => {
              // Metadata refresh failure does not affect this turn; the next list load will fetch server state.
            })
            .finally(() => {
              metadataRefreshInFlight = false;
            });
        };

        if (!targetConversationID) {
          const created = await prependNewConversation(platformModelName);
          if (streamAbortController.signal.aborted) {
            throw new DOMException("Aborted", "AbortError");
          }
          if (!created?.publicID) {
            throw new Error(t("createConversationFailed"));
          }
          const previousTargetBranchScope = targetBranchScope;
          const previousConversationScopeKey = previousTargetBranchScope.conversationScopeKey;
          targetConversationScopeKey = `conversation:${created.publicID}`;
          targetBranchScope = {
            ...previousTargetBranchScope,
            conversationScopeKey: targetConversationScopeKey,
          };
          targetConversationID = created.publicID;
          targetConversation = created;
          onConversationRunStarted?.(clientRunID, created.publicID);
          const createdActiveStream = activeStreamsRef.current.get(clientRunID);
          if (createdActiveStream) {
            createdActiveStream.conversationScopeKey = targetConversationScopeKey;
          }
          const migratedBranchScopes: BranchScope[] = [
            previousTargetBranchScope,
            ...queuedSubmissionsRef.current
              .filter((item) => item.conversationScopeKey === previousConversationScopeKey)
              .map((item) => item),
          ];
          for (const branchScope of migratedBranchScopes) {
            if (sendQueuedAfterCurrentRef.current.delete(branchScopeID(branchScope))) {
              sendQueuedAfterCurrentRef.current.add(
                branchScopeID({
                  ...branchScope,
                  conversationScopeKey: targetConversationScopeKey,
                }),
              );
            }
          }
          setQueuedSubmissions((current) =>
            current.map((item) =>
              item.conversationScopeKey === previousConversationScopeKey
                ? {
                    ...item,
                    conversationScopeKey: targetConversationScopeKey,
                    conversationPublicID: created.publicID,
                    conversation: created,
                  }
                : item,
            ),
          );
          updatePendingExchange(exchangeKey, (current) => ({
            ...current,
            conversationScopeKey: targetConversationScopeKey,
            conversationPublicID: created.publicID,
          }));
          if (
            branchRunIsVisible(
              previousTargetBranchScope,
              clientRunID,
              conversationScopeKeyRef.current,
              visibleBranchScopePathRef.current,
              visibleMessagesRef.current,
            )
          ) {
            conversationIDRef.current = created.publicID;
            conversationScopeKeyRef.current = targetConversationScopeKey;
            activeConversationRef.current = created;
            // Update the URL without triggering Next.js RSC navigation, which can interrupt an active stream.
            window.history.replaceState(null, "", `/chat?conversation_id=${created.publicID}`);
            onConversationCreated?.(created.publicID);
          }
          syncActiveRuns();
        }
        metadataFallbackTitle = conversationTitleFromFirstUserMessage(payloadContent);
        const optimisticTitle = metadataFallbackTitle;
        if (
          targetConversationID &&
          optimisticTitle &&
          (!targetConversation || isPlaceholderConversationTitle(targetConversation.title))
        ) {
          if (targetConversation) {
            targetConversation = {
              ...targetConversation,
              title: optimisticTitle,
            };
            if (conversationScopeKeyRef.current === targetConversationScopeKey) {
              activeConversationRef.current = targetConversation;
            }
          }
          touchByPublicID(targetConversationID, { title: optimisticTitle });
        }
        modelRunSequence = (nextModelRunSequenceRef.current.get(targetConversationScopeKey) ?? 0) + 1;
        nextModelRunSequenceRef.current.set(targetConversationScopeKey, modelRunSequence);
        const completed = await runStream({
          token,
          conversationID: targetConversationID,
          submitTask: plan.submitTask,
          exchangeKey,
          clientRunID,
          content: payloadContent,
          options: plan.sanitizedOptions,
          effectiveAttachments,
          platformModelName,
          cameraBinding: binding,
          selectedToolIDs: plan.selectedToolIDs,
          selectedSkills: plan.selectedSkills,
          selectedKnowledgeBaseIDs: plan.selectedKnowledgeBaseIDs,
          uiComponentIDs: plan.uiComponentIDs,
          uiStates: turnUIStates,
          htmlVisualPromptEnabled: plan.htmlVisualPromptEnabled,
          parentMessagePublicID: resolvedParentPublicID,
          sourceMessagePublicID: plan.resolvedSourcePublicID,
          branchReason: plan.branchReason,
          assistantOnlyBranch,
          signal: streamAbortController.signal,
          shouldNotify: () => document.visibilityState === "visible" && window.location.pathname.replace(/\/+$/, "") === "/chat" && branchRunIsVisible(
            targetBranchScope,
            clientRunID,
            conversationScopeKeyRef.current,
            visibleBranchScopePathRef.current,
            visibleMessagesRef.current,
          ),
        });

        terminalResultReceived = true;
        const assistantMessageSucceeded = (completed.assistantMessage.status || "success") === "success";
        const completedBranchScope: BranchScope = {
          conversationScopeKey: targetConversationScopeKey,
          branchScopePath: assistantOnlyBranch
            ? [...targetBranchScope.branchScopePath, completed.assistantMessage.publicID]
            : [
                ...targetBranchScope.branchScopePath,
                completed.userMessage.publicID,
                completed.assistantMessage.publicID,
              ],
          branchScopeRunID: clientRunID,
        };
        if (conversationScopeKeyRef.current === targetConversationScopeKey) {
          setBranchSelections((current) =>
            replaceCompletedBranchSelection(
              current,
              {
                parentPublicID: resolvedParentPublicID,
                tempUserPublicID,
                tempAssistantPublicID,
                reuseUserMessage: assistantOnlyBranch,
              },
              completed.userMessage.publicID,
              completed.assistantMessage.publicID,
            ),
          );
        }
        const currentConversation =
          activeConversationRef.current?.publicID === targetConversationID
            ? activeConversationRef.current
            : targetConversation;
        const shouldUpdateConversationModel =
          modelRunSequence > (latestCompletedModelRunSequenceRef.current.get(targetConversationScopeKey) ?? 0);
        if (shouldUpdateConversationModel) {
          latestCompletedModelRunSequenceRef.current.set(targetConversationScopeKey, modelRunSequence);
        }
        const optimisticMessageCount =
          Math.max(
            currentConversation?.messageCount ?? 0,
            optimisticMessageCountsRef.current.get(targetConversationScopeKey) ?? 0,
          ) + (assistantOnlyBranch ? 1 : 2);
        optimisticMessageCountsRef.current.set(targetConversationScopeKey, optimisticMessageCount);
        const conversationPatch: Partial<ConversationDTO> = {
          ...(shouldUpdateConversationModel ? { model: platformModelName, ...(binding ? { cameraMode: binding.id } : {}) } : {}),
          updatedAt: new Date().toISOString(),
          messageCount: optimisticMessageCount,
        };
        const updatedConversation = currentConversation
          ? { ...currentConversation, ...conversationPatch }
          : null;
        if (updatedConversation && conversationScopeKeyRef.current === targetConversationScopeKey) {
          activeConversationRef.current = updatedConversation;
        }
        if (sendQueuedAfterCurrentRef.current.delete(branchScopeID(targetBranchScope))) {
          sendQueuedAfterCurrentRef.current.add(branchScopeID(completedBranchScope));
        }
        setQueuedSubmissions((current) => {
          if (!current.some((item) => item.conversationScopeKey === targetConversationScopeKey)) {
            return current;
          }
          return current.map((item) => {
            if (item.conversationScopeKey !== targetConversationScopeKey) {
              return item;
            }
            const sameBranch = branchScopesEqual(item, targetBranchScope);
            const isDirectChild = item.parentRunID === clientRunID;
            return {
              ...item,
              ...(updatedConversation ? { conversation: updatedConversation } : {}),
              ...(sameBranch
                ? {
                    branchScopePath: completedBranchScope.branchScopePath,
                    branchScopeRunID: completedBranchScope.branchScopeRunID,
                  }
                : {}),
              ...(isDirectChild
                ? {
                    parentRunID: null,
                    parentMessagePublicID: completed.assistantMessage.publicID,
                  }
                : {}),
            };
          });
        });
        if (conversationScopeKeyRef.current !== targetConversationScopeKey) {
          setPendingExchanges((current) => {
            if (!current[exchangeKey]) {
              return current;
            }
            const next = { ...current };
            delete next[exchangeKey];
            return next;
          });
        }
        touchByPublicID(targetConversationID, conversationPatch);
        if (assistantMessageSucceeded || completed.metadataRefreshHint?.trim() === "pending") {
          startMetadataRefresh(completed);
        }
        releaseAttachments(currentAttachments);
        if (assistantMessageSucceeded) {
          notifyResponseCompletion({
            content: completed.assistantMessage.content,
            conversationPublicID: targetConversationID,
            conversationTitle: targetConversation?.title,
          });
        }
        if (conversationScopeKeyRef.current === targetConversationScopeKey) {
          reload();
        }
      } catch (error) {
        flushStreamTextNow(exchangeKey);
        flushUpstreamThinkNow(exchangeKey);
        resetStreamBuffer(exchangeKey);
        if (streamAbortController.signal.aborted) {
          shouldKeepConversationLayout = true;
          releaseAttachments(currentAttachments);
          updatePendingExchange(exchangeKey, (current) => abortPendingExchange(current, clientRunID));
          return false;
        }
        if (error instanceof ApiError && error.errorCode === "content_moderation.blocked") {
          // UI already updated via onModerationBlocked; settle as a soft block with retry.
          shouldKeepConversationLayout = true;
          terminalResultReceived = true;
          releaseAttachments(currentAttachments);
          if (conversationScopeKeyRef.current === targetConversationScopeKey) {
            reload();
          }
          return false;
        }
        if (error instanceof SubmissionRecoveryError) {
          shouldKeepConversationLayout = true;
          releaseAttachments(currentAttachments);
          const unconfirmed = error.recovery.kind === "unconfirmed";
          updatePendingExchange(exchangeKey, (current) => detachPendingExchange(
            current,
            t("recoveryPending"),
            unconfirmed ? { title: t("recoveryUnconfirmed"), message: t("recoveryUnconfirmedDescription") } : undefined,
          ));
          if (conversationScopeKeyRef.current === targetConversationScopeKey) reload();
          return false;
        }
        // Rejections and explicit server failures are terminal; only transport
        // uncertainty above belongs to the detached reconciliation lifecycle.
        terminalResultReceived = true;
        const requote = Boolean(binding && error instanceof ApiError && error.errorCode === "camera.explanation_mode_unavailable");
        if (requote && targetConversationID) onCameraQuoteRejected?.(targetConversationID);
        const errorMessage = requote ? t("cameraQuoteChanged") : resolveErrorReason(error, t("retryLater"));
        const errorDetails = resolveErrorDetails(error);
        const errorSummary = requote ? errorMessage : resolveErrorSummary(error, t("retryLater"));
        shouldKeepConversationLayout = true;
        const runVisible = branchRunIsVisible(
          targetBranchScope,
          clientRunID,
          conversationScopeKeyRef.current,
          visibleBranchScopePathRef.current,
          visibleMessagesRef.current,
        );
        const restored = composerRevision !== undefined && (restoreDraftOnFailure || requote) && runVisible
          && restoreSubmittedDraft(composerRevision, originalDraft ?? queuedSubmission?.originalDraft ?? content, currentAttachments, targetConversationID);
        if (!restored) releaseAttachments(currentAttachments);
        updatePendingExchange(exchangeKey, (current) =>
          failPendingExchange(current, {
            clientRunID,
            title: t("generationInterrupted"),
            errorMessage,
            errorId: resolveGenerationErrorId(error),
            errorDetails,
          }),
        );
        const inputLimits = getInputLimitReasons(error);
        if (inputLimits.length > 0) {
          if (runVisible) onInputLimit(inputLimits);
        } else if (runVisible && document.visibilityState === "visible" && window.location.pathname.replace(/\/+$/, "") === "/chat") {
          toast.error(t("sendFailed"), { description: errorSummary });
        }
        if (targetConversationID) {
          const failedConversationID = targetConversationID;
          void resolveAccessToken()
            .then((latestToken) =>
              latestToken ? getConversation(latestToken, failedConversationID) : null,
            )
            .then((latestConversation) => {
              if (latestConversation) {
                touchByPublicID(failedConversationID, latestConversation);
              }
            })
            .catch(() => {
              // The next conversation list load will reconcile a failed refresh.
            });
        }
        if (targetConversationID && conversationScopeKeyRef.current === targetConversationScopeKey) {
          reload();
        }
        return false;
      } finally {
        const activeStream = activeStreamsRef.current.get(clientRunID);
        if (activeStream?.controller === streamAbortController) {
          clearCancelSettlementTimer(activeStream);
          activeStreamsRef.current.delete(clientRunID);
        }
        activeGenerationRunsRef?.current.delete(clientRunID);
        if (terminalResultReceived) {
          // Completed results and explicit rejections settle locally even if
          // a final SSE callback was missed. Uncertain transport stays detached.
          onConversationRunFinished?.(clientRunID);
        } else {
          onConversationRunDetached?.(clientRunID);
        }
        if (
          branchRunIsVisible(
            targetBranchScope,
            clientRunID,
            conversationScopeKeyRef.current,
            visibleBranchScopePathRef.current,
            visibleMessagesRef.current,
          ) &&
          !terminalResultReceived &&
          !wasConversationMode &&
          !shouldKeepConversationLayout
        ) {
          setShowConversationLayout(false);
        }
        syncActiveRuns();
      }
      return true;
    },
    [
      activeGenerationRunsRef,
      autoGenerateLabels,
      autoGenerateTitle,
      cameraBinding,
      collectUIStates,
      combinedMessages,
      confirmModelSwitch,
      flushStreamTextNow,
      flushUpstreamThinkNow,
      htmlVisualPromptEnabled,
      getComposerRevision,
      restoreSubmittedDraft,
      onInputLimit,
      modelOptions,
      onConversationCreated,
      onCameraQuoteRejected,
      onConversationRunDetached,
      onConversationRunFinished,
      onConversationRunStarted,
      options,
      prependNewConversation,
      releaseAttachments,
      reload,
      resetStreamBuffer,
      restoreDraftOnFailure,
      runStream,
      selectedKnowledgeBaseIDs,
      uiComponentIDs,
      selectedPlatformModelName,
      selectedSkills,
      selectedToolIDs,
      sendQueuedAfterCurrentRef,
      setAttachments,
      setBranchSelections,
      setDraft,
      setPendingExchanges,
      setQueuedSubmissions,
      setShowConversationLayout,
      showConversationLayout,
      startStream,
      syncActiveRuns,
      t,
      touchByPublicID,
      transferAttachments,
      updatePendingExchange,
      uploading,
      visibleMessageCount,
      queuedSubmissionsRef,
    ],
  );

  const enqueueSubmission = React.useCallback(async (draftOverride?: string) => {
    const originalDraft = draftOverride ?? draft;
    const content = originalDraft.trim();
    const currentAttachments = attachments.slice();
    if ((!content && currentAttachments.length === 0) || uploading) {
      return false;
    }
    const targetConversationScopeKey = conversationScopeKeyRef.current;
    const targetConversationPublicID = conversationIDRef.current;
    const targetConversation = activeConversationRef.current;
    if ((targetConversation?.cameraMode || cameraBinding) && cameraBinding?.conversationID !== targetConversationPublicID) {
      toast.error(t("selectCameraMode"));
      return false;
    }
    const getQueueTarget = () => {
      const visibleMessages = visibleMessagesRef.current;
      const leaf = visibleMessages.at(-1);
      const currentBranchScopePath = visibleBranchScopePathRef.current;
      const visibleRunID = leaf?.runID?.trim() || "";
      const visibleRunPending = Boolean(visibleRunID &&
        (leaf?.isPending || leaf?.isStreaming || leaf?.status?.trim().toLowerCase() === "pending"));
      const visibleActive = findVisibleActiveStreamByRunID(
        activeStreamsRef.current,
        visibleRunID,
        targetConversationScopeKey,
        currentBranchScopePath,
        visibleMessages,
      ) ?? findLastVisibleActiveStream(
        activeStreamsRef.current,
        targetConversationScopeKey,
        currentBranchScopePath,
        visibleMessages,
      );
      const parentMessagePublicID = resolvePersistedPublicID(leaf?.publicID) ??
        resolveDefaultSubmissionParentMessage(visibleMessages)?.publicID ?? null;
      const parentRunID = visibleRunPending ? visibleRunID : visibleActive?.runID;
      const scope: BranchScope | null = parentRunID ? {
        conversationScopeKey: targetConversationScopeKey,
        branchScopePath: (visibleActive?.branchScopePath ?? currentBranchScopePath).slice(),
        branchScopeRunID: visibleActive?.branchScopeRunID ?? parentRunID,
      } : null;
      return { scope, parentRunID, parentMessagePublicID };
    };
    let target = getQueueTarget();
    const selectedModel = modelOptions.find((item) => item.platformModelName === selectedPlatformModelName) ?? null;
    const decision = resolveChatSubmitDecision(selectedModel, currentAttachments, options);
    if (target.scope && confirmModelSwitch && !cameraBinding && decision.task === "chat" && !decision.blockedReason) {
      const scope = target.scope;
      const pendingReply = combinedMessagesRef.current.find(
        (message) => message.role === "assistant" && message.runID === target.parentRunID,
      );
      const previousQueuedSubmission = queuedSubmissionsRef.current.findLast((item) => branchScopesEqual(item, scope));
      const revision = getComposerRevision();
      const parentPublicID = target.parentMessagePublicID;
      const isCurrentScope = captureMessageActionScope(() => conversationScopeKeyRef.current, readSessionID);
      const isCurrent = () => isCurrentScope() && revision === getComposerRevision();
      const approval = confirmModelSwitch({
        model: selectedPlatformModelName,
        historyModel: previousQueuedSubmission?.platformModelName || pendingReply?.platformModelName ||
          (() => createChatMessageAncestry(combinedMessagesRef.current, targetConversationPublicID, isCurrent).historyModel(parentPublicID, false)),
        isCurrent,
        draft: { text: originalDraft, attachments: currentAttachments },
      });
      if (typeof approval !== "boolean") {
        if (!await approval || targetConversationScopeKey !== conversationScopeKeyRef.current ||
          revision !== getComposerRevision()) return false;
        const parent = visibleMessagesRef.current.find(
          (message) => message.role === "assistant" && message.runID === target.parentRunID,
        );
        const nextTarget = getQueueTarget();
        if (nextTarget.parentRunID !== target.parentRunID && (!parent || isFailedBranchParentStatus(parent.status))) return false;
        target = nextTarget;
      } else if (!approval) return false;
    }
    const { scope: targetBranchScope, parentMessagePublicID, parentRunID } = target;
    if (!targetBranchScope) {
      return submitMessage({ content, originalDraft, currentAttachments, resetComposer: true, parentMessagePublicID, branchReason: "default" });
    }
    const clientRunID = createClientRunID();
    setDraft("");
    transferAttachments(currentAttachments);
    setAttachments([]);
    const composerRevision = getComposerRevision();
    setQueuedSubmissions((current) => {
      const previousQueuedSubmission = current
        .filter((item) => branchScopesEqual(item, targetBranchScope))
        .at(-1);
      return [
        ...current,
        {
          id: clientRunID.replace("run_", "queue_"),
          clientRunID,
          parentRunID:
            previousQueuedSubmission?.clientRunID ??
            parentRunID ??
            null,
          ...targetBranchScope,
          conversationPublicID: targetConversationPublicID,
          conversation: targetConversation,
          parentMessagePublicID,
          content,
          composerRevision,
          originalDraft,
          attachments: currentAttachments,
          platformModelName: selectedPlatformModelName,
          cameraBinding,
          options: cameraBinding ? {} : sanitizeConversationOptions(options),
          selectedToolIDs: selectedToolIDs.slice(),
          selectedSkills: selectedSkills.slice(),
          selectedKnowledgeBaseIDs: selectedKnowledgeBaseIDs.slice(),
          uiComponentIDs: uiComponentIDs.slice(),
          htmlVisualPromptEnabled,
        },
      ];
    });
    return true;
  }, [
    attachments,
    cameraBinding,
    confirmModelSwitch,
    draft,
    getComposerRevision,
    htmlVisualPromptEnabled,
    modelOptions,
    options,
    queuedSubmissionsRef,
    selectedPlatformModelName,
    selectedSkills,
    selectedKnowledgeBaseIDs,
    uiComponentIDs,
    selectedToolIDs,
    setAttachments,
    setDraft,
    submitMessage,
    transferAttachments,
    t,
    uploading,
    setQueuedSubmissions,
  ]);

  const onStopMessage = useChatStopMessage({
    activeStreamsRef,
    currentLeafMessage,
    conversationScopeKeyRef,
    visibleBranchScopePathRef,
    visibleMessagesRef,
    reload,
  });

  const onSendMessage = React.useCallback(async (draftOverride?: string) => {
    if (sending || resumeGenerationActive) {
      await enqueueSubmission(draftOverride);
      return;
    }
    const originalDraft = draftOverride ?? draft;
    const content = originalDraft.trim();
    const parentMessagePublicID =
      resolvePersistedPublicID(currentLeafMessage?.publicID) ??
      resolveDefaultSubmissionParentMessage(visibleMessages)?.publicID ??
      null;
    await submitMessage({
      content,
      currentAttachments: attachments,
      resetComposer: true,
      originalDraft,
      parentMessagePublicID,
      branchReason: "default",
    });
  }, [attachments, currentLeafMessage?.publicID, draft, enqueueSubmission, resumeGenerationActive, sending, submitMessage, visibleMessages]);

  // Sends text that did not come from the composer (an interactive block's
  // `ask` button) as the next turn of the visible branch. The draft and its
  // attachments stay as they are. Nothing is queued: while a reply is still
  // running the button is disabled, and a stale click is ignored.
  const onSendText = React.useCallback(
    async (text: string) => {
      const content = text.trim();
      if (!content || sending || resumeGenerationActive) {
        return false;
      }
      const parentMessagePublicID =
        resolvePersistedPublicID(currentLeafMessage?.publicID) ??
        resolveDefaultSubmissionParentMessage(visibleMessages)?.publicID ??
        null;
      return submitMessage({
        content,
        currentAttachments: [],
        resetComposer: false,
        parentMessagePublicID,
        branchReason: "default",
      });
    },
    [currentLeafMessage?.publicID, resumeGenerationActive, sending, submitMessage, visibleMessages],
  );

  useChatQueueDispatch({
    queuedSubmissions,
    setQueuedSubmissions,
    sendQueuedAfterCurrentRef,
    dispatchingQueuedSubmissionIDsRef,
    settledQueuedSubmissionIDsRef,
    activeStreamsRef,
    getPendingExchanges,
    pendingExchanges,
    combinedMessages,
    visibleMessages,
    visibleBranchScopePath,
    conversationScopeKey,
    currentLeafMessage,
    getHiddenParentRunStatus,
    hiddenParentRunStatusRevision,
    resumeGenerationActive,
    activeGenerationRunsRevision,
    releaseAttachments,
    submitMessage,
  });

  const {
    onRetryUserMessage,
    onRetryAssistantMessage,
    onContinueAssistantMessage,
    onEditUserMessage,
    onEditAssistantMessage,
    onForkMessage,
    onDeleteMessage,
    onCycleMessageBranch,
  } = useChatMessageActions({
    submitMessage,
    combinedMessages,
    replaceMessage,
    onConversationForked,
    conversationIDRef,
    setBranchSelections,
    reload,
  });

  return {
    onCycleMessageBranch,
    onEditAssistantMessage,
    onEditUserMessage,
    onContinueAssistantMessage,
    onForkMessage,
    onDeleteMessage,
    onRetryAssistantMessage,
    onRetryUserMessage,
    onSendMessage,
    onSendText,
    onStopMessage,
    onDeleteQueuedMessage,
    onEditQueuedMessage,
    onGuideQueuedMessage,
    queuedMessages: queuedSubmissions
      .filter(
        (item) =>
          branchScopeIsVisible(item, conversationScopeKey, visibleMessages),
      )
      .map((item) => ({
        id: item.id,
        content: item.content,
        attachmentCount: item.attachments.length,
      })),
    sending,
  };
}
