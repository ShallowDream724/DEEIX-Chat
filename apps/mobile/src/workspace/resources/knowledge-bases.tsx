import type { AddKnowledgeBaseFilesRequest, FileEmbeddingSubmissionResponse, KnowledgeBaseDataResponse, KnowledgeBaseFileResponse, KnowledgeBaseResponse, WriteMyKnowledgeBaseRequest } from "@deeix/api-contract";
import { ArrowDownUp, BookOpen, Check, DatabaseZap, Ellipsis, Link2Off, PanelLeftClose, PanelLeftOpen, PencilLine, Plus, RefreshCw, Search, SquareDashedMousePointer, Trash2, Upload, X } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { Alert, Keyboard, StyleSheet, Text, View } from "react-native";
import { AnchoredMenu } from "../../chat/ui/anchored-menu";
import { MenuRow } from "../../chat/ui/controls";
import type { MobileSession } from "../../session/types";
import { useMobileTheme } from "../../theme/mobile-theme";
import { ResourceFilePreview, uploadResourceDocuments } from "./file-attachments";
import { fileIcon, processingLabel } from "./file-presentation";
import {
  CollectionState, ResourceButton, ResourceChoice, ResourceEmpty, ResourceEntry, ResourceFeed, ResourceHeading, ResourceIcon,
  ResourceInput, ResourceListActions, ResourcePanel, ResourceSplit, ResourceSwitch, ResourceText, ResourceToolbar, resourceQuery,
  resourceRequest, sizeLabel, useCollection, useMenuAnchors, useResourceAction, type Page,
} from "./resource-ui";

const basesPath = "/knowledge-bases";
const minePath = basesPath + "/mine";
const pageSize = 35;
const sorts = [["", "默认"], ["name", "名称"], ["created", "创建时间"], ["updated", "更新时间"], ["files", "文件数"]] as const;

type BaseDraft = WriteMyKnowledgeBaseRequest & { target?: KnowledgeBaseResponse };

export function NativeKnowledgeBases({ session }: { session: MobileSession }) {
  const { colors, dark } = useMobileTheme();
  const [selected, setSelected] = useState<KnowledgeBaseResponse>();
  const [form, setForm] = useState<BaseDraft>();
  const [sort, setSort] = useState("");
  const [sortOpen, setSortOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [checked, setChecked] = useState<string[]>([]);
  const [menu, setMenu] = useState<KnowledgeBaseResponse>();
  const anchors = useMenuAnchors();
  const sortAnchor = useCallback(() => anchors.get("sort"), [anchors]);
  const menuAnchor = useCallback(() => anchors.get(menu?.publicID), [anchors, menu]);
  const [deleteTargets, setDeleteTargets] = useState<KnowledgeBaseResponse[]>([]);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const action = useResourceAction();
  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<KnowledgeBaseResponse>>(
    session, basesPath + resourceQuery({ page, page_size: pageSize, q: search, sort }), signal,
  ), [session, search, sort]);
  const collection = useCollection<KnowledgeBaseResponse>(load);
  const writable = collection.rows.filter((item) => item.scope === "user");
  const checkedItems = writable.filter((item) => checked.includes(item.publicID));

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 225);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => { setChecked([]); }, [search, sort]);
  useEffect(() => {
    if (!collection.data) return;
    setSelected((current) => collection.rows.find((item) => item.publicID === current?.publicID) ?? current);
  }, [collection.rows, collection.data]);

  function edit(target?: KnowledgeBaseResponse) {
    action.clearError();
    setForm({ target, name: target?.name ?? "", description: target?.description ?? "" });
  }
  async function save() {
    if (!form?.name.trim()) return;
    const payload: WriteMyKnowledgeBaseRequest = { name: form.name.trim(), description: form.description?.trim() ?? "" };
    const success = await action.run(async (signal) => {
      const path = form.target ? `${minePath}/${encodeURIComponent(form.target.publicID)}` : minePath;
      const { knowledgeBase } = await resourceRequest<KnowledgeBaseDataResponse>(session, path, signal, form.target ? "PATCH" : "POST", payload);
      if (!signal.aborted) setSelected((current) => !form.target || current?.publicID === form.target.publicID ? knowledgeBase : current);
    });
    if (success) { setForm(undefined); collection.reload(); }
  }
  function selectBase(id: string) {
    setChecked((old) => old.includes(id) ? old.filter((value) => value !== id) : [...old, id]);
  }
  function requestDelete(items: KnowledgeBaseResponse[]) {
    action.clearError();
    setDeleteFiles(false);
    setDeleteTargets(items);
  }
  async function removeBases() {
    await action.run(async (signal) => {
      const failed: KnowledgeBaseResponse[] = [];
      const removed = new Set<string>();
      for (const item of deleteTargets) {
        if (signal.aborted) return;
        try {
          await resourceRequest(session, `${minePath}/${encodeURIComponent(item.publicID)}` + (deleteFiles ? "?delete_files=true" : ""), signal, "DELETE");
          removed.add(item.publicID);
        } catch {
          if (signal.aborted) return;
          failed.push(item);
        }
      }
      setChecked((old) => old.filter((id) => !removed.has(id)));
      setSelected((current) => current && removed.has(current.publicID) ? undefined : current);
      setDeleteTargets(failed);
      collection.reload();
      if (failed.length) throw new Error(`删除失败：${failed.map((item) => item.name).join("、")}`);
    });
  }

  function back() {
    setSelected(undefined);
    action.clearError();
  }
  return <>
    <ResourceSplit active={!!selected} onBack={back} list={(wide, collapsed, toggleCollapse) => <>
      <ResourceListActions title={session.user.locale === "en-US" ? "Knowledge bases" : "知识库"} collapsed={collapsed} tools={<>
        {wide && <ResourceIcon icon={collapsed ? PanelLeftOpen : PanelLeftClose} label={collapsed ? "展开知识库列表" : "收起知识库列表"}
          onPress={toggleCollapse} />}
        <ResourceIcon icon={Search} label="搜索知识库" accessibilityState={{ expanded: searchOpen && !collapsed }} onPress={() => {
          if (collapsed) toggleCollapse();
          setSearchOpen(collapsed || !searchOpen);
          if (searchOpen && !collapsed) { setQuery(""); setSearch(""); }
        }} />
        <ResourceIcon icon={Plus} label="新建知识库" disabled={action.busy} onPress={() => edit()} />
      </>}>{!collapsed && <>
        {searchOpen && <ResourceInput autoFocus placeholder="搜索知识库" value={query} onChangeText={setQuery} onSubmitEditing={() => setSearch(query.trim())} returnKeyType="search" />}
        <ResourceToolbar>
          <ResourceIcon icon={checked.length ? X : SquareDashedMousePointer} label={checked.length ? `取消选择（${checked.length}）` : "选择已加载知识库"}
            disabled={action.busy || !writable.length} onPress={() => setChecked(checked.length ? [] : writable.map((item) => item.publicID))} />
          {checked.length ? <>
            <ResourceIcon icon={Trash2} label="删除所选知识库" disabled={action.busy || !checkedItems.length} onPress={() => requestDelete(checkedItems)} />
            <Text style={[styles.meta, { color: colors.muted }]}>已选 {checked.length}</Text>
          </> : anchors.wrap("sort", <ResourceIcon icon={ArrowDownUp} label="排序知识库" accessibilityState={{ expanded: sortOpen }} onPress={() => setSortOpen(true)} />)}
        </ResourceToolbar>
      </>}
      </ResourceListActions>
      {!collapsed && <>
      {action.error && !form && !deleteTargets.length && <ResourceText error>{action.error}</ResourceText>}
      {!collection.rows.length && !collection.busy && !collection.error ? <ResourceEmpty
        title={search ? "未找到匹配的知识库" : "暂无知识库"} description={search ? "试试其他关键词。" : "新建知识库后即可添加文件。"} /> : <ResourceFeed>
        {collection.rows.map((item, index) => <ResourceEntry key={item.publicID} title={item.name} icon={BookOpen} meta={baseStatus(item)}
          badge={item.scope === "builtin" ? "内置" : undefined}
          active={selected?.publicID === item.publicID || (wide && !selected && index === 0)}
          leading={<ResourceChoice label={`选择 ${item.name}`} checked={checked.includes(item.publicID)}
            disabled={item.scope !== "user" || action.busy} onPress={() => selectBase(item.publicID)} />}
          onPress={() => { Keyboard.dismiss(); action.clearError(); setSelected(item); }}
          tail={item.scope === "user" && anchors.wrap(item.publicID, <ResourceIcon icon={Ellipsis} size={36} label={`${item.name}的操作`} disabled={action.busy} onPress={() => setMenu(item)} />)} />)}
        <CollectionState busy={collection.busy} error={collection.error} empty={false} emptyLabel="暂无知识库"
          retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
      </ResourceFeed>}
      </>}
    </>} detail={(wide) => {
      const base = selected ?? (wide ? collection.rows[0] : undefined);
      return base ? <KnowledgeBaseFiles key={base.publicID} session={session} base={base} wide={wide} back={wide ? undefined : back}
        onFilesChanged={collection.reload} /> : <ResourceEmpty title="选择一个知识库" description="从列表中选择知识库，查看其中的文件。" />;
    }} />
    {sortOpen && <AnchoredMenu getAnchor={sortAnchor} stage="knowledge-sort" colors={colors} dark={dark} onClose={() => setSortOpen(false)}>
      {sorts.map(([value, label]) => <MenuRow key={value} label={label} colors={colors} accessibilityState={{ selected: sort === value }}
        tail={sort === value ? <Check size={16} color={colors.accent} /> : undefined} onPress={() => { setSort(value); setSortOpen(false); }} />)}
    </AnchoredMenu>}
    {menu && <AnchoredMenu getAnchor={menuAnchor} stage="knowledge-actions" colors={colors} dark={dark} onClose={() => setMenu(undefined)}>
      <MenuRow label={checked.includes(menu.publicID) ? "取消选择" : "选择"} icon={Check} colors={colors} onPress={() => { selectBase(menu.publicID); setMenu(undefined); }} />
      <MenuRow label="编辑知识库" icon={PencilLine} colors={colors} onPress={() => { edit(menu); setMenu(undefined); }} />
      <MenuRow label="删除知识库" icon={Trash2} colors={colors} danger onPress={() => { requestDelete([menu]); setMenu(undefined); }} />
    </AnchoredMenu>}
    {form && <ResourcePanel title={form.target ? "编辑知识库" : "新建知识库"} onClose={() => { if (!action.busy) setForm(undefined); }}>
      <ResourceInput value={form.name} label="名称" maxLength={80} onChangeText={(name) => setForm({ ...form, name })} />
      <ResourceInput value={form.description} label="简介" maxLength={255} multiline onChangeText={(description) => setForm({ ...form, description })} />
      {action.error && <ResourceText error>{action.error}</ResourceText>}
      <ResourceButton label="保存" primary disabled={action.busy || !form.name.trim()} onPress={() => void save()} />
    </ResourcePanel>}
    {deleteTargets.length > 0 && <ResourcePanel title="删除知识库" onClose={() => { if (!action.busy) setDeleteTargets([]); }}>
      <ResourceText>{deleteTargets.length === 1 ? `删除“${deleteTargets[0].name}”？` : `删除所选的 ${deleteTargets.length} 个知识库？`}</ResourceText>
      <ResourceSwitch label="同时删除不再被引用的文件" value={deleteFiles} disabled={action.busy} onChange={setDeleteFiles} />
      {action.error && <ResourceText error>{action.error}</ResourceText>}
      <ResourceButton label="删除" danger disabled={action.busy} onPress={() => void removeBases()} />
    </ResourcePanel>}
  </>;
}

function baseStatus(item: KnowledgeBaseResponse) {
  return item.fileCount === 0 ? "暂无文件" : item.readyFileCount === item.fileCount ? `${item.readyFileCount} 个文件已就绪`
    : `${item.readyFileCount} / ${item.fileCount} 个文件已就绪`;
}

function KnowledgeBaseFiles({ session, base, wide, onFilesChanged, back }: {
  session: MobileSession; base: KnowledgeBaseResponse; wide: boolean; onFilesChanged: () => void; back?: () => void;
}) {
  const { colors } = useMobileTheme();
  const action = useResourceAction();
  const writable = base.scope === "user";
  const id = encodeURIComponent(base.publicID);
  const filesPath = `${basesPath}/${id}/files`;
  const ownFilesPath = `${minePath}/${id}/files`;
  const [choose, setChoose] = useState(false);
  const [preview, setPreview] = useState<KnowledgeBaseFileResponse>();
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<KnowledgeBaseFileResponse>>(
    session, filesPath + resourceQuery({ page, page_size: pageSize }), signal,
  ), [session, filesPath]);
  const list = useCollection<KnowledgeBaseFileResponse>(load);
  const vectorizable = list.rows.filter((file) => file.canVectorize);

  const available = `${minePath}/${id}/available-files`;
  function addFiles(fileIDs: string[], signal: AbortSignal) {
    return resourceRequest(session, ownFilesPath, signal, "POST", { fileIDs } satisfies AddKnowledgeBaseFilesRequest);
  }
  async function upload() {
    return action.run(async (signal) => {
      const { files, failures } = await uploadResourceDocuments(session, signal);
      if (files.length && !signal.aborted) {
        let attached = false;
        try {
          for (let offset = 0; offset < files.length; offset += 100) {
            await addFiles(files.slice(offset, offset + 100).map((file) => file.fileID), signal);
            attached = true;
          }
        } finally {
          if (attached) {
            onFilesChanged();
            if (!signal.aborted) list.reload();
          }
        }
      }
      if (failures.length) throw new Error(failures.join("\n"));
    });
  }
  async function attach(fileIDs: string[]) {
    const success = await action.run((signal) => addFiles(fileIDs, signal));
    if (success) { setChoose(false); list.reload(); onFilesChanged(); }
  }
  function remove(file: KnowledgeBaseFileResponse) {
    Alert.alert("移除文件", `从此知识库移除“${file.fileName}”？`, [
      { text: "取消", style: "cancel" },
      { text: "移除", style: "destructive", onPress: () => void action.run((signal) => resourceRequest(
        session, `${ownFilesPath}/${encodeURIComponent(file.fileID)}`, signal, "DELETE",
      )).then((success) => { if (success) {
        setSelected((old) => old.filter((id) => id !== file.fileID));
        list.reload();
        onFilesChanged();
      } }) },
    ]);
  }
  function toggleSelection(id: string) {
    setSelected((old) => old.includes(id) ? old.filter((value) => value !== id) : old.length < 100 ? [...old, id] : old);
  }
  async function vectorize(fileIDs: string[]) {
    setNotice("");
    await action.run(async (signal) => {
      const result = await resourceRequest<FileEmbeddingSubmissionResponse>(session, "/files/embeddings", signal, "POST", { fileIDs });
      if (signal.aborted) return;
      setNotice(`已提交 ${result.submittedFileIDs?.length ?? 0} 个文件，跳过 ${result.skipped?.length ?? 0} 个`);
      setSelected((old) => old.filter((id) => !result.submittedFileIDs?.includes(id)));
      list.reload();
      onFilesChanged();
    });
  }
  const submitIDs = vectorizable.filter((file) => selected.includes(file.fileID)).map((file) => file.fileID);
  const batch = vectorizable.slice(0, 100);
  const allSelected = batch.length > 0 && batch.every((file) => selected.includes(file.fileID));
  function retrieval(file: KnowledgeBaseFileResponse) {
    return file.ragOptOut ? "检索已停用" : processingLabel(file) || "未索引";
  }
  return <>
    <ResourceHeading title={base.name} badge={base.scope === "builtin" ? "内置" : "个人"} icon={BookOpen} back={back} meta={
      <Text numberOfLines={1} style={[styles.meta, { color: colors.muted }]}>
        {base.description || `${list.data?.total ?? base.fileCount} 个文件`}
      </Text>
    } actions={<View style={styles.inline}>
      <ResourceIcon icon={RefreshCw} label="刷新文件状态" size={36} disabled={list.busy} onPress={list.reload} />
      {writable && <ResourceIcon icon={Plus} label="添加文件" size={40} disabled={action.busy} color={colors.accent}
        onPress={() => { action.clearError(); setChoose(true); }} />}
    </View>} />
    {writable && selected.length > 0 && <View style={[styles.selection, { borderBottomColor: colors.border }]}>
      <ResourceChoice label="选择可处理的文件" checked={allSelected} disabled={action.busy}
        onPress={() => setSelected(allSelected ? [] : batch.map((file) => file.fileID))} />
      <Text style={[styles.count, { color: colors.muted }]}>已选 {selected.length}</Text>
      <ResourceIcon icon={X} label="取消选择" size={36} disabled={action.busy} onPress={() => setSelected([])} />
      <ResourceIcon icon={DatabaseZap} label="提交所选文件检索处理" size={36} disabled={action.busy || !submitIDs.length} onPress={() => void vectorize(submitIDs)} />
    </View>}
    {action.error && !choose && <ResourceText error>{action.error}</ResourceText>}
    {notice && <ResourceText muted>{notice}</ResourceText>}
    {!list.rows.length && !list.busy && !list.error ? <ResourceEmpty title="此知识库暂无文件"
      description={writable ? "通过右上角添加文件。" : undefined} /> : <ResourceFeed>
      {list.rows.map((file) => <ResourceEntry key={file.fileID} title={file.fileName}
        icon={writable && file.canVectorize ? undefined : fileIcon(file)}
        active={selected.includes(file.fileID)}
        leading={writable && file.canVectorize && <ResourceChoice label={`选择 ${file.fileName}`} checked={selected.includes(file.fileID)}
          disabled={action.busy || (selected.length >= 100 && !selected.includes(file.fileID))} onPress={() => toggleSelection(file.fileID)} />}
        meta={wide ? undefined : `${sizeLabel(file.sizeBytes)} · ${retrieval(file)}`}
        onPress={() => setPreview(file)}
        tail={<View style={styles.inline}>
          {wide && <>
            <Text numberOfLines={1} style={[styles.fileColumn, { color: colors.muted }]}>{sizeLabel(file.sizeBytes)}</Text>
            <Text numberOfLines={1} style={[styles.fileColumn, { color: colors.muted }]}>{retrieval(file)}</Text>
          </>}
          {writable && <View style={styles.fileActions}>
            {file.canVectorize && <ResourceIcon icon={DatabaseZap} size={36} label={file.embedStatus === "stale" ? "更新文件索引" : "提交文件检索处理"}
              disabled={action.busy} onPress={() => void vectorize([file.fileID])} />}
            <ResourceIcon icon={Link2Off} size={36} label="从知识库移除文件" disabled={action.busy} onPress={() => remove(file)} />
          </View>}
        </View>} />)}
      <CollectionState busy={list.busy} error={list.error} empty={false} emptyLabel="此知识库暂无文件"
        retry={list.retry} hasMore={list.hasMore} loadMore={list.more} />
    </ResourceFeed>}
    {choose && <FilePicker session={session} path={available} baseName={base.name} onSelect={(ids) => void attach(ids)} onUpload={upload}
      onClose={() => { if (!action.busy) setChoose(false); }} busy={action.busy} error={action.error} />}
    {preview && <ResourceFilePreview file={preview} session={session} knowledgeBaseID={base.publicID} onClose={() => setPreview(undefined)} />}
  </>;
}

function FilePicker({ session, path, baseName, busy, error, onClose, onSelect, onUpload }: {
  session: MobileSession; path: string; baseName: string; busy: boolean; error: string; onClose: () => void;
  onSelect: (ids: string[]) => void; onUpload: () => Promise<boolean>;
}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<KnowledgeBaseFileResponse>>(
    session, path + resourceQuery({ page, page_size: pageSize, q: search }), signal,
  ), [session, path, search]);
  const collection = useCollection<KnowledgeBaseFileResponse>(load);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 225);
    return () => clearTimeout(timer);
  }, [query]);
  function toggle(id: string) {
    if (busy) return;
    setSelected((old) => old.includes(id) ? old.filter((value) => value !== id) : old.length < 100 ? [...old, id] : old);
  }
  return <ResourcePanel title="添加文件" onClose={onClose}>
    <ResourceText muted>将文件添加到“{baseName}”。</ResourceText>
    <View style={styles.inline}>
      <View style={styles.grow}><ResourceInput placeholder="搜索文件" editable={!busy} value={query} onChangeText={setQuery}
        onSubmitEditing={() => setSearch(query.trim())} returnKeyType="search" /></View>
      <ResourceIcon icon={Upload} label="上传文件并添加" disabled={busy} onPress={() => void onUpload().then(() => collection.reload())} />
    </View>
    {error && <ResourceText error>{error}</ResourceText>}
    {collection.rows.map((item) => <ResourceEntry key={item.fileID} title={item.fileName} icon={fileIcon(item)} active={selected.includes(item.fileID)}
      meta={`${sizeLabel(item.sizeBytes)} · ${processingLabel(item) || "未索引"}`}
      onPress={() => toggle(item.fileID)}
      leading={<ResourceChoice label={`选择 ${item.fileName}`} checked={selected.includes(item.fileID)}
        disabled={busy || selected.length >= 100 && !selected.includes(item.fileID)} onPress={() => toggle(item.fileID)} />} />)}
    <CollectionState busy={collection.busy} error={collection.error} empty={!collection.rows.length} emptyLabel="暂无可添加文件"
      retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
    <View style={styles.pickerFooter}>
      <ResourceButton label="取消" disabled={busy} onPress={onClose} />
      <ResourceButton label={selected.length ? `添加所选（${selected.length}）` : "添加所选"} primary
        disabled={busy || !selected.length} onPress={() => onSelect(selected)} />
    </View>
  </ResourcePanel>;
}

const styles = StyleSheet.create({
  meta: { fontSize: 11, lineHeight: 16 },
  inline: { flexDirection: "row", alignItems: "center" },
  grow: { flex: 1, minWidth: 0 },
  selection: { flexDirection: "row", alignItems: "center", paddingHorizontal: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  count: { fontSize: 12, flex: 1 },
  fileColumn: { width: 78, paddingHorizontal: 4, fontSize: 11, textAlign: "right" },
  fileActions: { width: 72, flexDirection: "row", justifyContent: "flex-end" },
  pickerFooter: { flexDirection: "row", justifyContent: "flex-end", gap: 6 },
});
