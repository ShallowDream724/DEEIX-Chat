import type { MediaImageRequest, MediaVideoExtensionRequest, MediaVideoRequest, PublicModelResponse } from "@deeix/api-contract";
import { type ChatSubmitBlockReason, type ChatSubmitTask, resolveChatSubmitDecision } from "@deeix/core";
import { isRecord, parseJSON } from "@deeix/core/type-guards";
import type { GenerationTarget } from "./request";
import type { ChatSendInput } from "./types";

type MediaTask = Exclude<ChatSubmitTask, "chat">;
const mediaEndpoints = {
  image_generation: "/media/images/generations/stream",
  image_edit: "/media/images/edits/stream",
  video_generation: "/media/videos/generations/stream",
  video_extension: "/media/videos/extensions/stream",
} as const satisfies Record<MediaTask, string>;

const blockedMessages: Record<ChatSubmitBlockReason, string> = {
  image_edit_input_required: "此模型需要参考图片。",
  image_edit_unsupported: "所选模型不支持编辑图片。",
  image_generation_rejects_attachments: "此模型仅支持从文字生成图片。",
  image_task_rejects_non_image_attachments: "图片任务只接受图片附件。",
  video_generation_too_many_images: "生成视频时最多可以添加一张参考图片。",
  video_task_rejects_non_image_attachments: "视频生成只接受图片附件。",
  video_extension_requires_single_mp4: "续接视频需要一个 MP4 文件。",
  video_extension_unsupported: "所选模型不支持续接视频。",
  model_task_unsupported: "所选模型不支持当前输入。",
};

export type MediaRequest = {
  endpoint: (typeof mediaEndpoints)[MediaTask];
  payload: MediaImageRequest | MediaVideoRequest | MediaVideoExtensionRequest;
};

function modelMedia(model: PublicModelResponse | undefined) {
  const kinds = parseJSON(model?.kindsJSON ?? "");
  const protocols = parseJSON(model?.protocolsJSON ?? "");
  const capabilities = parseJSON(model?.capabilitiesJSON ?? "");
  const modelCapabilities = isRecord(capabilities) ? capabilities : {};
  const mediaTasks = isRecord(modelCapabilities.mediaTasks) ? modelCapabilities.mediaTasks : {};
  const videoExtension = isRecord(mediaTasks.video_extension) ? mediaTasks.video_extension : undefined;
  const canExtendVideo = Array.isArray(protocols) && protocols.includes("xai_video_extensions") && videoExtension?.enabled !== false;
  return { kinds: Array.isArray(kinds) ? kinds : [], modelCapabilities, videoExtension, canExtendVideo };
}

export function imageEditModel(models: readonly PublicModelResponse[], source: string, selected: string) {
  const eligible = models.filter((model) => modelMedia(model).kinds.includes("image_edit"));
  return eligible.find((model) => model.platformModelName === selected)
    ?? eligible.find((model) => model.platformModelName === source) ?? eligible[0];
}

export function videoExtensionModel(models: readonly PublicModelResponse[], source: string) {
  return models.find((model) => model.platformModelName === source && modelMedia(model).canExtendVideo);
}

export function submissionTask(model: PublicModelResponse | undefined, input: ChatSendInput, temporary: boolean) {
  const { kinds, modelCapabilities, videoExtension, canExtendVideo } = modelMedia(model);
  const defaults = isRecord(modelCapabilities.defaultOptions) ? modelCapabilities.defaultOptions : {};
  const options = { ...defaults, ...input.options };
  const byID = new Map(input.attachments?.map((attachment) => [attachment.fileID, attachment]));
  const attachments = temporary
    ? input.temporaryAttachments?.map((file) => ({ mimeType: file.mimeType ?? "" })) ?? []
    : input.fileIDs?.map((id) => ({
      mimeType: byID.get(id)?.mimeType ?? "", fileCategory: byID.get(id)?.fileKind,
    })) ?? [];
  const decision = resolveChatSubmitDecision({
    kinds,
    videoExtension: { enabled: canExtendVideo },
  }, attachments, options);
  if (decision.blockedReason) return { task: decision.task, error: blockedMessages[decision.blockedReason], options };
  if (temporary && decision.task !== "chat") {
    return { task: decision.task, error: "临时对话需要支持聊天的模型。", options };
  }
  if (decision.task === "video_extension") {
    const extensionDefaults = isRecord(videoExtension?.defaultOptions) ? videoExtension.defaultOptions : {};
    return { task: decision.task, options: { ...extensionDefaults, ...input.options } };
  }
  return { task: decision.task, options };
}

export function mediaRequest(
  task: MediaTask,
  input: ChatSendInput,
  model: string,
  clientRunID: string,
  target: GenerationTarget,
  options: Record<string, unknown>,
): MediaRequest {
  const prompt = input.content.trim() || "请根据附件生成。";
  const common = {
    prompt, model, clientRunID,
    parentMessagePublicID: target.parent || undefined,
    sourceMessagePublicID: target.source?.publicID || undefined,
    branchReason: target.branchReason,
  };
  const endpoint = mediaEndpoints[task];
  if (task === "video_extension") {
    const sourceVideoFileID = input.fileIDs?.[0];
    if (!sourceVideoFileID) throw new Error(blockedMessages.video_extension_requires_single_mp4);
    const requestedDuration = Number(options.duration);
    const duration = Number.isInteger(requestedDuration) && requestedDuration >= 2 && requestedDuration <= 10 ? requestedDuration : 6;
    return { endpoint, payload: { ...common, options: { duration }, sourceVideoFileID } };
  }
  const fileIDs = input.fileIDs?.length ? input.fileIDs : undefined;
  return { endpoint, payload: { ...common, options, fileIDs } };
}
