"use client";

import * as React from "react";

import type { PendingAttachment } from "@/features/chat/types/chat-runtime";
import { isRecord } from "@/shared/lib/type-guards";

const LEGACY_CHAT_COMPOSER_STORAGE_KEY = "deeix-chat:chat-composer:v1";
const CHAT_COMPOSER_STORAGE_KEY_PREFIX = "deeix-chat:chat-composer:v2:";
const NEW_CONVERSATION_COMPOSER_KEY = "__new__";
const TRANSIENT_COMPOSER_KEY = "__transient__";
const COMPOSER_ENTRY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const COMPOSER_STORE_MAX_ENTRIES = 50;
const COMPOSER_WRITE_DEBOUNCE_MS = 250;

type PersistedAttachment = Pick<
  PendingAttachment,
  | "fileID"
  | "fileName"
  | "mimeType"
  | "sizeBytes"
  | "detectedMime"
  | "fileCategory"
  | "processingStatus"
  | "processingReady"
  | "processingErrorCode"
  | "processingErrorMessage"
  | "extractStatus"
  | "embedStatus"
  | "ragReady"
  | "ragReason"
  | "ocrUsed"
>;

type PersistedComposerEntry = {
  draft: string;
  attachments: PersistedAttachment[];
  updatedAt: string;
};

type PersistedComposerStore = Record<string, PersistedComposerEntry>;

export type RestoreSubmittedDraft = (
  revision: number,
  draft: string,
  attachments: PendingAttachment[],
  conversationID?: string | null,
) => boolean;

type ComposerState = {
  conversationKey: string;
  draft: string;
  attachments: PendingAttachment[];
};

type PendingComposerPersistence = Pick<ComposerState, "conversationKey" | "draft" | "attachments"> & {
  storageKey: string;
};

const composerStoreCache = new Map<string, PersistedComposerStore>();

const useIsomorphicLayoutEffect = typeof window === "undefined" ? React.useEffect : React.useLayoutEffect;

function sanitizeAttachments(items: PendingAttachment[]): PersistedAttachment[] {
  return items.map((item) => ({
    fileID: item.fileID,
    fileName: item.fileName,
    mimeType: item.mimeType,
    sizeBytes: item.sizeBytes,
    detectedMime: item.detectedMime,
    fileCategory: item.fileCategory,
    processingStatus: item.processingStatus,
    processingReady: item.processingReady,
    processingErrorCode: item.processingErrorCode,
    processingErrorMessage: item.processingErrorMessage,
    extractStatus: item.extractStatus,
    embedStatus: item.embedStatus,
    ragReady: item.ragReady,
    ragReason: item.ragReason,
    ocrUsed: item.ocrUsed,
  }));
}

function mergeAttachmentsByFileID<T extends Pick<PendingAttachment, "fileID">>(current: T[], incoming: T[]): T[] {
  if (incoming.length === 0) {
    return current;
  }
  const seen = new Set(current.map((item) => item.fileID));
  const next = [...current];
  for (const item of incoming) {
    if (seen.has(item.fileID)) {
      continue;
    }
    seen.add(item.fileID);
    next.push(item);
  }
  return next;
}

function restoreAttachments(items: PersistedAttachment[]): PendingAttachment[] {
  return items.map((item): PendingAttachment => ({
    ...item,
    previewURL: undefined,
  }));
}

function isPersistedAttachment(value: unknown): value is PersistedAttachment {
  if (!isRecord(value)) {
    return false;
  }

  const item = value;
  return (
      typeof item.fileID === "string" &&
      typeof item.fileName === "string" &&
      typeof item.mimeType === "string" &&
      typeof item.sizeBytes === "number"
  );
}

function resolveComposerStorageKey(storageScope: string): string {
  const normalizedScope = storageScope.trim();
  return normalizedScope ? `${CHAT_COMPOSER_STORAGE_KEY_PREFIX}${encodeURIComponent(normalizedScope)}` : "";
}

function readComposerStore(storageKey: string): PersistedComposerStore {
  if (typeof window === "undefined" || !storageKey) {
    return {};
  }

  const cached = composerStoreCache.get(storageKey);
  if (cached) {
    return cached;
  }

  try {
    window.localStorage.removeItem(LEGACY_CHAT_COMPOSER_STORAGE_KEY);
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      const emptyStore = {};
      composerStoreCache.set(storageKey, emptyStore);
      return emptyStore;
    }

    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
      const emptyStore = {};
      composerStoreCache.set(storageKey, emptyStore);
      return emptyStore;
    }

    const entries: Array<[string, PersistedComposerEntry, number]> = [];
    const expiresBefore = Date.now() - COMPOSER_ENTRY_MAX_AGE_MS;
    for (const [key, entry] of Object.entries(parsed)) {
      if (!isRecord(entry)) {
        continue;
      }
      const draft = typeof entry.draft === "string" ? entry.draft : "";
      const attachments = Array.isArray(entry.attachments)
        ? entry.attachments.filter(isPersistedAttachment)
        : [];
      const updatedAt = typeof entry.updatedAt === "string" ? entry.updatedAt : new Date(0).toISOString();
      const updatedAtMs = Date.parse(updatedAt);
      if (!Number.isFinite(updatedAtMs) || updatedAtMs < expiresBefore) {
        continue;
      }
      entries.push([key, {
        draft,
        attachments,
        updatedAt,
      }, updatedAtMs]);
    }
    entries.sort((left, right) => right[2] - left[2]);
    const nextStore = Object.fromEntries(
      entries.slice(0, COMPOSER_STORE_MAX_ENTRIES).map(([key, entry]) => [key, entry]),
    );
    composerStoreCache.set(storageKey, nextStore);
    return nextStore;
  } catch {
    const emptyStore = {};
    composerStoreCache.set(storageKey, emptyStore);
    return emptyStore;
  }
}

function writeComposerStore(storageKey: string, store: PersistedComposerStore) {
  if (typeof window === "undefined" || !storageKey) {
    return;
  }

  const expiresBefore = Date.now() - COMPOSER_ENTRY_MAX_AGE_MS;
  const boundedStore = Object.fromEntries(
    Object.entries(store)
      .map(([key, entry]) => [key, entry, Date.parse(entry.updatedAt)] as const)
      .filter(([, , updatedAt]) => Number.isFinite(updatedAt) && updatedAt >= expiresBefore)
      .sort((left, right) => right[2] - left[2])
      .slice(0, COMPOSER_STORE_MAX_ENTRIES)
      .map(([key, entry]) => [key, entry]),
  );
  composerStoreCache.set(storageKey, boundedStore);
  try {
    if (Object.keys(boundedStore).length === 0) {
      window.localStorage.removeItem(storageKey);
      return;
    }
    window.localStorage.setItem(storageKey, JSON.stringify(boundedStore));
  } catch {
    // Ignore storage quota / serialization issues and keep runtime state usable.
  }
}

function createEmptyComposerState(conversationKey: string): ComposerState {
  return {
    conversationKey,
    draft: "",
    attachments: [],
  };
}

function hasComposerContent(state: Pick<ComposerState, "draft" | "attachments">): boolean {
  return state.draft.trim().length > 0 || state.attachments.length > 0;
}

const ComposerStorageOps = {
  readEntry(storageKey: string, conversationKey: string): ComposerState {
    const entry = readComposerStore(storageKey)[conversationKey];
    return {
      conversationKey,
      draft: entry?.draft ?? "",
      attachments: restoreAttachments(entry?.attachments ?? []),
    };
  },

  writeEntry(storageKey: string, conversationKey: string, draft: string, attachments: PendingAttachment[]) {
    const store = readComposerStore(storageKey);
    const normalizedAttachments = sanitizeAttachments(attachments);

    if (!draft.trim() && normalizedAttachments.length === 0) {
      delete store[conversationKey];
    } else {
      store[conversationKey] = {
        draft,
        attachments: normalizedAttachments,
        updatedAt: new Date().toISOString(),
      };
    }
    writeComposerStore(storageKey, store);
  },

  removeEntry(storageKey: string, conversationKey: string) {
    const store = readComposerStore(storageKey);
    delete store[conversationKey];
    writeComposerStore(storageKey, store);
  },

  appendAttachments(storageKey: string, conversationKey: string, items: PendingAttachment[]) {
    if (items.length === 0) {
      return;
    }
    const store = readComposerStore(storageKey);
    const existing = store[conversationKey];
    const attachments = mergeAttachmentsByFileID(existing?.attachments ?? [], sanitizeAttachments(items));
    store[conversationKey] = {
      draft: existing?.draft ?? "",
      attachments,
      updatedAt: new Date().toISOString(),
    };
    writeComposerStore(storageKey, store);
  },
};

export function resolveConversationComposerKey(conversationID: string | null, newDraftID?: string): string {
  return conversationID?.trim() || (newDraftID ? `${NEW_CONVERSATION_COMPOSER_KEY}:${newDraftID}` : NEW_CONVERSATION_COMPOSER_KEY);
}

// New-chat and existing-conversation drafts share one store, keyed by the active composer.
// Switching composers restores the destination draft from storage.
export function useChatComposerState(
  conversationID: string | null,
  {
    preserveDrafts = true,
    storageScope = "",
    transient = false,
    newDraftID,
  }: {
    preserveDrafts?: boolean;
    storageScope?: string;
    transient?: boolean;
    newDraftID?: string;
  } = {},
) {
  const conversationKey = React.useMemo(
    () => transient ? TRANSIENT_COMPOSER_KEY : resolveConversationComposerKey(conversationID, newDraftID),
    [conversationID, newDraftID, transient],
  );
  const storageKey = React.useMemo(() => resolveComposerStorageKey(storageScope), [storageScope]);
  const persistenceEnabled = preserveDrafts && !transient && Boolean(storageKey);
  const [state, setState] = React.useState<ComposerState>(() => createEmptyComposerState(conversationKey));
  const [hydratedConversationKey, setHydratedConversationKey] = React.useState<string | null>(null);
  const [hydratedStorageKey, setHydratedStorageKey] = React.useState<string | null>(null);
  const activeStorageKeyRef = React.useRef(storageKey);
  const persistenceTimerRef = React.useRef<number | null>(null);
  const pendingPersistenceRef = React.useRef<PendingComposerPersistence | null>(null);
  const carryDraftRef = React.useRef<(PendingComposerPersistence & { targetKey: string }) | null>(null);
  // A committed render's passive save may not have run when an upload finishes.
  // Retain only the additions to that exact snapshot, without making later
  // explicit removals merge with storage. Weak keys release retired snapshots.
  const completedUploadsRef = React.useRef(new WeakMap<ComposerState, PendingAttachment[]>());

  const flushPendingPersistence = React.useCallback(() => {
    if (persistenceTimerRef.current !== null) {
      window.clearTimeout(persistenceTimerRef.current);
      persistenceTimerRef.current = null;
    }
    const pending = pendingPersistenceRef.current;
    pendingPersistenceRef.current = null;
    if (!pending) {
      return;
    }
    ComposerStorageOps.writeEntry(
      pending.storageKey,
      pending.conversationKey,
      pending.draft,
      pending.attachments,
    );
  }, []);

  const discardPendingPersistence = React.useCallback((targetConversationKey: string) => {
    if (pendingPersistenceRef.current?.conversationKey !== targetConversationKey) {
      return;
    }
    pendingPersistenceRef.current = null;
    if (persistenceTimerRef.current !== null) {
      window.clearTimeout(persistenceTimerRef.current);
      persistenceTimerRef.current = null;
    }
  }, []);

  React.useEffect(
    () => () => flushPendingPersistence(),
    [conversationKey, flushPendingPersistence, storageKey],
  );

  React.useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key?.startsWith(CHAT_COMPOSER_STORAGE_KEY_PREFIX)) {
        composerStoreCache.delete(event.key);
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, []);

  useIsomorphicLayoutEffect(() => {
    // Save the outgoing draft before reading the destination. Passive-effect
    // cleanup runs after hydration and can otherwise replay an older snapshot.
    flushPendingPersistence();
    const previousStorageKey = activeStorageKeyRef.current;
    const storageAccountChanged = Boolean(previousStorageKey) && previousStorageKey !== storageKey;
    activeStorageKeyRef.current = storageKey;
    const candidate = carryDraftRef.current;
    if (candidate && (candidate.storageKey !== storageKey || transient
      || conversationKey === candidate.targetKey)) carryDraftRef.current = null;
    const carriedDraft = candidate?.storageKey === storageKey && conversationKey === candidate.targetKey
      ? { conversationKey, draft: candidate.draft, attachments: candidate.attachments }
      : null;
    if (!persistenceEnabled) {
      discardPendingPersistence(conversationKey);
      if (!transient && storageKey && !preserveDrafts) {
        ComposerStorageOps.removeEntry(storageKey, conversationKey);
      }
      setState((prev) => prev.conversationKey === conversationKey ? prev : carriedDraft ?? createEmptyComposerState(conversationKey));
      setHydratedConversationKey(conversationKey);
      setHydratedStorageKey(storageKey);
      return;
    }

    const nextState = ComposerStorageOps.readEntry(storageKey, conversationKey);
    setState((prev) => {
      const nextHasContent = hasComposerContent(nextState);
      const prevMatchesConversation = prev.conversationKey === conversationKey;
      const prevHasContent = !storageAccountChanged && prevMatchesConversation && hasComposerContent(prev);

      if (!nextHasContent && !prevHasContent) {
        return prevMatchesConversation && !storageAccountChanged
          ? prev
          : carriedDraft ?? createEmptyComposerState(conversationKey);
      }

      if (
        !storageAccountChanged &&
        prevMatchesConversation &&
        prev.draft === nextState.draft &&
        prev.attachments.length === nextState.attachments.length &&
        prev.attachments.every(
          (item, index) =>
            item.fileID === nextState.attachments[index]?.fileID &&
            item.fileName === nextState.attachments[index]?.fileName &&
            item.mimeType === nextState.attachments[index]?.mimeType &&
            item.sizeBytes === nextState.attachments[index]?.sizeBytes &&
            item.processingStatus === nextState.attachments[index]?.processingStatus &&
            item.processingReady === nextState.attachments[index]?.processingReady,
        )
      ) {
        return prev;
      }

      return nextHasContent ? nextState : carriedDraft ?? createEmptyComposerState(conversationKey);
    });
    setHydratedConversationKey(conversationKey);
    setHydratedStorageKey(storageKey);
  }, [conversationKey, discardPendingPersistence, flushPendingPersistence, persistenceEnabled, preserveDrafts, storageKey, transient]);

  React.useEffect(() => {
    if (latestStateRef.current !== state) return;
    if (
      hydratedConversationKey !== state.conversationKey ||
      hydratedStorageKey !== storageKey ||
      state.conversationKey !== conversationKey
    ) {
      return;
    }
    if (!persistenceEnabled) {
      return;
    }
    pendingPersistenceRef.current = {
      conversationKey: state.conversationKey,
      draft: state.draft,
      attachments: mergeAttachmentsByFileID(state.attachments, completedUploadsRef.current.get(state) ?? []),
      storageKey,
    };
    if (persistenceTimerRef.current !== null) {
      window.clearTimeout(persistenceTimerRef.current);
    }
    persistenceTimerRef.current = window.setTimeout(
      flushPendingPersistence,
      COMPOSER_WRITE_DEBOUNCE_MS,
    );
  }, [
    conversationKey,
    flushPendingPersistence,
    hydratedConversationKey,
    hydratedStorageKey,
    persistenceEnabled,
    state,
    storageKey,
  ]);

  const visibleState = state.conversationKey === conversationKey ? state : createEmptyComposerState(conversationKey);
  const composerRevisionRef = React.useRef(0);
  const latestStateRef = React.useRef(visibleState);
  useIsomorphicLayoutEffect(() => {
    latestStateRef.current = visibleState;
  }, [visibleState]);
  useIsomorphicLayoutEffect(() => {
    composerRevisionRef.current++;
  }, [storageKey, transient]);
  const getComposerRevision = React.useCallback(() => composerRevisionRef.current, []);
  const flushDraft = React.useCallback((draftOverride?: string) => {
    flushPendingPersistence();
    if (!persistenceEnabled) return;
    const latest = latestStateRef.current;
    const target = latest.conversationKey === conversationKey ? latest : ComposerStorageOps.readEntry(storageKey, conversationKey);
    ComposerStorageOps.writeEntry(storageKey, conversationKey, draftOverride ?? target.draft,
      mergeAttachmentsByFileID(target.attachments, completedUploadsRef.current.get(target) ?? []));
  }, [conversationKey, flushPendingPersistence, persistenceEnabled, storageKey]);
  React.useEffect(() => {
    const leaving = () => flushDraft();
    const hidden = () => { if (document.hidden) flushDraft(); };
    window.addEventListener("pagehide", leaving);
    window.addEventListener("beforeunload", leaving);
    document.addEventListener("visibilitychange", hidden);
    return () => { window.removeEventListener("pagehide", leaving); window.removeEventListener("beforeunload", leaving); document.removeEventListener("visibilitychange", hidden); };
  }, [flushDraft]);
  const carryDraftToNewConversation = React.useCallback((submission?: { id: string; text: string; attachments: PendingAttachment[] }) => {
    const current = latestStateRef.current;
    const targetKey = resolveConversationComposerKey(null, submission?.id);
    if (current.conversationKey === targetKey || (!submission && !hasComposerContent(current))) return;
    carryDraftRef.current = {
      storageKey,
      conversationKey: current.conversationKey,
      targetKey,
      draft: submission?.text ?? current.draft,
      // The old composer owns its preview URLs; the new draft uses saved files.
      attachments: (submission?.attachments ?? current.attachments).map((item) => ({ ...item, previewURL: undefined })),
    };
    if (persistenceEnabled) {
      flushPendingPersistence();
      ComposerStorageOps.writeEntry(storageKey, current.conversationKey, current.draft, current.attachments);
      if (submission) ComposerStorageOps.writeEntry(storageKey, targetKey, carryDraftRef.current.draft, carryDraftRef.current.attachments);
    }
  }, [flushPendingPersistence, persistenceEnabled, storageKey]);

  const restoreSubmittedDraft = React.useCallback<RestoreSubmittedDraft>((revision, draft, attachments, targetConversationID) => {
    if (revision !== composerRevisionRef.current) return false;
    const targetKey = targetConversationID === undefined
      ? conversationKey
      : resolveConversationComposerKey(targetConversationID, newDraftID);
    const latest = latestStateRef.current;
    if (targetKey !== conversationKey && latest.conversationKey === targetKey
      && (latest.draft || latest.attachments.length > 0)) return false;
    composerRevisionRef.current++;
    setHydratedConversationKey(targetKey);
    setHydratedStorageKey(storageKey);
    latestStateRef.current = { conversationKey: targetKey, draft, attachments };
    if (persistenceEnabled) pendingPersistenceRef.current = { ...latestStateRef.current, storageKey };
    setState({ conversationKey: targetKey, draft, attachments });
    return true;
  }, [conversationKey, newDraftID, persistenceEnabled, storageKey]);

  const setDraft = React.useCallback((value: React.SetStateAction<string>) => {
    composerRevisionRef.current++;
    setHydratedConversationKey(conversationKey);
    setHydratedStorageKey(storageKey);
    const previous = latestStateRef.current.conversationKey === conversationKey ? latestStateRef.current : createEmptyComposerState(conversationKey);
    const next = { ...previous, draft: typeof value === "function" ? value(previous.draft) : value };
    latestStateRef.current = next;
    if (persistenceEnabled) pendingPersistenceRef.current = { ...next, storageKey };
    setState(next);
  }, [conversationKey, persistenceEnabled, storageKey]);

  const updateAttachmentStatuses = React.useCallback((value: React.SetStateAction<PendingAttachment[]>) => {
    if (latestStateRef.current.conversationKey !== conversationKey) return;
    setHydratedConversationKey(conversationKey);
    setHydratedStorageKey(storageKey);
    const previous = latestStateRef.current.conversationKey === conversationKey ? latestStateRef.current : createEmptyComposerState(conversationKey);
    const next = { ...previous, attachments: typeof value === "function" ? value(previous.attachments) : value };
    latestStateRef.current = next;
    if (persistenceEnabled) pendingPersistenceRef.current = { ...next, storageKey };
    setState(next);
  }, [conversationKey, persistenceEnabled, storageKey]);

  const setAttachments = React.useCallback<React.Dispatch<React.SetStateAction<PendingAttachment[]>>>((value) => {
    composerRevisionRef.current++;
    updateAttachmentStatuses(value);
  }, [updateAttachmentStatuses]);

  const appendAttachmentsForKey = React.useCallback((targetConversationKey: string, items: PendingAttachment[]) => {
    if (items.length === 0 || activeStorageKeyRef.current !== storageKey) {
      return;
    }

    if (persistenceEnabled) {
      // Upload completion and navigation can share a React render batch. Commit
      // the file references now, even for the visible draft, before hydration
      // can replace its queued state. Drain old snapshots first so they cannot
      // overwrite the completed upload later. Explicit removals still replace
      // the attachment list; storage writes must not unconditionally union it.
      flushPendingPersistence();
      const latest = latestStateRef.current;
      if (latest.conversationKey === targetConversationKey) {
        const completed = mergeAttachmentsByFileID(completedUploadsRef.current.get(latest) ?? [], items);
        completedUploadsRef.current.set(latest, completed);
        ComposerStorageOps.writeEntry(storageKey, targetConversationKey, latest.draft,
          mergeAttachmentsByFileID(latest.attachments, completed));
      } else {
        ComposerStorageOps.appendAttachments(storageKey, targetConversationKey, items);
      }
    }

    // Upload callbacks can outlive the conversation that started them.
    // Read the committed active key instead of that callback's old closure.
    if (latestStateRef.current.conversationKey === targetConversationKey) {
      composerRevisionRef.current++;
      setHydratedConversationKey(targetConversationKey);
      setHydratedStorageKey(storageKey);
      const previous = latestStateRef.current.conversationKey === targetConversationKey ? latestStateRef.current : createEmptyComposerState(targetConversationKey);
      const next = { ...previous, attachments: mergeAttachmentsByFileID(previous.attachments, items) };
      latestStateRef.current = next;
      setState(next);
      return;
    }

  }, [flushPendingPersistence, persistenceEnabled, storageKey]);

  return {
    conversationKey: visibleState.conversationKey,
    draft: visibleState.draft,
    attachments: visibleState.attachments,
    setDraft,
    setAttachments,
    updateAttachmentStatuses,
    appendAttachmentsForKey,
    getComposerRevision,
    restoreSubmittedDraft,
    carryDraftToNewConversation,
    flushDraft,
  };
}
