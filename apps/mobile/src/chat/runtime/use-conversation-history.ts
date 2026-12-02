import type { ConversationResponse } from "@deeix/api-contract";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatApi } from "./chat-api";
import { reconcileConversationTitles } from "./conversation-title";

const pageSize = 30;

export function useConversationHistory(api: ChatApi, reportError: (error: unknown) => void, savedTitles: ReadonlyMap<string, { title: string }>) {
  const [conversations, setConversations] = useState<ConversationResponse[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [hasMoreConversations, setHasMoreConversations] = useState(false);
  const request = useRef<AbortController | null>(null);
  const nextPage = useRef(1);

  const loadPage = useCallback(async (reset: boolean) => {
    if (!reset && request.current) return;
    if (reset) request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const page = reset ? 1 : nextPage.current;
    const titlesAtRequest = new Map(savedTitles);
    setHistoryLoading(true);
    try {
      const data = await api.listConversations(page, pageSize, {}, controller.signal);
      if (controller.signal.aborted) return;
      const results = reconcileConversationTitles(data.results ?? [], titlesAtRequest, savedTitles);
      setConversations((previous) => {
        if (reset) return results;
        const seen = new Set(previous.map((item) => item.publicID));
        return [...previous, ...results.filter((item) => !seen.has(item.publicID))];
      });
      nextPage.current = page + 1;
      setHasMoreConversations(results.length > 0 && page * pageSize < data.total);
    } catch (error) {
      if (!controller.signal.aborted) reportError(error);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setHistoryLoading(false);
      }
    }
  }, [api, reportError, savedTitles]);

  useEffect(() => {
    void loadPage(true);
    return () => request.current?.abort();
  }, [loadPage]);

  const upsertConversation = useCallback((conversation: ConversationResponse, moveToTop = false) => {
    setConversations((existing) => {
      const index = existing.findIndex((item) => item.publicID === conversation.publicID);
      if (index < 0 || moveToTop) {
        return [conversation, ...existing.filter((item) => item.publicID !== conversation.publicID)];
      }
      return existing.map((item) => item.publicID === conversation.publicID ? conversation : item);
    });
  }, []);

  const removeConversation = useCallback((publicID: string) => {
    const pending = request.current;
    pending?.abort();
    request.current = null;
    // Removing a row shifts the server's next offset. Re-read the preceding
    // page on the next load; the existing merge deduplicates its rows.
    nextPage.current = Math.max(1, nextPage.current - 1);
    setConversations((existing) => existing.filter((item) => item.publicID !== publicID));
    if (pending) void loadPage(false);
  }, [loadPage]);

  const refreshConversations = useCallback(() => loadPage(true), [loadPage]);
  const loadMoreConversations = useCallback(() => {
    if (hasMoreConversations) return loadPage(false);
    return Promise.resolve();
  }, [hasMoreConversations, loadPage]);

  return {
    conversations, historyLoading, hasMoreConversations, refreshConversations,
    loadMoreConversations, upsertConversation, removeConversation,
  };
}
