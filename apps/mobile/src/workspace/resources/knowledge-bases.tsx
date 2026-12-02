import type { AddKnowledgeBaseFilesRequest, KnowledgeBaseDataResponse, KnowledgeBaseFileResponse, KnowledgeBaseResponse, WriteMyKnowledgeBaseRequest } from "@deeix/api-contract";
import { useCallback, useRef, useState } from "react";
import { Alert } from "react-native";
import type { MobileSession } from "../../session/types";
import { WorkspaceLayout } from "../workspace-layout";
import { ResourceFilePreview, uploadResourceDocuments } from "./files";
import {
  CollectionState, ResourceButton, ResourceContent, ResourceInput, ResourcePanel, ResourceRow, ResourceSwitch, ResourceText, ResourceToolbar,
  resourceQuery, resourceRequest, sizeLabel, useCollection, useResourceAction, type Page,
} from "./resource-ui";

const basesPath = "/knowledge-bases";
const minePath = basesPath + "/mine";
const pageSize = 35;
const sorts = [["", "默认"], ["name", "名称"], ["created", "创建时间"], ["updated", "更新时间"], ["files", "文件数"]] as const;

export function NativeKnowledgeBases({ session, onBack }: { session: MobileSession; onBack: () => void }) {
  const [selected, setSelected] = useState<KnowledgeBaseResponse>();
  const [form, setForm] = useState<WriteMyKnowledgeBaseRequest>();
  const [sort, setSort] = useState("");
  const [sortOpen, setSortOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const listStale = useRef(false);
  const action = useResourceAction();
  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<KnowledgeBaseResponse>>(
    session, basesPath + resourceQuery({ page, page_size: pageSize, q: search, sort }), signal,
  ), [session, search, sort]);
  const collection = useCollection<KnowledgeBaseResponse>(load);
  const english = session.user.locale === "en-US";

  function edit() {
    action.clearError();
    setForm({ name: selected?.name ?? "", description: selected?.description ?? "" });
  }
  async function save() {
    if (!form?.name.trim()) return;
    const payload: WriteMyKnowledgeBaseRequest = { name: form.name.trim(), description: form.description?.trim() ?? "" };
    const success = await action.run(async (signal) => {
      const path = selected ? `${minePath}/${encodeURIComponent(selected.publicID)}` : minePath;
      const { knowledgeBase } = await resourceRequest<KnowledgeBaseDataResponse>(session, path, signal, selected ? "PATCH" : "POST", payload);
      if (!signal.aborted) setSelected(knowledgeBase);
    });
    if (success) { setForm(undefined); collection.reload(); }
  }
  function deleteBase(item: KnowledgeBaseResponse, deleteFiles: boolean) {
    Alert.alert("删除知识库", deleteFiles ? "知识库及其中不再被引用的文件将被删除。" : `删除“${item.name}”？文件仍保留在文件库中。`, [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => void action.run((signal) => resourceRequest(
        session, `${minePath}/${encodeURIComponent(item.publicID)}` + (deleteFiles ? "?delete_files=true" : ""), signal, "DELETE",
      )).then((success) => { if (success) { setSelected(undefined); collection.reload(); } }) },
    ]);
  }

  return <WorkspaceLayout title={selected?.name ?? (english ? "Knowledge bases" : "知识库")} english={english}
    onBack={selected ? () => {
      setSelected(undefined);
      if (listStale.current) {
        listStale.current = false;
        collection.reload();
      }
    } : onBack}>
    {selected ? <KnowledgeBaseFiles key={selected.publicID} session={session} base={selected} onEdit={edit}
      onDelete={(deleteFiles) => deleteBase(selected, deleteFiles)} onFilesChanged={() => { listStale.current = true; }}
      deleting={action.busy} error={form ? "" : action.error} /> : <ResourceContent>
      <ResourceInput placeholder="搜索知识库" value={query} onChangeText={setQuery} onSubmitEditing={() => setSearch(query.trim())} returnKeyType="search" />
      <ResourceToolbar>
        <ResourceButton label="搜索" onPress={() => setSearch(query.trim())} />
        <ResourceButton label="排序" onPress={() => setSortOpen(true)} />
        <ResourceButton label="新建知识库" primary onPress={edit} />
      </ResourceToolbar>
      {collection.rows.map((item) => <ResourceRow key={item.publicID} title={item.name}
        detail={`${item.scope === "builtin" ? "内置" : "个人"} · ${item.fileCount} 个文件${item.description ? " · " + item.description : ""}`}
        onPress={() => { action.clearError(); setSelected(item); }} />)}
      <CollectionState busy={collection.busy} error={collection.error} empty={!collection.rows.length} emptyLabel="暂无知识库"
        retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
    </ResourceContent>}
    {sortOpen && <ResourcePanel title="排序" onClose={() => setSortOpen(false)}>
      {sorts.map(([value, label]) => <ResourceButton key={value} label={label} primary={sort === value}
        onPress={() => { setSort(value); setSortOpen(false); }} />)}
    </ResourcePanel>}
    {form && <ResourcePanel title={selected ? "编辑知识库" : "新建知识库"} onClose={() => { if (!action.busy) setForm(undefined); }}>
      <ResourceInput value={form.name} label="名称" maxLength={80} onChangeText={(name) => setForm({ ...form, name })} />
      <ResourceInput value={form.description} label="简介" maxLength={255} multiline onChangeText={(description) => setForm({ ...form, description })} />
      {action.error && <ResourceText error>{action.error}</ResourceText>}
      <ResourceButton label="保存" primary disabled={action.busy || !form.name.trim()} onPress={() => void save()} />
    </ResourcePanel>}
  </WorkspaceLayout>;
}

function KnowledgeBaseFiles({ session, base, onEdit, onDelete, onFilesChanged, deleting, error }: {
  session: MobileSession; base: KnowledgeBaseResponse; onEdit: () => void;
  onDelete: (deleteFiles: boolean) => void; onFilesChanged: () => void; deleting: boolean; error: string;
}) {
  const action = useResourceAction();
  const writable = base.scope === "user";
  const id = encodeURIComponent(base.publicID);
  const filesPath = `${basesPath}/${id}/files`;
  const ownFilesPath = `${minePath}/${id}/files`;
  const [choose, setChoose] = useState(false);
  const [preview, setPreview] = useState<KnowledgeBaseFileResponse>();
  const [detail, setDetail] = useState<KnowledgeBaseFileResponse>();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<KnowledgeBaseFileResponse>>(
    session, filesPath + resourceQuery({ page, page_size: pageSize }), signal,
  ), [session, filesPath]);
  const list = useCollection<KnowledgeBaseFileResponse>(load);

  const available = `${minePath}/${id}/available-files`;
  function addFiles(fileIDs: string[], signal: AbortSignal) {
    return resourceRequest(session, ownFilesPath, signal, "POST", { fileIDs } satisfies AddKnowledgeBaseFilesRequest);
  }
  async function upload() {
    await action.run(async (signal) => {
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
      )).then((success) => { if (success) { setDetail(undefined); list.reload(); onFilesChanged(); } }) },
    ]);
  }
  return <ResourceContent>
    {base.description && <ResourceText muted>{base.description}</ResourceText>}
    <ResourceText muted>{base.scope === "builtin" ? "内置知识库" : "个人知识库"} · {list.data?.total ?? base.fileCount} 个文件</ResourceText>
    {writable && <ResourceToolbar>
      <ResourceButton label="添加已有文件" primary disabled={action.busy || deleting} onPress={() => { action.clearError(); setChoose(true); }} />
      <ResourceButton label="上传并添加" disabled={action.busy || deleting} onPress={() => void upload()} />
      <ResourceButton label="编辑" disabled={action.busy || deleting} onPress={onEdit} />
      <ResourceButton label="删除" danger disabled={action.busy || deleting} onPress={() => { setDeleteFiles(false); setDeleteOpen(true); }} />
    </ResourceToolbar>}
    <ResourceToolbar><ResourceButton label="刷新状态" disabled={list.busy} onPress={list.reload} /></ResourceToolbar>
    {error && <ResourceText error>{error}</ResourceText>}
    {action.error && !detail && !choose && <ResourceText error>{action.error}</ResourceText>}
    {list.rows.map((file) => <ResourceRow key={file.fileID} title={file.fileName}
      detail={`${sizeLabel(file.sizeBytes)}${file.processing ? " · 处理中" : file.processingReady ? " · 已就绪" : ""}`}
      onPress={() => { action.clearError(); setDetail(file); }} />)}
    <CollectionState busy={list.busy} error={list.error} empty={!list.rows.length} emptyLabel="此知识库暂无文件"
      retry={list.retry} hasMore={list.hasMore} loadMore={list.more} />
    {choose && <FilePicker session={session} path={available} onSelect={(ids) => void attach(ids)}
      onClose={() => { if (!action.busy) setChoose(false); }} busy={action.busy} error={action.error} />}
    {detail && !preview && <ResourcePanel title={detail.fileName} onClose={() => { if (!action.busy) setDetail(undefined); }}>
      <ResourceText muted>{sizeLabel(detail.sizeBytes)} · {detail.mimeType || detail.fileCategory}</ResourceText>
      {detail.embedError && <ResourceText error>{detail.embedError}</ResourceText>}
      <ResourceToolbar>
        <ResourceButton label="预览或保存文件" disabled={action.busy} onPress={() => setPreview(detail)} />
        {writable && detail.canVectorize && <ResourceButton label="提交检索处理" disabled={action.busy} onPress={() => void action.run((signal) =>
          resourceRequest(session, "/files/embeddings", signal, "POST", { fileIDs: [detail.fileID] }),
        ).then((success) => { if (success) { setDetail(undefined); list.reload(); onFilesChanged(); } })} />}
        {writable && <ResourceButton label="移除" danger disabled={action.busy} onPress={() => remove(detail)} />}
      </ResourceToolbar>
      {action.error && <ResourceText error>{action.error}</ResourceText>}
    </ResourcePanel>}
    {preview && <ResourceFilePreview file={preview} session={session} knowledgeBaseID={base.publicID} onClose={() => setPreview(undefined)} />}
    {deleteOpen && <ResourcePanel title="删除知识库" onClose={() => setDeleteOpen(false)}>
      <ResourceSwitch label="同时删除不再被引用的文件" value={deleteFiles} onChange={setDeleteFiles} />
      <ResourceButton label="继续" danger onPress={() => { setDeleteOpen(false); onDelete(deleteFiles); }} />
    </ResourcePanel>}
  </ResourceContent>;
}

function FilePicker({ session, path, busy, error, onClose, onSelect }: {
  session: MobileSession; path: string; busy: boolean; error: string; onClose: () => void; onSelect: (ids: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<KnowledgeBaseFileResponse>>(
    session, path + resourceQuery({ page, page_size: pageSize, q: search }), signal,
  ), [session, path, search]);
  const collection = useCollection<KnowledgeBaseFileResponse>(load);
  return <ResourcePanel title="添加已有文件" onClose={onClose}>
    <ResourceInput placeholder="搜索文件" value={query} onChangeText={setQuery} onSubmitEditing={() => setSearch(query.trim())} returnKeyType="search" />
    <ResourceToolbar>
      <ResourceButton label="搜索" disabled={busy} onPress={() => setSearch(query.trim())} />
      <ResourceButton label={selected.length ? `添加所选（${selected.length}）` : "添加所选"} primary
        disabled={busy || !selected.length} onPress={() => onSelect(selected)} />
    </ResourceToolbar>
    {error && <ResourceText error>{error}</ResourceText>}
    {collection.rows.map((item) => <ResourceSwitch key={item.fileID} label={item.fileName} value={selected.includes(item.fileID)}
      disabled={busy || selected.length >= 100 && !selected.includes(item.fileID)}
      onChange={(checked) => setSelected((old) => checked ? [...old, item.fileID] : old.filter((id) => id !== item.fileID))} />)}
    <CollectionState busy={collection.busy} error={collection.error} empty={!collection.rows.length} emptyLabel="暂无可添加文件"
      retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
  </ResourcePanel>;
}
