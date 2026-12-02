import {
  resolveAdminSectionFromPath,
  resolveSettingsSectionFromPath,
  type AdminSection,
  type SettingsSection,
} from "@deeix/core";

export const workspaceRoutes = {
  recent: "/recent",
  files: "/files",
  knowledgeBases: "/knowledge-bases",
  library: "/library",
  settings: "/settings",
  administration: "/admin",
  projects: "/projects",
} as const;

export type NativeSectionRoute =
  | { area: "settings"; section: SettingsSection | null; openPlans?: boolean }
  | { area: "admin"; section: AdminSection | null };

export type NativeResourceRoute =
  | { area: "recent"; starred: boolean }
  | { area: "files"; fileID?: string }
  | { area: "knowledge-bases" }
  | { area: "library" }
  | { area: "projects"; projectID?: string; create?: boolean };

export type NativeWorkspaceRoute = NativeSectionRoute | NativeResourceRoute;

export function resolveNativeWorkspaceRoute(path: string): NativeWorkspaceRoute | null {
  const [pathname, search] = path.split("#", 1)[0].split("?", 2);
  const normalized = pathname.replace(/\/$/, "");
  const { settings, administration } = workspaceRoutes;
  if (pathname === settings || pathname.startsWith(settings + "/")) {
    const section = resolveSettingsSectionFromPath(pathname, settings)?.id ?? null;
    if (section === "subscription" && new URLSearchParams(search).get("view") === "plans") {
      return { area: "settings", section, openPlans: true };
    }
    return { area: "settings", section };
  }
  if (pathname === administration || pathname.startsWith(administration + "/")) {
    return { area: "admin", section: resolveAdminSectionFromPath(pathname, administration)?.id ?? null };
  }
  switch (normalized) {
    case workspaceRoutes.recent:
      return { area: "recent", starred: new URLSearchParams(search).get("starred") === "true" };
    case workspaceRoutes.files:
      return { area: "files", fileID: new URLSearchParams(search).get("file")?.trim() || undefined };
    case workspaceRoutes.projects: {
      const params = new URLSearchParams(search);
      const projectID = params.get("project")?.trim() || undefined;
      return !projectID && params.get("create") === "true" ? { area: "projects", create: true } : { area: "projects", projectID };
    }
    case workspaceRoutes.knowledgeBases:
      return { area: "knowledge-bases" };
    case workspaceRoutes.library:
      return { area: "library" };
    default:
      return null;
  }
}

// React Native's legacy URL implementation does not consistently normalize the
// authority. Match the complete authority before comparing it with the session.
export function httpOrigin(value: string): string | null {
  if (/[\u0000-\u0020\\]/.test(value)) return null;
  const match = /^(https?):\/\/([^/?#]+)(?=[/?#]|$)/i.exec(value);
  if (!match || !/^(?:\[[\da-f:.]+\]|[\p{L}\p{N}.-]+)(?::\d+)?$/iu.test(match[2])) return null;
  const protocol = match[1].toLowerCase();
  const authority = match[2].toLowerCase().replace(protocol === "https" ? /:443$/ : /:80$/, "");
  return `${protocol}://${authority}`;
}
