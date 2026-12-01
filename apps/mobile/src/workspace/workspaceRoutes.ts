export const workspaceRoutes = {
  chat: "/chat",
  history: "/recent",
  files: "/files",
  knowledgeBases: "/knowledge-bases",
  library: "/library",
  settings: "/settings/general",
  account: "/settings/account",
  administration: "/admin",
} as const;

export function workspaceConversationPath(id: string): string {
  return `/chat?conversation_id=${encodeURIComponent(id)}`;
}

export function workspaceProjectPath(id: string): string {
  return `/chat?project_id=${encodeURIComponent(id)}`;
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

export function buildWorkspaceURL(origin: string, path: string): string | null {
  const trusted = httpOrigin(origin);
  if (!trusted || !path.startsWith("/") || path.startsWith("//") || /[\u0000-\u0020\\]/.test(path)) return null;
  return `${trusted}${path}`;
}

const sectionTitles = new Map([
  ["admin", "管理后台"],
  ["auth", "账号授权"],
  ["chat", "对话"],
  ["files", "文件"],
  ["import", "导入模型"],
  ["knowledge-bases", "知识库"],
  ["library", "指令库"],
  ["login", "登录"],
  ["recent", "最近对话"],
  ["settings", "设置"],
  ["share", "分享对话"],
]);

export function workspaceRouteDetails(url: string): { title: string; conversationID: string | null } {
  const parsed = new URL(url);
  const section = parsed.pathname.split("/")[1];
  const conversationID = section === "chat" ? parsed.searchParams.get("conversation_id") || null : null;
  const title = section === "chat" && !conversationID && parsed.searchParams.has("project_id")
    ? "项目"
    : sectionTitles.get(section) || "对话";
  return { title, conversationID };
}
