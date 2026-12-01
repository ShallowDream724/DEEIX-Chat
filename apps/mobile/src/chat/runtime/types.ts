import type { MessageResponse } from "@deeix/api-contract";

export type ChatClient = {
  origin: string;
  request(path: string, init?: RequestInit): Promise<Response>;
};

export type ChatLocalAttachment = {
  uri: string;
  name: string;
  mimeType?: string;
  size?: number;
  file?: File;
};

export type ChatMessageAttachment = {
  fileID?: string;
  fileName: string;
  mimeType?: string;
  fileKind?: "file" | "image";
  fileURL?: string;
  sizeBytes?: number;
  durationSeconds?: number;
};

export type ChatMessage = MessageResponse & {
  attachmentsList: ChatMessageAttachment[];
  versionIDs: string[];
  versionIndex: number;
  streaming: boolean;
  firstLatencyMS?: number;
  activity?: string;
  reasoningText?: string;
};

export type ChatSendInput = {
  content: string;
  model?: string;
  controls?: Record<string, string | boolean | number>;
  options?: Record<string, unknown>;
  fileIDs?: string[];
  attachments?: ChatMessageAttachment[];
  temporaryAttachments?: ChatLocalAttachment[];
  skillIDs?: number[];
  selectedToolIDs?: number[];
  knowledgeBaseIDs?: string[];
  uiComponentIDs?: number[];
  htmlVisualPrompt?: boolean;
};
