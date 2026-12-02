"use client";

import { createToolDetailCache } from "@deeix/core/chat/tool-detail-cache";
import * as React from "react";

import { getConversationToolCallDetail } from "@/shared/api/conversation";
import type { ConversationToolCallDetailDTO } from "@/shared/api/conversation-types";
import { resolveAccessToken } from "@/shared/auth/resolve-access-token";
import { readSessionID } from "@/shared/auth/session";

const toolDetails = createToolDetailCache();

export function useChatToolCallDetail({ open, runID, toolCallID }: { open: boolean; runID: string; toolCallID: string }) {
  const [state, setState] = React.useState<{ key: string; detail?: ConversationToolCallDetailDTO; failed?: boolean }>();
  const [attempt, setAttempt] = React.useState(0);
  const key = JSON.stringify([runID, toolCallID]);
  const current = state?.key === key ? state : undefined;

  React.useEffect(() => {
    if (!open || !runID || !toolCallID) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const accessToken = await resolveAccessToken();
        if (controller.signal.aborted) return;
        if (!accessToken) throw new Error("Missing access token");
        const sessionID = readSessionID();
        const cacheKey = JSON.stringify([sessionID, runID, toolCallID]);
        const cached = sessionID ? toolDetails.get(cacheKey) : undefined;
        const detail = cached ?? await getConversationToolCallDetail(accessToken, runID, toolCallID, controller.signal);
        if (controller.signal.aborted) return;
        if (sessionID && sessionID === readSessionID() && !cached) toolDetails.set(cacheKey, detail);
        setState({ key, detail });
      } catch {
        if (!controller.signal.aborted) setState({ key, failed: true });
      }
    })();
    return () => controller.abort();
  }, [attempt, key, open, runID, toolCallID]);

  const retry = React.useCallback(() => {
    setState(undefined);
    setAttempt((value) => value + 1);
  }, []);
  return { detail: current?.detail ?? null, loading: open && !current, loadFailed: Boolean(current?.failed), retry };
}
