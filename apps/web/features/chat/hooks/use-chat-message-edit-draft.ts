"use client";

import * as React from "react";
import { useChatAttachments } from "@/features/chat/hooks/use-chat-attachments";
import { useMessageEditAttachmentContext } from "@/features/chat/context/message-edit-attachment-context";
import { toPendingAttachments } from "@/features/chat/model/message-submit";
import { canSaveMessageDraft, createMessageEditAttachments, messageAttachmentIDsEqual } from "@/features/chat/model/message-edit-draft";
import type { ChatAreaMessage, EditUserMessage, UserMessageEditMode } from "@/features/chat/types/messages";
import { createSecureUUID } from "@/shared/lib/secure-id";
import { currentEditValue } from "@/shared/lib/conversation-edit-conflict";

const EMPTY_TOOLS: number[] = [];

export function useChatMessageEditDraft(message: ChatAreaMessage, model: string, onSave: EditUserMessage, onClose: () => void) {
  const context = useMessageEditAttachmentContext();
  const [content, setContent] = React.useState(message.content);
  const [source] = React.useState(message);
  const [currentContent, setCurrentContent] = React.useState<string>();
  const [attachments, setAttachments] = React.useState(() => createMessageEditAttachments(context.resolveAttachments?.(message) ?? toPendingAttachments(message)));
  const [saving, setSaving] = React.useState(false);
  const savingRef = React.useRef(false);
  const revisionRef = React.useRef<{ fingerprint: string; id: string } | null>(null);
  const append = React.useCallback((_key: string, items: typeof attachments) => setAttachments((current) => [...current, ...items]), []);
  const uploads = useChatAttachments({
    conversationKey: `edit:${message.publicID || message.key}`,
    conversationID: context.conversationID,
    model,
    parentMessagePublicID: message.parentPublicID,
    selectedToolIDs: context.selectedToolIDs ?? EMPTY_TOOLS,
    attachments,
    setAttachments,
    updateAttachmentStatuses: setAttachments,
    appendAttachmentsForKey: append,
    temporary: context.temporary,
  });
  const attachmentsChanged = !messageAttachmentIDsEqual(attachments, message.attachments ?? []);
  const changed = currentContent !== undefined || content.trim() !== source.content.trim() || attachmentsChanged;
  const valid = canSaveMessageDraft(content, attachments);
  const save = React.useCallback(async (mode: UserMessageEditMode) => {
    if (savingRef.current || uploads.uploading || !changed || !valid) return;
    if (mode === "regenerate" && (uploads.nativeReadinessPending || uploads.nativeInputIssues.length > 0)) return;
    savingRef.current = true;
    setSaving(true);
    const fingerprint = JSON.stringify([content.trim(), attachments.map((item) => item.fileID)]);
    if (revisionRef.current?.fingerprint !== fingerprint) revisionRef.current = { fingerprint, id: createSecureUUID() };
    try {
      const expectedContent = currentContent ?? source.content;
      const expectedMessage = message.content === expectedContent ? message : { ...source, content: expectedContent };
      const ok = await onSave(expectedMessage, content.trim(), mode, attachments, revisionRef.current.id);
      if (ok !== false) onClose();
    } catch (error) {
      const current = currentEditValue(error, "content");
      if (current !== undefined) setCurrentContent(current);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [attachments, changed, content, currentContent, message, source, onClose, onSave, uploads.nativeInputIssues.length, uploads.nativeReadinessPending, uploads.uploading, valid]);
  return { content, setContent, currentContent, attachments, attachmentsChanged, changed, valid, saving, save, uploads };
}
