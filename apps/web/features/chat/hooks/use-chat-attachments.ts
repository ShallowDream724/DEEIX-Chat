"use client";

import { useFormatter, useTranslations } from "next-intl";
import * as React from "react";
import { toast } from "sonner";
import type {
  PendingAttachment,
  UploadingAttachment,
} from "@/features/chat/types/chat-runtime";
import { useChatNativeReadiness } from "@/features/chat/hooks/use-chat-native-readiness";
import {
  inferUploadCategory,
  resolveUploadPolicyRejection,
} from "@/features/chat/utils/attachments";
import { captureScreenshotFile } from "@/features/chat/utils/browser-media";
import { resolveMaxFilesPerMessage } from "@/features/chat/utils/chat-runtime";
import { useLocalizedErrorMessage } from "@/i18n/use-localized-error";
import {
  getChatFilePolicy,
} from "@/shared/api/file";
import type { ChatFilePolicyDTO, FileProcessingStatusDTO } from "@/shared/api/file-types";
import { resolveAccessToken } from "@/shared/auth/resolve-access-token";
import { useOptionalAuthSession } from "@/shared/auth/auth-session-context";
import { readSessionID } from "@/shared/auth/session";
import {
  type FileStatusPollingResult,
  detectImageUploadCandidate,
  isFileProcessing,
  useFileProcessingStatusPolling,
  uploadPreparedFile,
  prepareLocalImageFile,
  thumbnailScopeForUser,
} from "@/entities/file";
import { firstSettledFailureReason, runSettledItemsWithConcurrency } from "@/shared/lib/bulk-action";
import { createSecureUUID } from "@/shared/lib/secure-id";

function revokeAttachmentPreview(item: PendingAttachment) {
  if (item.previewURL) {
    URL.revokeObjectURL(item.previewURL);
  }
}

export function useChatAttachments({
  conversationKey,
  conversationID,
  model,
  parentMessagePublicID,
  selectedToolIDs,
  attachments,
  setAttachments,
  updateAttachmentStatuses,
  appendAttachmentsForKey,
  temporary = false,
}: {
  conversationKey: string;
  conversationID?: string | null;
  model: string;
  parentMessagePublicID?: string | null;
  selectedToolIDs: number[];
  attachments: PendingAttachment[];
  setAttachments: React.Dispatch<React.SetStateAction<PendingAttachment[]>>;
  updateAttachmentStatuses: React.Dispatch<React.SetStateAction<PendingAttachment[]>>;
  appendAttachmentsForKey: (conversationKey: string, items: PendingAttachment[]) => void;
  temporary?: boolean;
}) {
  const t = useTranslations("chat.attachments");
  const format = useFormatter();
  const resolveErrorMessage = useLocalizedErrorMessage();
  const authSession = useOptionalAuthSession();
  const thumbnailScope = authSession?.user ? thumbnailScopeForUser(authSession.user.id) : undefined;
  const [uploadingByKey, setUploadingByKey] = React.useState<Record<string, UploadingAttachment[]>>({});
  const [chatFilePolicy, setChatFilePolicy] = React.useState<ChatFilePolicyDTO | null>(null);
  const attachmentsRef = React.useRef<PendingAttachment[]>(attachments);
  const previousAttachmentsRef = React.useRef<PendingAttachment[]>(attachments);
  const transferredPreviewURLsRef = React.useRef(new Set<string>());
  const uploadControllersRef = React.useRef(new Set<AbortController>());
  const activeUploadKeysRef = React.useRef(new Set<string>());
  const mountedRef = React.useRef(true);
  const currentConversationKeyRef = React.useRef(conversationKey);
  const nativeUploadScopeKey = model && !temporary ? JSON.stringify([conversationKey, model, authSession?.user?.id]) : "";
  const nativeUploadScopeRef = React.useRef<{ key: string; batches: string[][] }>({ key: nativeUploadScopeKey, batches: [] });
  const uploadingAttachments = uploadingByKey[conversationKey] ?? [];
  const uploading = uploadingAttachments.length > 0;
  const {
    eligibleFileIDs: nativeEligibleFileIDs,
    badgeFileIDs: nativeBadgeFileIDs,
    files: nativeReadinessFiles,
    issues: nativeInputIssues,
    pending: nativeReadinessPending,
    unavailable: nativeReadinessUnavailable,
    maxFilesPerMessage: channelMaxFiles,
  } = useChatNativeReadiness({
    attachments,
    model,
    conversationKey,
    conversationID,
    parentMessagePublicID,
    selectedToolIDs,
    temporary,
  });
  const maxFilesPerMessage = channelMaxFiles ?? chatFilePolicy?.maxMessageFiles ?? resolveMaxFilesPerMessage();
  const processingFileIDs = React.useMemo(
    () => attachments
      .filter(isFileProcessing)
      .map((item) => item.fileID),
    [attachments],
  );

  const onProcessingResult = React.useCallback(({
    statuses,
    missingFileIDs,
  }: FileStatusPollingResult<FileProcessingStatusDTO>) => {
    const statusesByID = new Map(statuses.map((status) => [status.fileID, status]));
    const missingFileIDSet = new Set(missingFileIDs);
    updateAttachmentStatuses((current) => {
      let changed = false;
      const next: PendingAttachment[] = [];
      for (const item of current) {
        if (missingFileIDSet.has(item.fileID)) {
          changed = true;
          next.push({
            ...item,
            processingStatus: "failed",
            processingReady: false,
            processingErrorCode: "file.not_found",
            embedStatus: undefined,
          });
          continue;
        }
        const status = statusesByID.get(item.fileID);
        if (!status) {
          next.push(item);
          continue;
        }
        if (
          item.detectedMime === status.detectedMIME &&
          item.fileCategory === status.fileCategory &&
          item.processingStatus === status.processingStatus &&
          item.processingReady === status.processingReady &&
          item.processingErrorCode === status.errorCode &&
          item.processingErrorMessage === status.errorMessage &&
          item.extractStatus === status.extractStatus &&
          item.embedStatus === status.embedStatus &&
          item.ragReady === status.ragReady &&
          item.ragReason === status.ragReason &&
          item.ocrUsed === status.ocrUsed
        ) {
          next.push(item);
          continue;
        }
        changed = true;
        next.push({
          ...item,
          detectedMime: status.detectedMIME,
          fileCategory: status.fileCategory,
          processingStatus: status.processingStatus,
          processingReady: status.processingReady,
          processingErrorCode: status.errorCode,
          processingErrorMessage: status.errorMessage,
          extractStatus: status.extractStatus,
          embedStatus: status.embedStatus,
          ragReady: status.ragReady,
          ragReason: status.ragReason,
          ocrUsed: status.ocrUsed,
        });
      }
      return changed ? next : current;
    });
  }, [updateAttachmentStatuses]);

  useFileProcessingStatusPolling({
    fileIDs: processingFileIDs,
    intervalMs: 1500,
    onResult: onProcessingResult,
  });

  React.useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const token = await resolveAccessToken();
        if (!token || controller.signal.aborted) {
          return;
        }
        const policy = await getChatFilePolicy(token, controller.signal);
        if (controller.signal.aborted) {
          return;
        }
        setChatFilePolicy(policy);
      } catch {
        // Keep fallback value.
      }
    })();
    return () => controller.abort();
  }, []);

  React.useLayoutEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  React.useLayoutEffect(() => {
    currentConversationKeyRef.current = conversationKey;
  }, [conversationKey]);

  React.useLayoutEffect(() => {
    if (nativeUploadScopeRef.current.key !== nativeUploadScopeKey) {
      nativeUploadScopeRef.current = { key: nativeUploadScopeKey, batches: [] };
    }
  }, [nativeUploadScopeKey]);

  React.useEffect(() => {
    const scope = nativeUploadScopeRef.current;
    if (scope.batches.length === 0) return;
    const attachedIDs = new Set(attachments.map((item) => item.fileID));
    const batches = scope.batches.map((batch) => batch.filter((id) => attachedIDs.has(id))).filter((batch) => batch.length > 0);
    if (!nativeReadinessFiles && !nativeReadinessUnavailable) {
      scope.batches = batches;
      return;
    }
    scope.batches = [];
    if (!nativeReadinessFiles) return;

    const filesByID = new Map(nativeReadinessFiles.map((file) => [file.fileID, file]));
    for (const batch of batches) {
      const unsupported = new Set<string>();
      const partiallySupported = new Set<string>();
      const parsed = new Set<string>();
      const media = new Set<string>();
      for (const id of batch) {
        const file = filesByID.get(id);
        if (!file?.nativeSupport || !file.nativeFileType) continue;
        const label = t(`nativeSupport.types.${file.nativeFileType}`);
        (file.nativeSupport === "none" ? unsupported : partiallySupported).add(label);
        (file.nativeFileType === "audio" || file.nativeFileType === "video" ? media : parsed).add(label);
      }
      const mixed = unsupported.size > 0 && partiallySupported.size > 0;
      if (unsupported.size === 0 && partiallySupported.size === 0) continue;
      const title = mixed ? t("nativeSupport.mixed") : unsupported.size > 0
        ? t("nativeSupport.none", { types: format.list([...unsupported]) })
        : t("nativeSupport.partial", { types: format.list([...partiallySupported]) });
      const description = [];
      if (mixed) {
        description.push(t("nativeSupport.mixedNone", { types: format.list([...unsupported]) }));
        description.push(t("nativeSupport.mixedPartial", { types: format.list([...partiallySupported]) }));
      }
      if (parsed.size > 0) description.push(t("nativeSupport.parsedFallback", { types: format.list([...parsed]) }));
      if (media.size > 0) description.push(t("nativeSupport.mediaRequiresSupport", { types: format.list([...media]) }));
      toast.warning(title, { description: description.join(" ") });
    }
  }, [attachments, format, nativeReadinessFiles, nativeReadinessUnavailable, t]);

  React.useEffect(() => {
    const previous = previousAttachmentsRef.current;
    const currentPreviewURLs = new Map(attachments.map((item) => [item.fileID, item.previewURL]));
    for (const item of previous) {
      if (!item.previewURL || currentPreviewURLs.get(item.fileID) === item.previewURL) {
        continue;
      }
      if (!transferredPreviewURLsRef.current.has(item.previewURL)) {
        revokeAttachmentPreview(item);
      }
    }
    for (const previewURL of currentPreviewURLs.values()) {
      if (previewURL) {
        transferredPreviewURLsRef.current.delete(previewURL);
      }
    }
    previousAttachmentsRef.current = attachments;
  }, [attachments]);

  const transferAttachments = React.useCallback((items: PendingAttachment[]) => {
    for (const item of items) {
      if (item.previewURL) {
        transferredPreviewURLsRef.current.add(item.previewURL);
      }
    }
  }, []);

  const releaseAttachments = React.useCallback((items: PendingAttachment[]) => {
    for (const item of items) {
      if (item.previewURL) {
        transferredPreviewURLsRef.current.delete(item.previewURL);
      }
      revokeAttachmentPreview(item);
    }
  }, []);

  const onRemoveAttachment = React.useCallback((fileID: string) => {
    setAttachments((current) => current.filter((item) => item.fileID !== fileID));
  }, [setAttachments]);

  // Successful files include existing attachments, so replacing A with an
  // already attached B can remove A without appending B a second time.
  const onUploadFiles = React.useCallback(
    async (files: File[]): Promise<PendingAttachment[]> => {
      if (files.length === 0 || activeUploadKeysRef.current.has(conversationKey)) {
        return [];
      }
      const targetConversationKey = conversationKey;
      const nativeUploadScope = nativeUploadScopeRef.current;
      activeUploadKeysRef.current.add(targetConversationKey);
      const controller = new AbortController();
      const uploadSessionID = readSessionID();
      uploadControllersRef.current.add(controller);
      let placeholders: UploadingAttachment[] = [];
      const policyLabels = {
        mimeNotAllowed: t("policy.mimeNotAllowed"),
        fullContextLimitExceeded: (limit: string) => t("policy.fullContextLimitExceeded", { limit }),
        sizeLimitExceeded: (limit: string) => t("policy.sizeLimitExceeded", { limit }),
      };
      try {
        const candidates = await runSettledItemsWithConcurrency({
          items: files,
          concurrency: 4,
          signal: controller.signal,
          runItem: (file) => detectImageUploadCandidate(file, controller.signal),
        });
        if (controller.signal.aborted || !mountedRef.current || readSessionID() !== uploadSessionID) return [];
        const policyAcceptedFiles = candidates.flatMap((candidate) => {
          if (candidate.status === "rejected") throw candidate.reason;
          const { item: file, value: imageCandidate } = candidate;
          // Images are validated against the policy using the prepared output.
          const rejection = imageCandidate ? null : resolveUploadPolicyRejection(file, chatFilePolicy, policyLabels);
          if (rejection) {
            toast.error(t("policyRejected"), {
              description: t("fileRejected", { name: file.name, reason: rejection }),
            });
            return [];
          }
          return [{ file, imageCandidate }];
        });
        if (policyAcceptedFiles.length === 0) return [];

        const batchPrefix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        placeholders = policyAcceptedFiles.map(({ file }, index) => ({
          tempID: `${batchPrefix}-${index}`,
          fileName: file.name,
          sizeBytes: file.size,
        }));
        setUploadingByKey((prev) => ({
          ...prev,
          [targetConversationKey]: [...(prev[targetConversationKey] ?? []), ...placeholders],
        }));

        const token = await resolveAccessToken();
        if (controller.signal.aborted || !mountedRef.current) {
          return [];
        }
        if (!token) {
          toast.error(t("uploadFailed"), { description: t("uploadSignInRequired") });
          return [];
        }

        const policy = chatFilePolicy ?? await getChatFilePolicy(token, controller.signal);
        const results = await runSettledItemsWithConcurrency({
          items: policyAcceptedFiles,
          // CPU work has its own two-worker/memory governor. Network waits
          // should not hold those workers idle while more files await prep.
          concurrency: 4,
          signal: controller.signal,
          runItem: async ({ file: sourceFile, imageCandidate }): Promise<{ attachment: PendingAttachment; reused: boolean }> => {
            if (temporary) {
              const prepared = imageCandidate
                ? await prepareLocalImageFile(sourceFile, { policy, signal: controller.signal, scope: thumbnailScope })
                : { file: sourceFile, assetID: undefined, contentVersion: undefined };
              const file = prepared.file;
              const rejection = resolveUploadPolicyRejection(file, policy, policyLabels);
              if (rejection) throw new Error(rejection);
              const category = inferUploadCategory(file);
              return { reused: false, attachment: {
                fileID: `temporary_${createSecureUUID()}`,
                assetID: prepared.assetID,
                contentVersion: prepared.contentVersion,
                fileName: file.name,
                mimeType: file.type || "application/octet-stream",
                detectedMime: file.type || "application/octet-stream",
                fileCategory: category,
                sizeBytes: file.size,
                previewURL: category === "image" ? URL.createObjectURL(file) : undefined,
                processingStatus: "ready", processingReady: true, extractStatus: "none", embedStatus: "none",
                ragReady: false, ragOptOut: false, localFile: file,
              } };
            }
            const result = await uploadPreparedFile(token, sourceFile, {
              purpose: "conversation_attachment", signal: controller.signal, policy, scope: thumbnailScope, imageCandidate: imageCandidate || undefined,
            });
            return { reused: Boolean(result.reused), attachment: {
              fileID: result.file.fileID,
              assetID: result.assetID,
              contentVersion: result.contentVersion,
              fileName: result.file.fileName,
              mimeType: result.file.mimeType,
              detectedMime: result.file.detectedMIME,
              fileCategory: result.file.fileCategory,
              sizeBytes: result.file.sizeBytes,
              previewURL: result.preparedFile?.type.startsWith("image/") ? URL.createObjectURL(result.preparedFile) : undefined,
              processingStatus: result.file.processingStatus,
              processingReady: result.file.processingReady,
              processingErrorCode: result.file.processingErrorCode,
              processingErrorMessage: result.file.processingErrorMessage,
              extractStatus: result.file.extractStatus,
              embedStatus: result.file.embedStatus,
              ragReady: false, ragReason: "", ocrUsed: false, ragOptOut: result.file.ragOptOut,
            } };
          },
        });
        if (controller.signal.aborted || !mountedRef.current || readSessionID() !== uploadSessionID) {
          for (const result of results) {
            if (result.status === "fulfilled") revokeAttachmentPreview(result.value.attachment);
          }
          return [];
        }
        const reusedCount = results.filter((result) => result.status === "fulfilled" && result.value.reused).length;

        const uploaded = results.flatMap((result) => result.status === "fulfilled" ? [result.value.attachment] : []);
        let accepted: PendingAttachment[] = [];
        if (uploaded.length > 0) {
          const existingIDs = new Set(
            currentConversationKeyRef.current === targetConversationKey
              ? attachmentsRef.current.map((item) => item.fileID)
              : [],
          );
          accepted = uploaded.filter((item) => {
            if (existingIDs.has(item.fileID)) {
              revokeAttachmentPreview(item);
              return false;
            }
            existingIDs.add(item.fileID);
            return true;
          });
          if (nativeUploadScopeKey && nativeUploadScope.key === nativeUploadScopeKey && nativeUploadScopeRef.current === nativeUploadScope && accepted.length > 0) {
            nativeUploadScope.batches.push(accepted.map((item) => item.fileID));
          }
          appendAttachmentsForKey(targetConversationKey, accepted);
          if (currentConversationKeyRef.current !== targetConversationKey) {
            releaseAttachments(accepted);
            accepted = accepted.map((item) => ({ ...item, previewURL: undefined }));
          }
        }
        if (reusedCount > 0) {
          toast.success(t("duplicateReused"));
        }
        if (uploaded.length < policyAcceptedFiles.length) {
          const failure = firstSettledFailureReason(results);
          const description = resolveErrorMessage(failure, t("retryFailedFiles"));
          toast.error(uploaded.length === 0 ? t("uploadFailed") : t("partialUploadFailed"), { description });
        }
        const delivered = new Map(accepted.map((item) => [item.fileID, item]));
        if (currentConversationKeyRef.current === targetConversationKey) {
          for (const item of attachmentsRef.current) delivered.set(item.fileID, item);
        }
        return [...new Map(uploaded.map((item) => [item.fileID, delivered.get(item.fileID) ?? { ...item, previewURL: undefined }])).values()];
      } catch (error) {
        if (!controller.signal.aborted && mountedRef.current) {
          const description = resolveErrorMessage(error, t("retryLater"));
          toast.error(t("uploadFailed"), { description });
        }
        return [];
      } finally {
        activeUploadKeysRef.current.delete(targetConversationKey);
        uploadControllersRef.current.delete(controller);
        if (mountedRef.current && placeholders.length > 0) {
          setUploadingByKey((prev) => {
            const tempIDs = new Set(placeholders.map((item) => item.tempID));
            const nextItems = (prev[targetConversationKey] ?? []).filter((item) => !tempIDs.has(item.tempID));
            if (nextItems.length === 0) {
              const { [targetConversationKey]: _removed, ...rest } = prev;
              return rest;
            }
            return {
              ...prev,
              [targetConversationKey]: nextItems,
            };
          });
        }
      }
    },
    [
      appendAttachmentsForKey,
      chatFilePolicy,
      conversationKey,
      nativeUploadScopeKey,
      releaseAttachments,
      resolveErrorMessage,
      t,
      temporary,
      thumbnailScope,
    ],
  );

  const onCaptureScreenshot = React.useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
      toast.error(t("screenshotUnsupported"));
      return;
    }

    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      const screenshot = await captureScreenshotFile(stream);
      await onUploadFiles([screenshot]);
    } catch {
      toast.error(t("screenshotFailed"), { description: t("retry") });
    } finally {
      stream?.getTracks().forEach((track) => {
        track.stop();
      });
    }
  }, [onUploadFiles, t]);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const controller of uploadControllersRef.current) {
        controller.abort();
      }
      uploadControllersRef.current.clear();
      const previewURLs = new Set(transferredPreviewURLsRef.current);
      for (const item of attachmentsRef.current) {
        if (item.previewURL) {
          previewURLs.add(item.previewURL);
        }
      }
      for (const previewURL of previewURLs) {
        URL.revokeObjectURL(previewURL);
      }
      transferredPreviewURLsRef.current.clear();
    };
  }, []);

  return {
    attachments,
    uploading,
    uploadingAttachments,
    nativeEligibleFileIDs,
    nativeBadgeFileIDs,
    nativeInputIssues,
    nativeReadinessPending,
    channelMaxFiles,
    maxTemporaryAttachments: chatFilePolicy?.temporaryChatMaxAttachments,
    maxFilesPerMessage,
    fileMode: temporary ? "full_context" : (chatFilePolicy?.fileMode ?? "auto"),
    ragAvailable: chatFilePolicy?.ragAvailable ?? null,
    ragAvailabilityReason: chatFilePolicy?.ragAvailabilityReason ?? "",
    releaseAttachments,
    transferAttachments,
    onRemoveAttachment,
    onUploadFiles,
    onCaptureScreenshot,
  };
}
