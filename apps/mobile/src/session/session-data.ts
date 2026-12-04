import type { AnnouncementResponse, ConversationProjectResponse } from "@deeix/api-contract";
import { useEffect, useSyncExternalStore } from "react";
import { readData } from "./host";
import { sessionReadStore } from "./session-read-cache";
import type { MobileSession } from "./types";

const ttl = 60_000;
const noSubscription = () => () => {};
const noProjects: ConversationProjectResponse[] = [];
const noAnnouncements: AnnouncementResponse[] = [];

export function useSessionRead<T>(store: ReturnType<typeof sessionReadStore<T>>, enabled = true) {
  const snapshot = useSyncExternalStore(enabled ? store.subscribe : noSubscription, store.read);
  useEffect(() => { if (enabled) void store.load(); }, [enabled, store]);
  return snapshot;
}

export function useSessionProjects(session: MobileSession, enabled = true) {
  const store = sessionReadStore(session, "projects", (signal) => session.request("/api/v1/conversation-projects?status=all", { signal })
    .then(readData<ConversationProjectResponse[]>).then((rows) => rows ?? []), { ttl });
  const snapshot = useSessionRead(store, enabled);
  return { ...snapshot, rows: snapshot.value ?? noProjects, refresh: store.refresh };
}

export function useSessionFeaturePolicy(session: MobileSession, enabled = true) {
  const store = sessionReadStore(session, "featurePolicy", (signal) => session.request("/api/v1/settings/feature-policy", { signal })
    .then(readData<{ knowledgeBaseEnabled?: boolean }>), { ttl });
  return useSessionRead(store, enabled).value;
}

function announcementStore(session: MobileSession, includeDismissed: boolean) {
  const path = includeDismissed ? "/api/v1/announcements?include_dismissed=true" : "/api/v1/announcements";
  return sessionReadStore(session, includeDismissed ? "announcements" : "announcementBadge", (signal) => session.request(path, { signal })
    .then(readData<AnnouncementResponse[]>).then((rows) => rows ?? []), { ttl });
}

export function useSessionAnnouncements(session: MobileSession, includeDismissed: boolean, enabled = true) {
  const store = announcementStore(session, includeDismissed);
  const snapshot = useSessionRead(store, enabled);
  return { ...snapshot, rows: snapshot.value ?? noAnnouncements, refresh: store.refresh };
}

export async function refreshSessionAnnouncements(session: MobileSession, includeDismissed: boolean) {
  const store = announcementStore(session, includeDismissed);
  await store.refresh();
  const { value, error } = store.read();
  if (error !== undefined) throw error;
  return value ?? noAnnouncements;
}

export function recordClosedAnnouncements(session: MobileSession, closed: AnnouncementResponse[]) {
  if (!closed.length || !session.sessionID) return;
  const versions = new Map(closed.map((item) => [item.id, item.updatedAt]));
  const closedAt = new Date().toISOString();
  const update = (items: AnnouncementResponse[]) => items.map((item) =>
    versions.get(item.id) === item.updatedAt ? { ...item, closedAt } : item);
  announcementStore(session, false).update(update);
  announcementStore(session, true).update(update);
}

export function recordDismissedAnnouncements(session: MobileSession, dismissed: AnnouncementResponse[]) {
  if (!dismissed.length || !session.sessionID) return;
  const versions = new Map(dismissed.map((item) => [item.id, item.updatedAt]));
  announcementStore(session, false).update((items) => items.filter((item) => versions.get(item.id) !== item.updatedAt));
}
