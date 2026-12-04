import type { FileEmbeddingSubmissionResponse, FileListResponse, FileObjectResponse } from "@deeix/api-contract";
import { ArrowDownUp, Check, DatabaseZap, Ellipsis, Filter, PanelLeftClose, PanelLeftOpen, PencilLine, Plus, Search, SquareDashedMousePointer, Trash2, X, Zap } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Keyboard, StyleSheet, Text, View } from "react-native";
import { AnchoredMenu } from "../../chat/ui/anchored-menu";
import { MenuRow } from "../../chat/ui/controls";
import type { MobileSession } from "../../session/types";
import { useMobileTheme } from "../../theme/mobile-theme";
import { filePath, ResourceFilePreview, shareResourceFile, uploadResourceDocuments } from "./file-attachments";
import { ResourceFileDetail } from "./file-detail";
import { fileIcon } from "./file-presentation";
import {
  CollectionState, ResourceButton, ResourceChoice, ResourceEmpty, ResourceEntry, ResourceFeed, ResourceIcon, ResourceInput,
  ResourceListActions, ResourcePanel, ResourceSplit, ResourceText, ResourceToolbar, resourceQuery, resourceRequest, sizeLabel,
  useCollection, useMenuAnchors, useResourceAction,
} from "./resource-ui";

const pageSize = 35;

const filters = [
  ["", "全部"], ["image", "图片"], ["audio", "音频"], ["video", "视频"], ["document", "文档"],
  ["spreadsheet", "表格"], ["presentation", "演示"], ["pdf", "PDF"], ["code", "代码"],
] as const;
const sorts = [["size", "大小"], ["name", "名称"], ["created", "创建时间"], ["last_used", "最近使用"]] as const;

async function findFile(session: MobileSession, fileID: string, signal: AbortSignal) {
  const payload = await resourceRequest<FileListResponse>(session, "/files" + resourceQuery({ q: fileID, page: 1, page_size: 35 }), signal);
  const found = payload.results?.find((file) => file.fileID === fileID);
  if (found) return found;
  throw new Error("找不到此文件。");
}

export function NativeFiles({ session, initialFileID }: { session: MobileSession; initialFileID?: string }) {
  const { colors, dark } = useMobileTheme();
  const action = useResourceAction();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [kinds, setKinds] = useState<string[]>([]);
  const [sort, setSort] = useState<string>("created");
  const [options, setOptions] = useState<"filter" | "sort">();
  const [file, setFile] = useState<FileObjectResponse>();
  const [preview, setPreview] = useState<FileObjectResponse>();
  const [menu, setMenu] = useState<FileObjectResponse>();
  const [renaming, setRenaming] = useState<FileObjectResponse>();
  const [name, setName] = useState("");
  const [openError, setOpenError] = useState("");
  const [opening, setOpening] = useState(Boolean(initialFileID));
  const openingRequest = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const anchors = useMenuAnchors();
  const optionsAnchor = useCallback(() => anchors.get(options), [anchors, options]);
  const menuAnchor = useCallback(() => anchors.get(menu?.fileID), [anchors, menu]);

  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<FileListResponse>(
    session, "/files" + resourceQuery({ page, page_size: pageSize, q: search, kind: kinds.join(","), sort }), signal,
  ), [session, search, kinds, sort]);
  const collection = useCollection<FileObjectResponse, FileListResponse>(load);
  const selectedFiles = collection.rows.filter((item) => selected.includes(item.fileID));

  function open(item: FileObjectResponse) {
    Keyboard.dismiss();
    action.clearError();
    setOpenError("");
    setFile(item);
  }

  useEffect(() => {
    if (!initialFileID) return;
    const controller = new AbortController();
    openingRequest.current = controller;
    void findFile(session, initialFileID, controller.signal).then((item) => {
      if (!controller.signal.aborted) setFile(item);
    }, (reason: unknown) => {
      if (!controller.signal.aborted) setOpenError(reason instanceof Error ? reason.message : "无法打开此文件。");
    }).finally(() => {
      if (openingRequest.current === controller) openingRequest.current = null;
      if (!controller.signal.aborted) setOpening(false);
    });
    return () => controller.abort();
  }, [session, initialFileID]);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 225);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => { setSelected([]); }, [search, kinds, sort]);
  useEffect(() => {
    if (!collection.data) return;
    setFile((current) => collection.rows.find((item) => item.fileID === current?.fileID)
      ?? (current?.fileID === initialFileID ? current : undefined));
  }, [collection.rows, collection.data, initialFileID]);

  async function upload() {
    setNotice("");
    await action.run(async (signal) => {
      const { files, failures } = await uploadResourceDocuments(session, signal);
      if (signal.aborted) return;
      if (files.length) { setNotice(`已上传 ${files.length} 个文件`); collection.reload(); }
      if (failures.length) throw new Error(failures.join("\n"));
    });
  }

  function confirmDelete(item: FileObjectResponse) {
    Alert.alert("删除文件", `删除“${item.fileName}”？`, [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => void action.run((signal) =>
        resourceRequest(session, filePath(item.fileID), signal, "DELETE"),
      ).then((success) => {
        if (success) {
          setFile((current) => current?.fileID === item.fileID ? undefined : current);
          setSelected((old) => old.filter((id) => id !== item.fileID));
          collection.reload();
        }
      }) },
    ]);
  }

  function deleteSelection() {
    Alert.alert("删除文件", `删除所选的 ${selectedFiles.length} 个文件？`, [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => void action.run(async (signal) => {
        const failed = new Set<string>();
        const errors: string[] = [];
        for (const item of selectedFiles) {
          if (signal.aborted) return;
          try { await resourceRequest(session, filePath(item.fileID), signal, "DELETE"); }
          catch (error) {
            if (signal.aborted) return;
            failed.add(item.fileID);
            errors.push(`${item.fileName}：${error instanceof Error ? error.message : "删除失败"}`);
          }
        }
        setSelected([...failed]);
        setFile((current) => current && selected.includes(current.fileID) && !failed.has(current.fileID) ? undefined : current);
        collection.reload();
        if (errors.length) throw new Error(errors.join("\n"));
      }) },
    ]);
  }

  async function vectorizeSelection(fileIDs: string[]) {
    setNotice("");
    await action.run(async (signal) => {
      const result = await resourceRequest<FileEmbeddingSubmissionResponse>(session, "/files/embeddings", signal, "POST", { fileIDs });
      if (!signal.aborted) {
        setNotice(`已提交 ${result.submittedFileIDs?.length ?? 0} 个文件，跳过 ${result.skipped?.length ?? 0} 个`);
        setSelected((old) => old.filter((id) => !result.submittedFileIDs?.includes(id)));
        collection.reload();
      }
    });
  }

  async function update(item: FileObjectResponse, body: { fileName?: string; ragOptOut?: boolean }) {
    const success = await action.run(async (signal) => {
      const next = await resourceRequest<FileObjectResponse>(session, filePath(item.fileID), signal, "PATCH", body);
      if (!signal.aborted) setFile((current) => current?.fileID === item.fileID ? next : current);
    });
    if (success) { setRenaming(undefined); collection.reload(); }
  }

  const quota = collection.data?.quota;
  const vectorizable = selectedFiles.filter((item) => item.canVectorize).map((item) => item.fileID);
  function toggleFile(id: string) {
    setSelected((old) => old.includes(id) ? old.filter((value) => value !== id) : old.length < 100 ? [...old, id] : old);
  }
  function back() {
    openingRequest.current?.abort();
    setOpening(false);
    setFile(undefined);
    action.clearError();
  }
  const status = opening ? "" : openError;
  return <>
    <ResourceSplit active={!!file || opening} onBack={back} list={(wide, collapsed, toggleCollapse) => <>
      <ResourceListActions title={session.user.locale === "en-US" ? "Files" : "文件"} collapsed={collapsed} tools={<>
        {wide && <ResourceIcon icon={collapsed ? PanelLeftOpen : PanelLeftClose} label={collapsed ? "展开文件列表" : "收起文件列表"}
          onPress={toggleCollapse} />}
        <ResourceIcon icon={Search} label="搜索文件" accessibilityState={{ expanded: searchOpen && !collapsed }} onPress={() => {
          if (collapsed) toggleCollapse();
          setSearchOpen(collapsed || !searchOpen);
          if (searchOpen && !collapsed) { setQuery(""); setSearch(""); }
        }} />
        <ResourceIcon icon={Plus} label="上传文件" disabled={action.busy} onPress={() => void upload()} />
      </>}>{!collapsed && <>
        {searchOpen && <ResourceInput autoFocus value={query} onChangeText={setQuery} placeholder="搜索文件" onSubmitEditing={() => setSearch(query.trim())} returnKeyType="search" />}
        <ResourceToolbar>
          <ResourceIcon icon={selected.length ? X : SquareDashedMousePointer} label={selected.length ? `取消选择（${selected.length}）` : "选择已加载文件"}
            disabled={action.busy || !collection.rows.length} onPress={() => setSelected(selected.length ? [] : collection.rows.slice(0, 100).map((item) => item.fileID))} />
          {selected.length ? <>
            <ResourceIcon icon={DatabaseZap} label="提交所选文件检索处理" disabled={action.busy || !vectorizable.length} onPress={() => void vectorizeSelection(vectorizable)} />
            <ResourceIcon icon={Trash2} label="删除所选文件" disabled={action.busy || !selectedFiles.length} onPress={deleteSelection} />
            <Text style={[styles.meta, { color: colors.muted }]}>已选 {selected.length}</Text>
          </> : <>
            {anchors.wrap("filter", <ResourceIcon icon={Filter} label="按文件类型筛选" accessibilityState={{ selected: !!kinds.length, expanded: options === "filter" }}
              color={kinds.length ? colors.accent : undefined} onPress={() => setOptions("filter")} />)}
            {anchors.wrap("sort", <ResourceIcon icon={ArrowDownUp} label="排序文件" accessibilityState={{ expanded: options === "sort" }} onPress={() => setOptions("sort")} />)}
          </>}
        </ResourceToolbar>
      </>}
      </ResourceListActions>
      {!collapsed && <>
      {status && <ResourceText error>{status}</ResourceText>}
      {notice && <ResourceText muted>{notice}</ResourceText>}
      {action.error && !file && !renaming && <ResourceText error>{action.error}</ResourceText>}
      {!collection.rows.length && !collection.busy && !collection.error ? <ResourceEmpty
        title={search || kinds.length ? "未找到匹配文件" : "暂无文件"}
        description={search || kinds.length ? "试试其他关键词或分类。" : "上传文件后可在这里预览和管理。"} /> : <ResourceFeed spaced>
        {collection.rows.map((item, index) => <ResourceEntry key={item.fileID} title={item.fileName} icon={fileIcon(item)} compact
          active={file?.fileID === item.fileID || (wide && !file && index === 0)}
          leading={<ResourceChoice label={`选择 ${item.fileName}`} checked={selected.includes(item.fileID)} compact
            disabled={action.busy || (selected.length >= 100 && !selected.includes(item.fileID))}
            onPress={() => toggleFile(item.fileID)} />}
          onPress={() => open(item)}
          tail={<ResourceToolbar>
            {item.fileCategory !== "image" && item.embedStatus === "ready" && <Zap accessible={false} size={13} strokeWidth={1.5} color={item.ragOptOut ? colors.subtle : colors.accent} />}
            {anchors.wrap(item.fileID, <ResourceIcon icon={Ellipsis} label={`${item.fileName}的操作`} size={32} hitSlop={2} disabled={action.busy} onPress={() => setMenu(item)} />)}
          </ResourceToolbar>} />)}
        <CollectionState busy={collection.busy} error={collection.error} empty={false}
          emptyLabel="暂无文件" retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
      </ResourceFeed>}
      {quota && <StorageUsage quota={quota} />}
      </>}
    </>} detail={(wide) => {
      const item = file ?? (wide ? collection.rows[0] : undefined);
      if (opening && !file) return <ResourceFeed><CollectionState busy error="" empty={false} emptyLabel="" retry={() => {}} /></ResourceFeed>;
      if (!item) return <ResourceEmpty title="选择一个文件" description="从列表中选择文件，查看预览和处理状态。" />;
      return <ResourceFileDetail key={item.fileID} session={session} file={item} busy={action.busy} error={action.error} previewOpen={!!preview}
        back={wide ? undefined : back} onPreview={() => setPreview(item)} onDelete={() => confirmDelete(item)}
        onShare={() => void action.run((signal) => shareResourceFile(session, item, signal))}
        onVectorize={() => void vectorizeSelection([item.fileID])} onToggleRag={() => void update(item, { ragOptOut: !item.ragOptOut })} />;
    }} />
    {options && <AnchoredMenu getAnchor={optionsAnchor} stage={`files-${options}`} colors={colors} dark={dark} onClose={() => setOptions(undefined)}>
      {options === "filter" ? filters.map(([id, label]) => {
        const checked = id ? kinds.includes(id) : !kinds.length;
        return <MenuRow key={id} label={label} colors={colors} icon={id ? fileIcon({ fileCategory: id, mimeType: "" }) : Filter}
          accessibilityRole="checkbox" accessibilityState={{ checked }} tail={checked ? <Check size={16} color={colors.accent} /> : undefined}
          onPress={() => setKinds((old) => !id ? [] : old.includes(id) ? old.filter((value) => value !== id) : [...old, id])} />;
      }) : sorts.map(([id, label]) => <MenuRow key={id} label={label} colors={colors} accessibilityState={{ selected: sort === id }}
        tail={sort === id ? <Check size={16} color={colors.accent} /> : undefined} onPress={() => { setSort(id); setOptions(undefined); }} />)}
    </AnchoredMenu>}
    {menu && <AnchoredMenu getAnchor={menuAnchor} stage="file-actions" colors={colors} dark={dark} onClose={() => setMenu(undefined)}>
      <MenuRow label={selected.includes(menu.fileID) ? "取消选择" : "选择"} icon={Check} colors={colors} onPress={() => { toggleFile(menu.fileID); setMenu(undefined); }} />
      <MenuRow label="重命名" icon={PencilLine} colors={colors} onPress={() => { action.clearError(); setName(menu.fileName); setRenaming(menu); setMenu(undefined); }} />
      {menu.canVectorize && <MenuRow label={menu.embedStatus === "stale" ? "更新索引" : "提交检索处理"} icon={DatabaseZap} colors={colors}
        onPress={() => { setMenu(undefined); void vectorizeSelection([menu.fileID]); }} />}
      <MenuRow label="删除" icon={Trash2} colors={colors} danger onPress={() => { setMenu(undefined); confirmDelete(menu); }} />
    </AnchoredMenu>}
    {renaming && <ResourcePanel title="重命名文件" onClose={() => { if (!action.busy) setRenaming(undefined); }}>
      <ResourceInput autoFocus label="文件名" value={name} onChangeText={setName} maxLength={255} editable={!action.busy} />
      {action.error && <ResourceText error>{action.error}</ResourceText>}
      <ResourceButton label="保存" primary disabled={action.busy || !name.trim() || name.trim() === renaming.fileName}
        onPress={() => void update(renaming, { fileName: name.trim() })} />
    </ResourcePanel>}
    {preview && <ResourceFilePreview file={preview} session={session} onClose={() => setPreview(undefined)} />}
  </>;
}

function StorageUsage({ quota }: { quota: NonNullable<FileListResponse["quota"]> }) {
  const { colors } = useMobileTheme();
  const bounded = quota.quotaBytes > 0;
  const percent = bounded ? Math.max(0, Math.min(100, quota.usedBytes / quota.quotaBytes * 100)) : 0;
  return <View style={[styles.storage, { backgroundColor: colors.surface }]}>
    <View style={styles.storageRow}>
      <Text style={[styles.storageTitle, { color: colors.foreground }]}>存储空间</Text>
      <Text style={[styles.meta, { color: colors.muted }]}>{sizeLabel(quota.usedBytes)}{bounded ? ` / ${sizeLabel(quota.quotaBytes)}` : " 已使用"}</Text>
    </View>
    {bounded && <View accessibilityRole="progressbar" accessibilityLabel="存储空间使用量" accessibilityValue={{ now: Math.round(percent), min: 0, max: 100 }}
      style={[styles.progress, { backgroundColor: colors.border }]}>
      <View style={[styles.progress, { width: `${percent}%`, backgroundColor: colors.muted }]} />
    </View>}
    <View style={styles.storageRow}>
      <Text style={[styles.meta, { color: colors.muted }]}>{bounded ? `已使用 ${Math.round(percent)}%` : "不限容量"}</Text>
      {bounded && <Text style={[styles.meta, { color: colors.muted }]}>剩余 {sizeLabel(quota.quotaBytes - quota.usedBytes)}</Text>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  meta: { fontSize: 11 },
  storageTitle: { fontSize: 12, fontWeight: "500" },
  storage: { marginHorizontal: 10, marginVertical: 8, padding: 9, borderRadius: 6, gap: 6 },
  storageRow: { flexDirection: "row", justifyContent: "space-between", gap: 8 },
  progress: { height: 4, borderRadius: 3, overflow: "hidden" },
});
