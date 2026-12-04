import type { ConversationProjectResponse, ConversationResponse, CreateConversationProjectRequest, KnowledgeBaseResponse,
  PublicModelResponse, ReorderConversationProjectsRequest, SkillSummaryResponse, ToolListResponse, UpdateConversationProjectRequest } from "@deeix/api-contract";
import { Archive, ArchiveRestore, ArrowDown, ArrowLeft, ArrowUp, ChevronRight, Ellipsis, Folder, MessageCircle, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, BackHandler, FlatList, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSessionFeaturePolicy, useSessionProjects } from "../../session/session-data";
import { invalidateSessionReads } from "../../session/session-read-cache";
import type { MobileSession } from "../../session/types";
import { SettingDialog, SettingInput, SettingsLocale } from "../../settings/controls";
import { SettingsDropdown } from "../../settings/settings-layout";
import { useMobileTheme } from "../../theme/mobile-theme";
import { ResourcePageAction, ResourcePageHeader, ResourceSearch, ResourceTabs } from "./resource-page";
import {
  CollectionState, ResourceButton, ResourceEmpty, ResourceEntry, ResourceIcon, ResourceRow, ResourceSwitch, ResourceText, ResourceToolbar,
  resourceQuery, resourceRequest, useCollection, useResourceAction, type Page,
} from "./resource-ui";

const projectsPath = "/conversation-projects";
const pageSize = 30;
type ProjectDraft = Required<Pick<CreateConversationProjectRequest,
  "name" | "systemPrompt" | "description" | "defaultModel" | "mcpDefaultMode" | "defaultMCPToolIDs" | "defaultSkillIDs" | "defaultKnowledgeBaseIDs">>;
type OptionKind = "models" | "skills" | "tools" | "knowledge";
const optionTitles = {
  models: ["默认模型", "Default model"], skills: ["默认技能", "Default skills"],
  tools: ["MCP 工具", "MCP tools"], knowledge: ["默认知识库", "Default knowledge bases"],
} as const;
const blankDraft: ProjectDraft = { name: "", description: "", systemPrompt: "", defaultModel: "", mcpDefaultMode: "inherit",
  defaultMCPToolIDs: [], defaultSkillIDs: [], defaultKnowledgeBaseIDs: [] };

export function NativeProjects({ session, initialProjectID, initialCreate, onBack, onConversation, onNewConversation }: {
  session: MobileSession; initialProjectID?: string; initialCreate?: boolean; onBack: () => void;
  onConversation: (id: string, project: ConversationProjectResponse) => void; onNewConversation: (project: ConversationProjectResponse) => void;
}) {
  const english = session.user.locale === "en-US";
  const t = (zh: string, en: string) => english ? en : zh;
  const { colors } = useMobileTheme();
  const { width } = useWindowDimensions();
  const [projectID, setProjectID] = useState(initialProjectID);
  const [newProject, setNewProject] = useState<ConversationProjectResponse>();
  const [draft, setDraft] = useState<ProjectDraft | undefined>(initialCreate ? blankDraft : undefined);
  const [archived, setArchived] = useState(false);
  const [query, setQuery] = useState("");
  const [deleting, setDeleting] = useState(false);
  const action = useResourceAction();
  const collection = useSessionProjects(session);
  const loading = collection.loading || collection.value === undefined && collection.error === undefined;
  const loadError = collection.error instanceof Error ? collection.error.message : collection.error ? t("无法读取项目。", "Could not load projects.") : "";
  const current = collection.rows.find((project) => project.publicID === projectID) ??
    (newProject?.publicID === projectID ? newProject : undefined);
  const term = query.trim().toLowerCase();
  const visible = collection.rows.filter((project) => (project.status === "archived") === archived
    && (!term || (project.name + "\n" + (project.description ?? "")).toLowerCase().includes(term)));
  const projectEndpoint = current ? `${projectsPath}/${encodeURIComponent(current.publicID)}` : projectsPath;

  function refreshAfterWrite() {
    invalidateSessionReads(session, ["projects"]);
    void collection.refresh();
  }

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
      if (!signal.aborted) {
        if (!current) setNewProject(updated);
        setProjectID(updated.publicID);
      }
    });
    if (success) { setDraft(undefined); refreshAfterWrite(); }
  }
  async function status(project: ConversationProjectResponse) {
    const body: Partial<UpdateConversationProjectRequest> = { status: project.status === "archived" ? "active" : "archived" };
    const success = await action.run((signal) => resourceRequest(session, projectEndpoint, signal, "PATCH", body));
    if (success) refreshAfterWrite();
  }
  function remove(project: ConversationProjectResponse, deleteConversations: boolean, deleteFiles: boolean) {
    Alert.alert(t("删除项目", "Delete project"), deleteConversations
      ? t(`删除“${project.name}”及其中的会话${deleteFiles ? "，并删除不再被引用的附件" : ""}？`,
        `Delete “${project.name}” and its conversations${deleteFiles ? ", along with unreferenced attachments" : ""}?`)
      : t(`删除“${project.name}”？项目中的会话将移至默认列表。`, `Delete “${project.name}”? Its conversations will move to the default list.`), [
      { text: t("取消", "Cancel"), style: "cancel" },
      { text: t("删除", "Delete"), style: "destructive", onPress: () => void action.run((signal) => resourceRequest(session,
        projectEndpoint + resourceQuery({ delete_conversations: deleteConversations ? "true" : undefined, delete_files: deleteFiles ? "true" : undefined }),
        signal, "DELETE",
      )).then((success) => { if (success) { setProjectID(undefined); setNewProject(undefined); refreshAfterWrite(); } }) },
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
    if (success) refreshAfterWrite();
  }

  const activeIDs = collection.rows.filter((row) => row.status === "active").map((row) => row.publicID);
  const offset = current ? activeIDs.indexOf(current.publicID) : -1;
  const title = t("项目", "Projects");
  const closeDetail = () => { action.clearError(); setProjectID(undefined); setNewProject(undefined); };
  useEffect(() => {
    if (!projectID) return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => { closeDetail(); return true; });
    return () => listener.remove();
  }, [projectID]);
  const currentArchived = current?.status === "archived";
  return <SettingsLocale.Provider value={english}>
      <View style={[styles.page, width >= 768 && styles.widePage]}>
        {current ? <>
          <ResourcePageHeader title={current.name} leading={<ResourceIcon icon={ArrowLeft} label={t("返回项目列表", "Back to projects")} onPress={closeDetail} />} actions={<>
            {current.status === "active" && <ResourcePageAction icon={Plus} label={t("新建对话", "New chat")} primary
              disabled={action.busy} onPress={() => onNewConversation(current)} />}
            <SettingsDropdown label={t("项目操作", "Project actions")} icon={Ellipsis} iconOnly disabled={action.busy} options={[
              { label: t("编辑项目", "Edit project"), icon: Pencil, action: edit },
              { label: currentArchived ? t("恢复项目", "Restore project") : t("归档项目", "Archive project"),
                icon: currentArchived ? ArchiveRestore : Archive, action: () => void status(current) },
              { label: t("在列表上移", "Move up"), icon: ArrowUp, disabled: offset <= 0, action: () => void reorder(current, -1) },
              { label: t("在列表下移", "Move down"), icon: ArrowDown, disabled: offset < 0 || offset >= activeIDs.length - 1, action: () => void reorder(current, 1) },
              { label: t("刷新项目", "Refresh project"), icon: RefreshCw, disabled: loading, action: () => void collection.refresh() },
              { label: t("删除项目", "Delete project"), icon: Trash2, danger: true, separatorBefore: true, action: () => setDeleting(true) },
            ]} />
          </>} />
          {currentArchived && <ResourceText muted>{t("已归档", "Archived")}</ResourceText>}
          {!!current.description && <ResourceText muted>{current.description}</ResourceText>}
          {!draft && !!action.error && <ResourceText error>{action.error}</ResourceText>}
          {!!loadError && <ResourceText error>{loadError}</ResourceText>}
          <ProjectChats key={current.publicID} session={session} id={current.publicID} onOpen={(id) => onConversation(id, current)} />
        </> : <>
          <ResourcePageHeader title={title} actions={<ResourcePageAction icon={Plus} label={t("新建项目", "New project")}
            primary disabled={action.busy || !!projectID && loading} onPress={edit} />} />
          <ResourceSearch label={t("搜索项目", "Search projects")} value={query} onChange={setQuery} />
          <View style={styles.filterBar}>
            <ResourceTabs label={t("项目状态", "Project status")} value={archived ? "archived" : "active"}
              items={[{ value: "active", label: t("未归档", "Active") }, { value: "archived", label: t("已归档", "Archived") }]}
              onChange={(value) => setArchived(value === "archived")} />
            <ResourceIcon icon={RefreshCw} label={t("刷新", "Refresh")} disabled={loading || action.busy}
              onPress={() => void collection.refresh()} />
          </View>
          {projectID && !loading && !loadError && <ResourceText error>{t("找不到此项目。", "This project could not be found.")}</ResourceText>}
          {!!action.error && !draft && <ResourceText error>{action.error}</ResourceText>}
          <FlatList style={styles.list} data={visible} keyExtractor={(project) => project.publicID} contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
            renderItem={({ item }) => <ResourceEntry title={item.name} icon={item.status === "archived" ? Archive : Folder}
              meta={item.description} compact={!item.description} tail={<ChevronRight size={15} color={colors.subtle} accessible={false} />}
              onPress={() => { action.clearError(); setProjectID(item.publicID); }} />}
            ListEmptyComponent={!loading && !loadError ? <ResourceEmpty
              title={term ? t("没有匹配的项目", "No matching projects") : archived ? t("暂无归档项目", "No archived projects") : t("暂无项目", "No projects yet")} /> : undefined}
            ListFooterComponent={loading || loadError ? <CollectionState busy={loading} error={loadError} empty={false}
              emptyLabel="" retry={() => void collection.refresh()} /> : undefined} />
        </>}
      </View>
      {draft && <ProjectEditor session={session} draft={draft} edit={Boolean(current)} onChange={setDraft}
        onClose={() => { if (!action.busy) setDraft(undefined); }} onSave={() => void save()} busy={action.busy} error={action.error} />}
      {current && deleting && <ProjectDelete english={english} onClose={() => setDeleting(false)}
        onConfirm={(chats, files) => { setDeleting(false); remove(current, chats, files); }} />}
  </SettingsLocale.Provider>;
}

function ProjectChats({ session, id, onOpen }: { session: MobileSession; id: string; onOpen: (id: string) => void }) {
  const english = session.user.locale === "en-US";
  const t = (zh: string, en: string) => english ? en : zh;
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "archived">("all");
  useEffect(() => {
    const timeout = setTimeout(() => setTerm(query.trim()), 250);
    return () => clearTimeout(timeout);
  }, [query]);
  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<ConversationResponse>>(
    session, "/conversations" + resourceQuery({ status, project: id, page, page_size: pageSize, q: term }), signal,
  ), [session, id, status, term]);
  const collection = useCollection<ConversationResponse>(load);
  const formatter = useMemo(() => new Intl.DateTimeFormat(english ? "en-US" : "zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }), [english]);
  return <>
    <ResourceSearch label={t("搜索对话", "Search conversations")} value={query} onChange={setQuery} onSubmit={() => setTerm(query.trim())} />
    <View style={styles.filterBar}>
      <ResourceTabs label={t("对话状态", "Conversation status")} value={status} onChange={setStatus} items={[
        { value: "all", label: t("全部", "All") }, { value: "active", label: t("未归档", "Active") },
        { value: "archived", label: t("已归档", "Archived") },
      ]} />
      <ResourceIcon icon={RefreshCw} label={t("刷新", "Refresh")} disabled={collection.busy} onPress={collection.reload} />
    </View>
    <FlatList style={styles.list} contentContainerStyle={styles.listContent} data={collection.rows}
      keyExtractor={(chat) => chat.publicID} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
      renderItem={({ item }) => {
        const updated = Date.parse(item.updatedAt);
        const meta = [item.status === "archived" ? t("已归档", "Archived") : "", Number.isFinite(updated) ? formatter.format(updated) : ""].filter(Boolean).join(" · ");
        return <ResourceEntry title={item.title?.trim() || t("新对话", "New chat")} icon={MessageCircle} meta={meta}
          onPress={() => onOpen(item.publicID)} />;
      }}
      ListEmptyComponent={!collection.busy && !collection.error ? <ResourceEmpty title={term
        ? t("没有匹配的对话", "No matching conversations") : status === "archived"
          ? t("暂无归档对话", "No archived conversations") : t("项目中暂无对话", "No conversations in this project")} /> : undefined}
      onEndReached={collection.hasMore && !collection.error ? collection.more : undefined} onEndReachedThreshold={.3}
      ListFooterComponent={collection.busy || collection.error || collection.hasMore
        ? <CollectionState busy={collection.busy} error={collection.error} empty={false} emptyLabel=""
          retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} /> : undefined} />
  </>;
}

function ProjectDelete({ english, onClose, onConfirm }: { english: boolean; onClose: () => void; onConfirm: (chats: boolean, files: boolean) => void }) {
  const t = (zh: string, en: string) => english ? en : zh;
  const [chats, setChats] = useState(false);
  const [files, setFiles] = useState(false);
  return <SettingDialog title={t("删除项目", "Delete project")} onClose={onClose}>
    <ResourceSwitch label={t("同时删除项目内的对话", "Also delete this project's conversations")}
      value={chats} onChange={(next) => { setChats(next); if (!next) setFiles(false); }} />
    {chats && <ResourceSwitch label={t("删除不再被引用的附件", "Delete unreferenced attachments")} value={files} onChange={setFiles} />}
    <View style={styles.dialogActions}>
      <ResourcePageAction label={t("取消", "Cancel")} onPress={onClose} />
      <ResourceButton label={t("继续", "Continue")} danger onPress={() => onConfirm(chats, files)} />
    </View>
  </SettingDialog>;
}

function ProjectEditor({ session, draft, edit, onChange, busy, error, onClose, onSave }: {
  session: MobileSession; draft: ProjectDraft; edit: boolean; onChange: (draft: ProjectDraft) => void;
  busy: boolean; error: string; onClose: () => void; onSave: () => void;
}) {
  const english = session.user.locale === "en-US";
  const t = (zh: string, en: string) => english ? en : zh;
  const featurePolicy = useSessionFeaturePolicy(session);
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
  const title = options ? optionTitles[options][english ? 1 : 0] : edit ? t("编辑项目", "Edit project") : t("新建项目", "New project");
  return <SettingDialog title={title} maxWidth={720} onClose={options ? () => setOptions(undefined) : onClose}>
    {options ? <ProjectOptions key={options} session={session} kind={options} initial={selection[options]}
      onDone={(next) => { saveSelection(options, next); setOptions(undefined); }} /> : <>
      <SettingInput label={t("项目名称", "Project name")} value={draft.name} maxLength={80} editable={!busy}
        onChangeText={(name) => onChange({ ...draft, name })} />
      <SettingInput label={t("描述", "Description")} value={draft.description} maxLength={255} editable={!busy}
        onChangeText={(description) => onChange({ ...draft, description })} />
      <SettingInput label={t("系统提示词", "System prompt")} value={draft.systemPrompt} maxLength={12000} editable={!busy}
        multiline style={styles.systemPrompt} onChangeText={(systemPrompt) => onChange({ ...draft, systemPrompt })} />
      <ResourceRow title={t("默认模型", "Default model")} detail={draft.defaultModel || t("沿用全局设置", "Inherit global model")}
        onPress={busy ? undefined : () => setOptions("models")} />
      <ResourceRow title={t("默认技能", "Default skills")} detail={String(draft.defaultSkillIDs.length)}
        onPress={busy ? undefined : () => setOptions("skills")} />
      {(featurePolicy?.knowledgeBaseEnabled !== false || draft.defaultKnowledgeBaseIDs.length > 0) && <ResourceRow
        title={t("默认知识库", "Default knowledge bases")} detail={String(draft.defaultKnowledgeBaseIDs.length)}
        onPress={busy || featurePolicy?.knowledgeBaseEnabled === false ? undefined : () => setOptions("knowledge")} />}
      <ResourceSwitch label={t("自定义默认 MCP 工具", "Customize default MCP tools")} value={draft.mcpDefaultMode === "custom"}
        disabled={busy} onChange={(checked) => onChange({ ...draft, mcpDefaultMode: checked ? "custom" : "inherit" })} />
      {draft.mcpDefaultMode === "custom" && <ResourceRow title={t("选择 MCP 工具", "Choose MCP tools")} detail={String(draft.defaultMCPToolIDs.length)}
        onPress={busy ? undefined : () => setOptions("tools")} />}
      {!!error && <ResourceText error>{error}</ResourceText>}
      <View style={styles.dialogActions}>
        <ResourcePageAction label={t("取消", "Cancel")} disabled={busy} onPress={onClose} />
        <ResourcePageAction label={busy ? t("保存中", "Saving") : t("保存", "Save")} primary disabled={busy || !draft.name.trim()} onPress={onSave} />
      </View>
    </>}
  </SettingDialog>;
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

function ProjectOptions({ session, kind, initial, onDone }: {
  session: MobileSession; kind: OptionKind; initial: string[]; onDone: (ids: string[]) => void;
}) {
  const english = session.user.locale === "en-US";
  const t = (zh: string, en: string) => english ? en : zh;
  const [selected, setSelected] = useState(initial);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const single = kind === "models";
  const limit = kind === "knowledge" ? 8 : single ? 1 : 128;
  const localSearch = kind === "models" || kind === "tools";
  const serverQuery = localSearch ? "" : query;
  useEffect(() => {
    if (localSearch) return;
    const timeout = setTimeout(() => setQuery(text.trim()), 250);
    return () => clearTimeout(timeout);
  }, [localSearch, text]);
  const load = useCallback((page: number, signal: AbortSignal) => loadOptions(session, kind, page, serverQuery, signal), [session, kind, serverQuery]);
  const collection = useCollection<Option>(load);
  const rows = localSearch && text.trim()
    ? collection.rows.filter((item) => (item.title + " " + (item.detail ?? "")).toLowerCase().includes(text.trim().toLowerCase()))
    : collection.rows;
  function toggle(id: string) {
    setSelected((old) => old.includes(id) ? old.filter((item) => item !== id)
      : single ? [id] : old.length < limit ? [...old, id] : old);
  }
  return <>
    <ResourceSearch value={text} onChange={setText} label={t("搜索", "Search")} onSubmit={() => setQuery(text.trim())} />
    <View style={styles.dialogActions}>
      <ResourcePageAction label={t("清空选择", "Clear selection")} disabled={!selected.length} onPress={() => setSelected([])} />
      <ResourcePageAction label={t("确认", "Done")} primary onPress={() => onDone(selected)} />
    </View>
    {rows.map((item) => <ResourceSwitch key={item.id} label={item.title} value={selected.includes(item.id)}
      onChange={() => toggle(item.id)} disabled={!single && selected.length >= limit && !selected.includes(item.id)} />)}
    <CollectionState busy={collection.busy} error={collection.error} empty={!rows.length} emptyLabel={t("暂无可选项", "No available options")}
      retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
  </>;
}

const styles = StyleSheet.create({
  page: { flex: 1, minHeight: 0, alignSelf: "center", width: "100%", maxWidth: 912, paddingTop: 22, paddingHorizontal: 14, gap: 12 },
  widePage: { paddingTop: 30, paddingHorizontal: 24, gap: 16 },
  filterBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  list: { flex: 1, minHeight: 0 },
  listContent: { flexGrow: 1, paddingBottom: 24, gap: 3 },
  systemPrompt: { minHeight: 136 },
  dialogActions: { flexDirection: "row", justifyContent: "flex-end", flexWrap: "wrap", gap: 8 },
});
