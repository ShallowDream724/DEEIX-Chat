import type { ChatFilePolicyResponse, FileObjectResponse, FileUploadResponse, ImageSourceFingerprintRequest } from "@deeix/api-contract";
import { appendMultipartFile } from "../pictures/native-multipart";
import { prepareChatAttachment } from "../pictures/prepare-attachment";
import { readData } from "../session/host";
import type { ComposerAttachment } from "./composer-contract";

export async function composerRequest<T>(origin: string, request: typeof fetch, path: string, init?: RequestInit): Promise<T> {
  const response = await request(`${origin.replace(/\/$/, "")}${path}`, init);
  const data = await readData<T>(response);
  if (data === undefined) throw new Error("服务器未返回数据");
  return data;
}

export interface AttachmentPreparation {
  preparationScope: string;
  current: () => boolean;
  temporary?: boolean;
  policy?: ChatFilePolicyResponse;
}

export function composerAttachmentScope(sessionID: string, conversationKey: string, temporary: boolean) {
  return temporary && sessionID ? `${sessionID}\n${conversationKey}` : sessionID;
}

type PreparedAttachment = {
  attachment: ComposerAttachment;
  source?: ImageSourceFingerprintRequest;
  reused?: FileObjectResponse;
  dispose?: () => void;
};

export function prepareComposerAttachment(
  origin: string, request: typeof fetch, attachment: ComposerAttachment, signal?: AbortSignal, options?: AttachmentPreparation,
): Promise<PreparedAttachment> {
  if (!options?.preparationScope) return Promise.resolve({ attachment });
  return prepareChatAttachment(attachment, {
    origin, fetcher: request, scope: options.preparationScope, current: options.current,
    temporary: options.temporary ?? false, signal, policy: options.policy,
  });
}

export async function uploadComposerAttachment(
  origin: string, request: typeof fetch, original: ComposerAttachment, signal?: AbortSignal, options?: AttachmentPreparation,
): Promise<FileObjectResponse> {
  const { attachment, source, reused, dispose } = await prepareComposerAttachment(origin, request, original, signal, options);
  try {
    if (signal?.aborted || (options && !options.current())) throw new Error("附件上传已取消");
    if (reused) return reused;
    const policy = options?.policy;
    const category = attachment.mimeType?.split("/")[0];
    const categoryLimit = {
      image: policy?.effectiveImageMaxBytes, audio: policy?.effectiveAudioMaxBytes, video: policy?.effectiveVideoMaxBytes,
    };
    const maxBytes = (category && Object.hasOwn(categoryLimit, category)
      ? categoryLimit[category as keyof typeof categoryLimit] : policy?.effectiveDocMaxBytes) || policy?.maxUploadFileBytes;
    if (!dispose && maxBytes && maxBytes > 0 && (attachment.size ?? 0) > maxBytes) {
      throw new Error(`${attachment.name} 超出服务器允许的附件大小`);
    }
    const form = new FormData();
    appendMultipartFile(form, "file", attachment);
    form.append("purpose", "conversation_attachment");
    if (source) {
      form.append("source_sha256", source.sourceSha256);
      form.append("source_size_bytes", String(source.sourceSizeBytes));
      form.append("image_policy_version", source.imagePolicyVersion);
    }
    const data = await composerRequest<FileUploadResponse>(origin, request, "/api/v1/files", { method: "POST", body: form, signal });
    if (!data.file?.fileID) throw new Error("服务器未返回附件标识");
    return data.file;
  } finally {
    dispose?.();
  }
}
