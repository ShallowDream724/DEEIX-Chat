import type { Feature } from "./capabilities.ts";

type WorkspaceSection = { id: string; href: string; feature?: Feature };

export const SETTINGS_SECTIONS = [
  { id: "general", labelKey: "general", href: "/general" },
  { id: "chat", labelKey: "chat", href: "/chat" },
  { id: "models", labelKey: "models", href: "/models", feature: "multiUser" },
  { id: "subscription", labelKey: "subscription", href: "/subscription", feature: "billingGating" },
  { id: "account", labelKey: "account", href: "/account" },
  // Network availability depends on the client shell.
  { id: "network", labelKey: "network", href: "/network" },
  { id: "about", labelKey: "about", href: "/about" },
] as const satisfies readonly (WorkspaceSection & { labelKey: string })[];

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];
export const DEFAULT_SETTINGS_SECTION: SettingsSection = "general";

export const ADMIN_SECTIONS = [
  { id: "statistics", label: "Statistics", href: "/statistics" },
  { id: "users", label: "Accounts", href: "/users", feature: "multiUser" },
  { id: "groups", label: "Permission Groups", href: "/groups", feature: "multiUser" },
  { id: "upstreams", label: "Upstreams", href: "/upstreams" },
  { id: "models", label: "Models", href: "/models" },
  { id: "tools", label: "Tools", href: "/tools" },
  { id: "speech", label: "Speech", href: "/speech" },
  { id: "vision", label: "Image understanding", href: "/vision" },
  { id: "billing", label: "Billing", href: "/billing" },
  { id: "announcements", label: "Announcements", href: "/announcements", feature: "announcements" },
  { id: "logs", label: "Logs", href: "/logs" },
  { id: "content-moderation", label: "Content moderation", href: "/content-moderation", feature: "contentModeration" },
  { id: "login", label: "Login & auth", href: "/login", feature: "identityProviders" },
  { id: "conversation", label: "Conversation", href: "/conversation" },
  { id: "files", label: "Files & retrieval", href: "/files" },
  { id: "knowledge-bases", label: "Knowledge bases", href: "/knowledge-bases" },
  { id: "user-keys", label: "User model providers", href: "/user-keys", feature: "multiUser" },
  { id: "about", label: "About", href: "/about" },
] as const satisfies readonly (WorkspaceSection & { label: string })[];

export type AdminSection = (typeof ADMIN_SECTIONS)[number]["id"];
export const DEFAULT_ADMIN_SECTION: AdminSection = "statistics";

function resolveSectionFromPath<T extends WorkspaceSection>(sections: readonly T[], pathname: string, basePath: string): T | null {
  const base = basePath.replace(/\/$/, "");
  return sections.find((entry) => {
    const href = `${base}${entry.href}`;
    return pathname === href || pathname.startsWith(`${href}/`);
  }) ?? null;
}

export function resolveSettingsSectionFromPath(pathname: string, basePath: string) {
  return resolveSectionFromPath(SETTINGS_SECTIONS, pathname, basePath);
}

export function resolveAdminSectionFromPath(pathname: string, basePath: string) {
  return resolveSectionFromPath(ADMIN_SECTIONS, pathname, basePath);
}
