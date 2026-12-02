import type { ConversationProjectResponse, ConversationResponse, CreateConversationProjectRequest, KnowledgeBaseResponse,
  PublicModelResponse, ReorderConversationProjectsRequest, SkillSummaryResponse, ToolListResponse, UpdateConversationProjectRequest } from "@deeix/api-contract";
import { useCallback, useState } from "react";
import { Alert } from "react-native";
import { useSessionProjects } from "../../session/session-data";
import type { MobileSession } from "../../session/types";
import { WorkspaceLayout } from "../workspace-layout";
import {
  CollectionState, ResourceButton, ResourceContent, ResourceInput, ResourcePanel, ResourceRow, ResourceSwitch, ResourceText, ResourceToolbar,
  resourceQuery, resourceRequest, useCollection, useResourceAction, type Page,
} from "./resource-ui";

const projectsPath = "/conversation-projects";
const pageSize = 30;
type ProjectDraft = Required<Pick<CreateConversationProjectRequest,
  "name" | "systemPrompt" | "description" | "defaultModel" | "mcpDefaultMode" | "defaultMCPToolIDs" | "defaultSkillIDs" | "defaultKnowledgeBaseIDs">>;
type OptionKind = "models" | "skills" | "tools" | "knowledge";
const optionTitle = { models: "默认模型", skills: "默认技能", tools: "MCP 工具", knowledge: "默认知识库" };
const blankDraft: ProjectDraft = { name: "", description: "", systemPrompt: "", defaultModel: "", mcpDefaultMode: "inherit",
  defaultMCPToolIDs: [], defaultSkillIDs: [], defaultKnowledgeBaseIDs: [] };

export function NativeProjects({ session, initialProjectID, onBack, onConversation, onNewConversation }: {
  session: MobileSession; initialProjectID?: string; onBack: () => void;
  onConversation: (id: string, project: ConversationProjectResponse) => void; onNewConversation: (project: ConversationProjectResponse) => void;
}) {
  const english = session.user.locale === "en-US";
  const [projectID, setProjectID] = useState(initialProjectID);
  const [draft, setDraft] = useState<ProjectDraft>();
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState(false);
  const action = useResourceAction();
  const collection = useSessionProjects(session);
  const loading = collection.loading || collection.value === undefined && collection.error === undefined;
  const loadError = collection.error instanceof Error ? collection.error.message : collection.error ? "无法读取项目。" : "";
  const current = collection.rows.find((project) => project.publicID === projectID);
  const visible = collection.rows.filter((project) => (project.status === "archived") === archived
    && (!query.trim() || (project.name + "\n" + project.description).toLowerCase().includes(query.trim().toLowerCase())));
  const projectEndpoint = current ? `${projectsPath}/${encodeURIComponent(current.publicID)}` : projectsPath;

  function edit() {
    action.clearError();
    setDraft(current ? {
      name: current.name, description: current.description ?? "", systemPrompt: current.systemPrompt ?? "", defaultModel: current.defaultModel ?? "",
      mcpDefaultMode: current.mcpDefaultMode === "custom" ? "custom" : "inherit", defaultMCPToolIDs: current.defaultMCPToolIDs ?? [],
      defaultSkillIDs: current.defaultSkillIDs ?? [], defaultKnowledgeBaseIDs: current.defaultKnowledgeBaseIDs ?? [],
    } : blankDraft);
  }
  async function save() {
    if (!draft?.name.trim()) return;
    const payload: CreateConversationProjectRequest = { ...draft,
      name: draft.name.trim(), description: draft.description.trim(), systemPrompt: draft.systemPrompt.trim(),
      defaultMCPToolIDs: draft.mcpDefaultMode === "custom" ? draft.defaultMCPToolIDs : [],
    };
    const success = await action.run(async (signal) => {
      const updated = await resourceRequest<ConversationProjectResponse>(session, projectEndpoint, signal, current ? "PATCH" : "POST", payload);
      if (!signal.aborted) setProjectID(updated.publicID);
    });
    if (success) { setDraft(undefined); void collection.refresh(); }
  }
  async function status(project: ConversationProjectResponse) {
    const body: Partial<UpdateConversationProjectRequest> = { status: project.status === "archived" ? "active" : "archived" };
    const success = await action.run((signal) => resourceRequest(session, projectEndpoint, signal, "PATCH", body));
    if (success) void collection.refresh();
  }
  function remove(project: ConversationProjectResponse, deleteConversations: boolean, deleteFiles: boolean) {
    Alert.alert("删除项目", deleteConversations
      ? `删除“${project.name}”及其中的会话${deleteFiles ? "，并删除不再被引用的附件" : ""}？`
      : `删除“${project.name}”？项目中的会话将移至默认列表。`, [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => void action.run((signal) => resourceRequest(session,
        projectEndpoint + resourceQuery({ delete_conversations: deleteConversations ? "true" : undefined, delete_files: deleteFiles ? "true" : undefined }),
        signal, "DELETE",
      )).then((success) => { if (success) { setProjectID(undefined); void collection.refresh(); } }) },
    ]);
  }
  async function reorder(project: ConversationProjectResponse, step: number) {
    const ids = collection.rows.filter((row) => row.status === "active").map((row) => row.publicID);
    const from = ids.indexOf(project.publicID);
    const to = from + step;
    if (from < 0 || to < 0 || to >= ids.length) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    const payload: ReorderConversationProjectsRequest = { projectIDs: ids };
    const success = await action.run((signal) => resourceRequest(session, projectsPath + "/reorder", signal, "POST", payload));
    if (success) void collection.refresh();
  }

  const activeIDs = collection.rows.filter((row) => row.status === "active").map((row) => row.publicID);
  const offset = current ? activeIDs.indexOf(current.publicID) : -1;
  return <WorkspaceLayout title={current?.name ?? (english ? "Projects" : "项目")} english={english}
    onBack={projectID ? () => setProjectID(undefined) : onBack}>
    {current ? <ResourceContent>
      {!!current.description && <ResourceText muted>{current.description}</ResourceText>}
      {!draft && action.error && <ResourceText error>{action.error}</ResourceText>}
      <ResourceToolbar>
        {current.status === "active" && <ResourceButton label="项目内新对话" primary disabled={action.busy} onPress={() => onNewConversation(current)} />}
        <ResourceButton label="编辑项目" disabled={action.busy} onPress={edit} />
        <ResourceButton label={current.status === "archived" ? "恢复项目" : "归档项目"} disabled={action.busy} onPress={() => void status(current)} />
        <ResourceButton label="删除项目" danger disabled={action.busy} onPress={() => setDeleting(true)} />
        <ResourceButton label="刷新项目" disabled={loading || action.busy} onPress={() => void collection.refresh()} />
      </ResourceToolbar>
      {loadError && <ResourceText error>{loadError}</ResourceText>}
      {offset >= 0 && activeIDs.length > 1 && <ResourceToolbar>
        {offset > 0 && <ResourceButton label="在列表上移" disabled={action.busy} onPress={() => void reorder(current, -1)} />}
        {offset < activeIDs.length - 1 && <ResourceButton label="在列表下移" disabled={action.busy} onPress={() => void reorder(current, 1)} />}
      </ResourceToolbar>}
      <ProjectChats session={session} id={current.publicID} onOpen={(id) => onConversation(id, current)} />
    </ResourceContent> : <ResourceContent>
      <ResourceInput placeholder="搜索项目" value={query} onChangeText={setQuery} returnKeyType="search" />
      <ResourceToolbar>
        <ResourceButton label="项目" primary={!archived} onPress={() => setArchived(false)} />
        <ResourceButton label="已归档" primary={archived} onPress={() => setArchived(true)} />
        <ResourceButton label="新建项目" disabled={action.busy} onPress={edit} />
        <ResourceButton label="刷新" disabled={loading || action.busy} onPress={() => void collection.refresh()} />
      </ResourceToolbar>
      {projectID && !loading && !loadError && <ResourceText error>找不到此项目。</ResourceText>}
      {visible.map((project) => <ResourceRow key={project.publicID} title={project.name} detail={project.description}
        onPress={() => { action.clearError(); setProjectID(project.publicID); }} />)}
      <CollectionState busy={loading} error={loadError} empty={!visible.length} emptyLabel="暂无项目" retry={() => void collection.refresh()} />
    </ResourceContent>}
    {draft && <ProjectEditor session={session} draft={draft} edit={Boolean(current)} onChange={setDraft}
      onClose={() => { if (!action.busy) setDraft(undefined); }} onSave={() => void save()} busy={action.busy} error={action.error} />}
    {current && deleting && <ProjectDelete onClose={() => setDeleting(false)}
      onConfirm={(chats, files) => { setDeleting(false); remove(current, chats, files); }} />}
  </WorkspaceLayout>;
}

function ProjectChats({ session, id, onOpen }: { session: MobileSession; id: string; onOpen: (id: string) => void }) {
  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<ConversationResponse>>(
    session, "/conversations" + resourceQuery({ status: "active", project: id, page, page_size: pageSize }), signal,
  ), [session, id]);
  const collection = useCollection<ConversationResponse>(load);
  return <>
    {collection.rows.map((chat) => <ResourceRow title={chat.title || "新对话"} key={chat.publicID}
      onPress={() => onOpen(chat.publicID)} />)}
    <CollectionState busy={collection.busy} error={collection.error} empty={!collection.rows.length} emptyLabel="项目中暂无对话"
      retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
  </>;
}

function ProjectDelete({ onClose, onConfirm }: { onClose: () => void; onConfirm: (chats: boolean, files: boolean) => void }) {
  const [chats, setChats] = useState(false);
  const [files, setFiles] = useState(false);
  return <ResourcePanel title="删除项目" onClose={onClose}>
    <ResourceSwitch label="同时删除项目内的对话" value={chats} onChange={(next) => { setChats(next); if (!next) setFiles(false); }} />
    {chats && <ResourceSwitch label="删除不再被引用的附件" value={files} onChange={setFiles} />}
    <ResourceButton label="继续" danger onPress={() => onConfirm(chats, files)} />
  </ResourcePanel>;
}

function ProjectEditor({ session, draft, edit, onChange, busy, error, onClose, onSave }: {
  session: MobileSession; draft: ProjectDraft; edit: boolean; onChange: (draft: ProjectDraft) => void;
  busy: boolean; error: string; onClose: () => void; onSave: () => void;
}) {
  const [options, setOptions] = useState<OptionKind>();
  const selection = {
    models: draft.defaultModel ? [draft.defaultModel] : [],
    skills: draft.defaultSkillIDs.map(String),
    tools: draft.defaultMCPToolIDs.map(String),
    knowledge: draft.defaultKnowledgeBaseIDs,
  };
  const saveSelection = (kind: OptionKind, next: string[]) => {
    if (kind === "models") onChange({ ...draft, defaultModel: next[0] ?? "" });
    else if (kind === "skills") onChange({ ...draft, defaultSkillIDs: next.map(Number) });
    else if (kind === "tools") onChange({ ...draft, defaultMCPToolIDs: next.map(Number) });
    else onChange({ ...draft, defaultKnowledgeBaseIDs: next });
  };
  if (options) return <ProjectOptions key={options} session={session} kind={options} initial={selection[options]}
    onClose={() => setOptions(undefined)} onDone={(next) => { saveSelection(options, next); setOptions(undefined); }} />;
  return <ResourcePanel title={edit ? "编辑项目" : "新建项目"} onClose={onClose}>
    <ResourceInput label="项目名称" value={draft.name} maxLength={80} onChangeText={(name) => onChange({ ...draft, name })} />
    <ResourceInput label="描述" value={draft.description} maxLength={255} onChangeText={(description) => onChange({ ...draft, description })} />
    <ResourceInput label="系统提示词" value={draft.systemPrompt} maxLength={12000} multiline onChangeText={(systemPrompt) => onChange({ ...draft, systemPrompt })} />
    <ResourceRow title="默认模型" detail={draft.defaultModel || "沿用全局设置"} onPress={() => setOptions("models")} />
    <ResourceRow title="默认技能" detail={String(draft.defaultSkillIDs.length)} onPress={() => setOptions("skills")} />
    <ResourceRow title="默认知识库" detail={String(draft.defaultKnowledgeBaseIDs.length)} onPress={() => setOptions("knowledge")} />
    <ResourceSwitch label="自定义默认 MCP 工具" value={draft.mcpDefaultMode === "custom"}
      onChange={(checked) => onChange({ ...draft, mcpDefaultMode: checked ? "custom" : "inherit" })} />
    {draft.mcpDefaultMode === "custom" && <ResourceRow title="选择 MCP 工具" detail={String(draft.defaultMCPToolIDs.length)} onPress={() => setOptions("tools")} />}
    {error && <ResourceText error>{error}</ResourceText>}
    <ResourceButton label="保存" primary disabled={busy || !draft.name.trim()} onPress={onSave} />
  </ResourcePanel>;
}

type Option = { id: string; title: string; detail?: string };
async function loadOptions(session: MobileSession, kind: OptionKind, page: number, q: string, signal: AbortSignal): Promise<Page<Option>> {
  const filter = resourceQuery({ page, page_size: pageSize, q, enabled: "true" });
  if (kind === "models") {
    const items = await resourceRequest<PublicModelResponse[]>(session, "/models", signal);
    const results = (items ?? []).map((item) => ({ id: item.platformModelName, title: item.platformModelName }));
    return { results, total: results.length };
  }
  if (kind === "tools") {
    const { results: items } = await resourceRequest<ToolListResponse>(session, "/mcp/tools", signal);
    const results = (items ?? []).map((item) => ({ id: String(item.id), title: item.displayName || item.name,
      detail: [item.name, item.serverName].filter(Boolean).join(" · ") }));
    return { results, total: results.length };
  }
  if (kind === "skills") {
    const result = await resourceRequest<Page<SkillSummaryResponse>>(session, "/skills" + filter, signal);
    return { results: result.results?.map((item) => ({ id: String(item.id), title: item.trigger || item.title })), total: result.total };
  }
  const result = await resourceRequest<Page<KnowledgeBaseResponse>>(session, "/knowledge-bases" + filter, signal);
  return { results: result.results?.map((item) => ({ id: item.publicID, title: item.name, detail: item.description })), total: result.total };
}

function ProjectOptions({ session, kind, initial, onClose, onDone }: {
  session: MobileSession; kind: OptionKind; initial: string[]; onClose: () => void; onDone: (ids: string[]) => void;
}) {
  const [selected, setSelected] = useState(initial);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const single = kind === "models";
  const limit = kind === "knowledge" ? 8 : single ? 1 : 128;
  const localSearch = kind === "models" || kind === "tools";
  const serverQuery = localSearch ? "" : query;
  const load = useCallback((page: number, signal: AbortSignal) => loadOptions(session, kind, page, serverQuery, signal), [session, kind, serverQuery]);
  const collection = useCollection<Option>(load);
  const rows = localSearch && text.trim()
    ? collection.rows.filter((item) => (item.title + " " + (item.detail ?? "")).toLowerCase().includes(text.trim().toLowerCase()))
    : collection.rows;
  function toggle(id: string) {
    setSelected((old) => old.includes(id) ? old.filter((item) => item !== id)
      : single ? [id] : old.length < limit ? [...old, id] : old);
  }
  return <ResourcePanel title={optionTitle[kind]} onClose={onClose}>
    <ResourceInput value={text} onChangeText={setText} placeholder="搜索" onSubmitEditing={() => setQuery(text.trim())} returnKeyType="search" />
    <ResourceToolbar>
      {!localSearch && <ResourceButton label="搜索" onPress={() => setQuery(text.trim())} />}
      <ResourceButton label="清空选择" disabled={!selected.length} onPress={() => setSelected([])} />
      <ResourceButton label="确认" primary onPress={() => onDone(selected)} />
    </ResourceToolbar>
    {rows.map((item) => <ResourceSwitch key={item.id} label={item.title} value={selected.includes(item.id)}
      onChange={() => toggle(item.id)} disabled={!single && selected.length >= limit && !selected.includes(item.id)} />)}
    <CollectionState busy={collection.busy} error={collection.error} empty={!rows.length} emptyLabel="暂无可选项"
      retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
  </ResourcePanel>;
}
