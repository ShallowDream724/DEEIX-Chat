"use client";

import * as React from "react";

import { getConversation } from "@/shared/api/conversation";
import type { ConversationDTO } from "@/shared/api/conversation-types";
import { resolveAccessToken } from "@/shared/auth/resolve-access-token";

/**
 * Resolves the conversation shown in the chat area. The sidebar list is preferred;
 * a conversation that is not listed there (e.g. opened by link) is fetched once.
 */
export function useChatLoadedConversation(
  conversationID: string | null | undefined,
  activeConversation: ConversationDTO | null,
) {
  const [loaded, setLoaded] = React.useState<{ id: string; conversation: ConversationDTO | null }>();
  React.useEffect(() => {
    const normalizedConversationID = conversationID?.trim() || "";
    if (!normalizedConversationID || activeConversation?.publicID === normalizedConversationID) {
      setLoaded(undefined);
      return;
    }

    let cancelled = false;
    async function loadConversation() {
      const token = await resolveAccessToken();
      if (!token) {
        if (!cancelled) setLoaded({ id: normalizedConversationID, conversation: null });
        return;
      }
      const item = await getConversation(token, normalizedConversationID);
      if (cancelled) {
        return;
      }
      setLoaded({ id: normalizedConversationID, conversation: item });
    }

    void loadConversation().catch(() => {
      if (!cancelled) {
        setLoaded({ id: normalizedConversationID, conversation: null });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeConversation?.publicID, conversationID]);

  const conversation = activeConversation ?? (loaded?.id === conversationID ? loaded?.conversation ?? null : null);
  return { conversation, loading: Boolean(conversationID && !activeConversation && loaded?.id !== conversationID) };
}
