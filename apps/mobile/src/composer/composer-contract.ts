import type { PublicModelResponse } from "@deeix/api-contract";
import type { Ref } from "react";
import type { ChatLocalAttachment, ChatMessageAttachment } from "../chat/runtime/types";
import type { MobileSession } from "../session/types";
import type { ChatSendShortcut } from "../settings/chat-send-shortcut";

export type ComposerAttachment = ChatLocalAttachment;
export type ComposerModel = PublicModelResponse;
export type ControlValue = string | number;
export type ControlSelections = Record<string, ControlValue>;

export interface ComposerSavedFile {
  fileID: string;
  fileName: string;
  mimeType?: string;
  sizeBytes?: number;
}

export interface ComposerPictureFollowUp {
  text: string;
  file: ComposerSavedFile | ComposerAttachment;
}

export interface ChatComposerHandle {
  sendPictureFollowUp: (input: ComposerPictureFollowUp, scope: string, current: () => boolean) => Promise<boolean>;
  draftPictureFollowUp: (input: ComposerPictureFollowUp, scope: string) => (() => void) | undefined;
  reuseMediaFile: (file: ComposerSavedFile, modelID: string, replace: boolean) => boolean;
  hasPendingContent: () => boolean;
  cancelVoice: () => void;
  stopDictation: () => boolean;
  generationSettings: () => ComposerGenerationSettings;
}

export interface ComposerGenerationSettings {
  controls: ControlSelections;
  options?: Record<string, unknown>;
  selectedToolIDs?: number[];
  knowledgeBaseIDs?: string[];
  skillIDs?: number[];
}

export interface ComposerSendInput extends ComposerGenerationSettings {
  text: string;
  modelId?: string;
  attachments: ComposerAttachment[];
  attachmentDetails?: ChatMessageAttachment[];
  fileIDs: string[];
  keepDraft?: boolean;
}

export interface ChatComposerProps {
  billingEnabled?: boolean;
  ref?: Ref<ChatComposerHandle>;
  value: string;
  onChangeText: (value: string) => void;
  onSend: (input: ComposerSendInput) => void | boolean | Promise<void | boolean>;
  disabled?: boolean;
  busy?: boolean;
  onStop?: () => void;
  modelId?: string;
  models?: ComposerModel[];
  onModelChange?: (id: string) => void;
  params?: Record<string, unknown>;
  onParamsChange?: (params: Record<string, unknown>) => void;
  origin: string;
  fetcher?: typeof fetch;
  temporary?: boolean;
  conversationKey?: string;
  accountKey?: string;
  sessionID?: string;
  session?: MobileSession;
  preserveDrafts?: boolean;
  restoreDraftOnFailure?: boolean;
  reuseModelOptions?: boolean;
  sendShortcut?: ChatSendShortcut;
  heightPreference?: string;
  viewport?: { width: number; height: number };
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  voiceEnabled?: boolean;
  onDictationChange?: (listening: boolean) => void;
  savedDraftFiles?: readonly ComposerSavedFile[];
  onSavedDraftFilesChange?: (files: ComposerSavedFile[]) => void;
}
