import type { PublicModelPricingResponse } from "@deeix/api-contract";
import type { CameraMode } from "@deeix/core/model-controls/camera-settings";
import type { CameraQuestionChatDTO } from "@/shared/api/conversation-types";

export type ChatCameraBinding = {
  conversationID: string;
  id: CameraMode;
  model: string;
  quote: string;
  pricing?: PublicModelPricingResponse | null;
};

export function cameraQuestionModes(data: CameraQuestionChatDTO): ChatCameraBinding[] {
  return data.modes.flatMap(({ id, model, quote, pricing }) =>
    (id === "standard" || id === "advanced") && model && quote ? [{ conversationID: data.conversationID, id, model, quote, pricing }] : []);
}

export function initialCameraQuestionMode(data: CameraQuestionChatDTO, requireChoice: boolean): ChatCameraBinding | undefined {
  return requireChoice || data.requiresSelection ? undefined : cameraQuestionModes(data).find(
    ({ id, model }) => id === data.mode && model === data.model,
  );
}
