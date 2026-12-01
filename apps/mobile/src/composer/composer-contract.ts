import type { PublicModelResponse } from "@deeix/api-contract";
import type { Ref } from "react";
import type { ChatLocalAttachment, ChatMessageAttachment } from "../chat/runtime/types";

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

export interface ChatComposerHandle {
  attachAndFocus: (attachment: ComposerAttachment) => void;
  hasPendingContent: () => boolean;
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
}

export interface ChatComposerProps {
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
  preserveDrafts?: boolean;
  savedDraftFiles?: readonly ComposerSavedFile[];
  onSavedDraftFilesChange?: (files: ComposerSavedFile[]) => void;
}
