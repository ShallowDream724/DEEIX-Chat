"use client";

import * as React from "react";
import { cameraQuestionModes, initialCameraQuestionMode, type ChatCameraBinding } from "@/features/chat/model/chat-camera-question";
import { getCameraQuestionConversation } from "@/shared/api/conversation";
import { resolveAccessToken } from "@/shared/auth/resolve-access-token";

type CameraQuestionState = {
  status: "loading" | "ready" | "error";
  modes: ChatCameraBinding[];
  active?: ChatCameraBinding;
  requote?: boolean;
};

const loading: CameraQuestionState = { status: "loading", modes: [] };

export function useChatCameraQuestion(conversationID?: string) {
  const currentID = React.useRef(conversationID);
  currentID.current = conversationID;
  const requireChoiceFor = React.useRef<string | undefined>(undefined);
  const [request, setRequest] = React.useState(0);
  const [snapshot, setSnapshot] = React.useState<{ id: string; request: typeof request; state: CameraQuestionState }>();

  React.useEffect(() => {
    if (!conversationID) return;
    const controller = new AbortController();
    const requireChoice = requireChoiceFor.current === conversationID;
    setSnapshot({ id: conversationID, request, state: { ...loading, requote: requireChoice } });
    void (async () => {
      const token = await resolveAccessToken();
      if (!token) throw new Error("missing access token");
      const data = await getCameraQuestionConversation(token, conversationID, controller.signal);
      if (data.conversationID !== conversationID) throw new Error("camera conversation mismatch");
      const modes = cameraQuestionModes(data);
      if (controller.signal.aborted) return;
      setSnapshot({
        id: conversationID, request, state: {
          status: "ready", modes, active: initialCameraQuestionMode(data, requireChoice), requote: requireChoice,
        },
      });
    })().catch(() => {
      if (!controller.signal.aborted) setSnapshot({ id: conversationID, request, state: { status: "error", modes: [], requote: requireChoice } });
    });
    return () => controller.abort();
  }, [conversationID, request]);

  const invalidate = React.useCallback((id: string) => {
    if (currentID.current !== id) return;
    requireChoiceFor.current = id;
    setRequest((value) => value + 1);
  }, []);
  const retry = React.useCallback(() => setRequest((value) => value + 1), []);
  const select = React.useCallback((id: string) => {
    if (!snapshot || snapshot.id !== currentID.current || snapshot.request !== request || snapshot.state.status !== "ready") return;
    const active = snapshot.state.modes.find((mode) => mode.id === id);
    if (!active) return;
    if (requireChoiceFor.current === snapshot.id) requireChoiceFor.current = undefined;
    setSnapshot({ ...snapshot, state: { ...snapshot.state, active, requote: false } });
  }, [request, snapshot]);
  const state = snapshot?.id === conversationID && snapshot?.request === request ? snapshot?.state ?? loading : loading;
  return { state, invalidate, retry, select };
}
