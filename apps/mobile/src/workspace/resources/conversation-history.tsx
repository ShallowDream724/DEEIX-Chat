import type { ConversationProjectResponse, ConversationResponse, ConversationShareResponse } from "@deeix/api-contract";
import { Archive, ArchiveRestore, ArrowLeft, Check, ChevronRight, Download, Ellipsis, FolderInput, Link2Off, Plus, Share2, SlidersHorizontal, SquareMousePointer, Star, Trash2, X } from "lucide-react-native";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, BackHandler, FlatList, Keyboard, Platform, StyleSheet, Text, View } from "react-native";
import { AnchoredMenu } from "../../chat/ui/anchored-menu";
import { cacheResponse } from "../../chat/ui/cache-file";
import { ConversationActions, conversationLabels, HistoryActionsContext } from "../../chat/ui/conversation-actions";
import { outputFileName, saveConversationFile } from "../../chat/ui/conversation-output";
import { MenuRow } from "../../chat/ui/controls";
import { useChatTheme } from "../../chat/ui/theme";
import { useSessionProjects } from "../../session/session-data";
import type { MobileSession } from "../../session/types";
import { useMobileCapabilities } from "../../session/use-mobile-capabilities";
import { useNativeUserSettings } from "../../settings/api";
import { createSessionCacheFile, discardSessionCacheFile } from "../session-cache";
import { ResourcePageAction, ResourcePageHeader, ResourceSearch, ResourceTabs } from "./resource-page";
import { CollectionState, ResourceButton, ResourceChoice, ResourceEntry, ResourceIcon, ResourcePanel, ResourceSwitch, ResourceText, ResourceToolbar,
  resourceQuery, resourceRequest, useCollection, useResourceAction, type Page } from "./resource-ui";

type StatusFilter = "all" | "active" | "archived";
type StarFilter = "all" | "starred" | "unstarred";
type ShareFilter = "all" | "shared" | "unshared";
type FilterMenu = "main" | "status" | "starred" | "share";
const batchConcurrency = 3;
const relativeTimeUnits = [[1, 60, "minute"], [60, 24, "hour"], [1440, 30, "day"], [43200, 12, "month"], [525600, Infinity, "year"]] as const;

function isShared(item: ConversationResponse) {
  return item.shareStatus === "active" && Boolean(item.shareID?.trim());
}

function relativeUpdateTime(value: string, relative: Intl.RelativeTimeFormat | undefined, absolute: Intl.DateTimeFormat, justNow: string) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "";
  const minutes = Math.round((time - Date.now()) / 60000);
  if (minutes === 0) return justNow;
  if (!relative) return absolute.format(time);
  for (const [divisor, limit, unit] of relativeTimeUnits) {
    const count = Math.round(minutes / divisor);
    if (Math.abs(count) < limit) return relative.format(count, unit);
  }
  return absolute.format(time);
}

async function exportHistory(session: MobileSession, signal: AbortSignal) {
  const response = await session.request("/api/v1/conversations/export", { signal });
  const mime = "application/zip";
  const dest = createSessionCacheFile(session.sessionID, outputFileName("全部对话", "zip"));
  let savedInSystem = false;
  try {
    const file = await cacheResponse(response, dest.name, signal, dest);
    if (signal.aborted) return false;
    const saved = await saveConversationFile(file, mime, "保存对话导出");
    savedInSystem = Platform.OS !== "android";
    return saved;
  } finally {
    if (!savedInSystem) discardSessionCacheFile(dest);
  }
}

export function NativeConversationHistory({ session, starredOnly, onConversation }: {
  session: MobileSession; starredOnly: boolean;
  onConversation: (id: string, project?: ConversationProjectResponse) => void;
}) {
  const english = session.user.locale === "en-US";
  const t = (zh: string, en: string) => english ? en : zh;
  const { colors, dark } = useChatTheme();
  const history = useContext(HistoryActionsContext);
  const [pageWidth, setPageWidth] = useState(0);
  const [query, setQuery] = useState("");
  const [term, setTerm] = useState("");
  const [status, setStatus] = useState<StatusFilter>(starredOnly ? "active" : "all");
  const [starred, setStarred] = useState<StarFilter>(starredOnly ? "starred" : "all");
  const [share, setShare] = useState<ShareFilter>("all");
  const [filterMenu, setFilterMenu] = useState<FilterMenu>();
  const [selected, setSelected] = useState<Map<string, ConversationResponse>>();
  const [target, setTarget] = useState<ConversationResponse>();
  const [moveOpen, setMoveOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [notice, setNotice] = useState("");
  const bulk = useResourceAction();
  const rowAnchors = useRef(new Map<string, View>());
  const moveAnchor = useRef<View>(null);
  const filterAnchor = useRef<View>(null);
  const { sharing } = useMobileCapabilities(session);
  const { settings } = useNativeUserSettings(session);
  const projects = useSessionProjects(session);
  const activeProjects = projects.rows.filter((project) => project.status === "active");
  const moveTarget = useCallback(() => moveAnchor.current, []);
  const filterTarget = useCallback(() => filterAnchor.current, []);
  const targetID = target?.publicID;
  const rowTarget = useCallback(() => targetID ? rowAnchors.current.get(targetID) ?? null : null, [targetID]);
  const { relative, absolute } = useMemo(() => {
    const locale = english ? "en-US" : "zh-CN";
    return {
      relative: typeof Intl.RelativeTimeFormat === "function" ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }) : undefined,
      absolute: new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    };
  }, [english]);

  useEffect(() => {
    const task = setTimeout(() => setTerm(query.trim()), 250);
    return () => clearTimeout(task);
  }, [query]);

  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<Page<ConversationResponse>>(
    session, "/conversations" + resourceQuery({ page, page_size: 25, status, starred, share: sharing ? share : undefined, q: term }), signal,
  ), [session, share, sharing, starred, status, term]);
  const collection = useCollection<ConversationResponse>(load);
  useEffect(() => {
    setSelected(undefined);
    setTarget(undefined);
    setNotice("");
    bulk.clearError();
  }, [load]);

  const selection = selected ? Array.from(selected.values()) : [];
  const selecting = selected !== undefined;
  const shared = selection.filter(isShared);
  const allArchived = selection.length > 0 && selection.every((item) => item.status === "archived");
  const allVisibleSelected = collection.rows.length > 0 && collection.rows.every((item) => selected?.has(item.publicID));
  const toggle = (item: ConversationResponse) => {
    setSelected((current) => {
      const next = new Map(current);
      if (next.has(item.publicID)) next.delete(item.publicID);
      else next.set(item.publicID, item);
      return next;
    });
  };
  const toggleVisible = () => {
    setSelected((current) => {
      const next = new Map(current);
      for (const item of collection.rows) {
        if (allVisibleSelected) next.delete(item.publicID);
        else next.set(item.publicID, item);
      }
      return next;
    });
  };
  useEffect(() => {
    if (!selecting && !bulk.busy) return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!bulk.busy) setSelected(undefined);
      return true;
    });
    return () => listener.remove();
  }, [bulk.busy, selecting]);

  const runBatch = (targets: ConversationResponse[], operation: (item: ConversationResponse, signal: AbortSignal) => Promise<unknown>) => {
    Keyboard.dismiss();
    setNotice("");
    void bulk.run(async (signal) => {
      const failed = new Map<string, ConversationResponse>();
      let completed = 0;
      for (let offset = 0; offset < targets.length && !signal.aborted; offset += batchConcurrency) {
        const batch = targets.slice(offset, offset + batchConcurrency);
        const results = await Promise.allSettled(batch.map((item) => operation(item, signal)));
        for (const [index, result] of results.entries()) {
          if (result.status === "fulfilled" && result.value) completed += 1;
          else failed.set(batch[index].publicID, batch[index]);
        }
      }
      if (signal.aborted) return;
      setSelected(failed.size ? failed : undefined);
      setDeleteOpen(false);
      collection.reload();
      setNotice(failed.size ? `已处理 ${completed} 项，${failed.size} 项失败。可重试所选项。` : `已处理 ${completed} 项。`);
    });
  };

  const actions = history?.actions;
  const moveSelection = (projectID: string) => {
    setMoveOpen(false);
    if (actions) runBatch(selection, (item) => actions.setConversationProject(item.publicID, projectID));
  };
  const archiveSelection = () => {
    if (history) runBatch(selection.filter((item) => (item.status === "archived") === allArchived), (item) =>
      history.actions.setConversationArchive(item.publicID, !allArchived, () => history.onCurrentRemoved(item.publicID, false)));
  };
  const revokeSelection = () => {
    if (actions) runBatch(shared, async (item, signal) => {
      const result = await resourceRequest<ConversationShareResponse>(session, `/conversations/${encodeURIComponent(item.publicID)}/share`, signal, "DELETE");
      if (result.status === "revoked") void actions.refreshConversation(item.publicID);
      return result.status === "revoked";
    });
  };
  const requestArchive = () => {
    const title = allArchived ? t("取消归档所选会话", "Unarchive selected conversations") : t("归档所选会话", "Archive selected conversations");
    const message = allArchived ? t(`取消归档所选的 ${selection.length} 个会话？`, `Unarchive ${selection.length} selected conversations?`)
      : t(`归档所选的 ${selection.length} 个会话？`, `Archive ${selection.length} selected conversations?`);
    Alert.alert(title, message, [
      { text: t("取消", "Cancel"), style: "cancel" },
      { text: allArchived ? t("取消归档", "Unarchive") : t("归档", "Archive"), onPress: archiveSelection },
    ]);
  };
  const requestRevoke = () => Alert.alert(t("关闭所选分享", "Revoke selected shares"),
    t(`关闭所选 ${shared.length} 个会话的分享？已有分享链接将不可访问。`, `Revoke ${shared.length} selected shares? The existing links will stop working.`), [
      { text: t("取消", "Cancel"), style: "cancel" },
      { text: t("关闭分享", "Revoke shares"), style: "destructive", onPress: revokeSelection },
    ]);
  const deleteSelection = () => {
    if (history) runBatch(selection, async (item) => {
      const deleted = await history.actions.deleteConversation(item.publicID, deleteFiles, () => history.onCurrentRemoved(item.publicID, true));
      if (deleted) history.onDeleted(item.publicID);
      return deleted;
    });
  };
  const exportAll = () => {
    Keyboard.dismiss();
    setNotice("");
    void bulk.run(async (signal) => {
      if (await exportHistory(session, signal)) setNotice("已保存对话导出。");
    });
  };
  const all = t("全部", "All");
  const statusLabels: Record<StatusFilter, string> = { all, active: t("未归档", "Active"), archived: t("已归档", "Archived") };
  const starLabels: Record<StarFilter, string> = { all, starred: t("星标", "Starred"), unstarred: t("未星标", "Unstarred") };
  const shareLabels: Record<ShareFilter, string> = { all, shared: t("已分享", "Shared"), unshared: t("未分享", "Unshared") };
  const filterOptions = <T extends string>(labels: Record<T, string>) => (Object.keys(labels) as T[]).map((value) => ({ value, label: labels[value] }));
  const filterRows = <T extends string>(labels: Record<T, string>, value: T, update: (next: T) => void) =>
    filterOptions(labels).map((option) => <MenuRow key={option.value} label={option.label} colors={colors}
      accessibilityState={{ selected: option.value === value }} tail={option.value === value ? <Check size={16} color={colors.accent} /> : undefined}
      onPress={() => { update(option.value); setFilterMenu(undefined); }} />);
  const groupNames = { status: t("状态", "Status"), starred: t("星标", "Star"), share: t("分享", "Sharing") };
  const compactFilters = pageWidth < 760 || selecting;
  const filterCount = Number(status !== "all") + Number(starred !== "all") + Number(sharing && share !== "all");
  const filterTrigger = t("筛选", "Filters") + (filterCount ? ` · ${filterCount}` : "");
  const groupItems = [
    { key: "status" as const, selectedLabel: statusLabels[status] },
    { key: "starred" as const, selectedLabel: starLabels[starred] },
    ...(sharing ? [{ key: "share" as const, selectedLabel: shareLabels[share] }] : []),
  ];
  const footer = <CollectionState busy={collection.busy} error={collection.error} empty={!collection.rows.length}
    emptyLabel={term ? t("没有找到匹配的结果", "No matching conversations") : starredOnly ? t("暂无星标对话", "No starred conversations yet") : t("暂无对话", "No conversations yet")}
    retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />;

  return <>
    <View onLayout={(event) => setPageWidth(event.nativeEvent.layout.width)} style={styles.content}>
      <View style={styles.header}>
        <ResourcePageHeader title={starredOnly ? t("全部星标对话", "Starred conversations") : t("所有对话", "All conversations")}
          actions={history && <ResourcePageAction icon={Plus} label={t("新对话", "New chat")} primary disabled={bulk.busy} onPress={history.onNewConversation} />} />
        <View pointerEvents={bulk.busy ? "none" : "auto"}>
          <ResourceSearch label={starredOnly ? t("搜索已星标的对话", "Search starred conversations") : t("搜索对话", "Search conversations")}
            value={query} onChange={(value) => { if (!bulk.busy) setQuery(value); }} onSubmit={() => { if (!bulk.busy) setTerm(query.trim()); }} />
        </View>
      </View>
      <View style={[styles.toolbar, { borderBottomColor: colors.border }]}>
        {selected ? <View style={styles.commands}>
          <ResourceChoice checked={allVisibleSelected} label={allVisibleSelected ? t("取消选择当前列表", "Deselect loaded conversations") : t("选择当前列表", "Select loaded conversations")}
            disabled={bulk.busy} onPress={toggleVisible} />
          <Text accessibilityLiveRegion="polite" style={[styles.count, { color: colors.muted }]}>{t(`已选 ${selected.size} 项`, `${selected.size} selected`)}</Text>
          <View ref={moveAnchor} collapsable={false}><ResourceIcon icon={FolderInput} label={t("移动所选对话至项目", "Move selected to project")}
            disabled={bulk.busy || !selection.length} onPress={() => setMoveOpen(true)} /></View>
          {sharing && <ResourceIcon icon={Link2Off} label={t("关闭所选分享", "Revoke selected shares")} disabled={bulk.busy || !shared.length} onPress={requestRevoke} />}
          <ResourceIcon icon={allArchived ? ArchiveRestore : Archive} label={allArchived ? t("取消归档所选对话", "Unarchive selected") : t("归档所选对话", "Archive selected")}
            disabled={bulk.busy || !selection.length} onPress={requestArchive} />
          <ResourceIcon icon={Trash2} label={t("删除所选对话", "Delete selected")} disabled={bulk.busy || !selection.length} onPress={() => {
            setDeleteFiles(settings["chat.delete_conversation_files_by_default"] === "true");
            setDeleteOpen(true);
          }} />
          <ResourceIcon icon={X} label={t("退出选择", "Exit selection")} disabled={bulk.busy} onPress={() => setSelected(undefined)} />
        </View> : <View style={styles.commands}>
          {actions && <ResourceIcon icon={SquareMousePointer} label={t("选择对话", "Select conversations")} disabled={bulk.busy || !collection.rows.length}
            onPress={() => { Keyboard.dismiss(); setNotice(""); setSelected(new Map()); }} />}
          <ResourceIcon icon={Download} label={t("导出全部对话", "Export all conversations")} disabled={bulk.busy} onPress={exportAll} />
        </View>}
        {!starredOnly && (compactFilters ? <View ref={filterAnchor} collapsable={false} style={styles.filterTrigger}>
          <ResourcePageAction label={filterTrigger} icon={SlidersHorizontal} disabled={bulk.busy} onPress={() => { Keyboard.dismiss(); setFilterMenu("main"); }} />
        </View> : <View style={styles.filterGroups}>
          <ResourceTabs label={groupNames.status} value={status} items={filterOptions(statusLabels)} onChange={setStatus} disabled={bulk.busy} />
          <ResourceTabs label={groupNames.starred} value={starred} items={filterOptions(starLabels)} onChange={setStarred} disabled={bulk.busy} />
          {sharing && <ResourceTabs label={groupNames.share} value={share} items={filterOptions(shareLabels)} onChange={setShare} disabled={bulk.busy} />}
        </View>)}
      </View>
      {bulk.error ? <ResourceText error>{bulk.error}</ResourceText> : null}
      {bulk.busy && !deleteOpen && <ActivityIndicator accessibilityLabel={t("处理中", "Working")} color={colors.muted} style={styles.progress} />}
      {notice ? <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: colors.muted }]}>{notice}</Text> : null}
      <FlatList style={styles.list} data={collection.rows} keyExtractor={(item) => item.publicID} keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false} onEndReached={() => { if (!bulk.busy && !collection.error) collection.more(); }} onEndReachedThreshold={0.3}
        renderItem={({ item }) => {
          const title = item.title.trim() || t("新对话", "New conversation");
          const project = activeProjects.find((entry) => entry.publicID === item.projectID);
          const checked = selected?.has(item.publicID) ?? false;
          const labels = conversationLabels(item.labelsJSON).slice(0, 3);
          const time = relativeUpdateTime(item.updatedAt, relative, absolute, t("刚刚", "just now"));
          const updated = time && t(`更新于 ${time}`, `Updated ${time}`);
          const meta = [updated, item.projectName, ...labels.map((label) => `#${label}`)].filter(Boolean).join(" · ");
          return <View style={[styles.row, { borderBottomColor: colors.border }]}>
            <ResourceEntry title={title} meta={meta} active={checked}
              leading={selected ? <ResourceChoice checked={checked} disabled={bulk.busy} label={`选择对话 ${title}`} onPress={() => toggle(item)} /> : undefined}
              onPress={() => { if (!bulk.busy) selected ? toggle(item) : onConversation(item.publicID, project); }}
              tail={<View style={styles.rowActions}>
                {item.status === "archived" && <Archive size={14} color={colors.muted} accessible accessibilityLabel="已归档" />}
                {item.isStarred && <Star size={14} color={colors.muted} accessible accessibilityLabel="已星标" />}
                {sharing && isShared(item) && <Share2 size={14} color={colors.muted} accessible accessibilityLabel="已分享" />}
                {actions && <View ref={(view) => { if (view) rowAnchors.current.set(item.publicID, view); else rowAnchors.current.delete(item.publicID); }} collapsable={false}>
                  <ResourceIcon icon={Ellipsis} label={`对话操作 ${title}`} disabled={bulk.busy || Boolean(selected)} onPress={() => setTarget(item)} />
                </View>}
              </View>} />
          </View>;
        }} ListFooterComponent={footer} />
    </View>
    {compactFilters && !starredOnly && filterMenu && <AnchoredMenu getAnchor={filterTarget} stage={`history-filter-${filterMenu}`} colors={colors} dark={dark}
      onClose={() => setFilterMenu(undefined)} onBack={() => setFilterMenu(filterMenu === "main" ? undefined : "main")}>
      {filterMenu === "main" ? groupItems.map(({ key, selectedLabel }) => <MenuRow key={key} label={groupNames[key]} colors={colors} onPress={() => setFilterMenu(key)}
        tail={<View style={styles.currentFilter}><Text style={[styles.count, { color: colors.muted }]}>{selectedLabel}</Text><ChevronRight size={15} color={colors.subtle} /></View>} />) : <>
        <MenuRow icon={ArrowLeft} label={groupNames[filterMenu]} colors={colors} onPress={() => setFilterMenu("main")} />
        {filterMenu === "status" ? filterRows(statusLabels, status, setStatus)
          : filterMenu === "starred" ? filterRows(starLabels, starred, setStarred)
            : sharing ? filterRows(shareLabels, share, setShare) : null}
      </>}
    </AnchoredMenu>}
    {target && history && <ConversationActions key={target.publicID} item={collection.rows.find((item) => item.publicID === target.publicID) ?? target} getAnchor={rowTarget}
      actions={history.actions} projects={projects.value === undefined ? undefined : activeProjects} session={session} colors={colors} dark={dark} canShare={sharing}
      onClose={() => setTarget(undefined)} onCurrentRemoved={history.onCurrentRemoved}
      onChanged={(id, _, change) => { if (change === "delete") history.onDeleted(id); collection.reload(); }}
      onScreenshot={target.messageCount > 0 ? (mode) => {
        setTarget(undefined);
        history.onScreenshot(target.publicID, mode, activeProjects.find((project) => project.publicID === target.projectID));
      } : undefined} />}
    {moveOpen && <AnchoredMenu getAnchor={moveTarget} stage="bulk-project" colors={colors} dark={dark} onClose={() => setMoveOpen(false)}>
      {[{ publicID: "", name: "默认" }, ...activeProjects].map((project) => {
        const unchanged = selection.every((item) => (item.projectID || "") === project.publicID);
        return <MenuRow key={project.publicID} colors={colors} label={project.name} disabled={unchanged}
          accessibilityState={{ selected: unchanged }} tail={unchanged ? <Check size={16} color={colors.accent} /> : undefined}
          onPress={() => moveSelection(project.publicID)} />;
      })}
      {projects.error ? <ResourceButton label="重新加载项目" onPress={() => void projects.refresh()} /> : null}
    </AnchoredMenu>}
    {deleteOpen && <ResourcePanel title="删除所选对话" onClose={() => { if (!bulk.busy) setDeleteOpen(false); }}>
      <ResourceText>{`确认删除 ${selection.length} 条对话？此操作不可撤销。`}</ResourceText>
      <ResourceSwitch label="同时删除会话中的文件" value={deleteFiles} onChange={setDeleteFiles} disabled={bulk.busy} />
      <ResourceText muted>仅删除未被其他会话引用的文件。</ResourceText>
      <ResourceToolbar>
        <ResourceButton label="取消" disabled={bulk.busy} onPress={() => setDeleteOpen(false)} />
        <ResourceButton label={bulk.busy ? "正在删除" : "删除"} danger disabled={bulk.busy} onPress={deleteSelection} />
      </ResourceToolbar>
    </ResourcePanel>}
  </>;
}

const styles = StyleSheet.create({
  content: { alignSelf: "center", flex: 1, width: "100%", maxWidth: 912, paddingHorizontal: 12, paddingTop: 16 },
  header: { gap: 16 },
  toolbar: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 4, paddingVertical: 6, marginTop: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  commands: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 2, minWidth: 0 },
  filterTrigger: { marginLeft: "auto" },
  filterGroups: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4 },
  currentFilter: { flexDirection: "row", alignItems: "center", gap: 4 },
  list: { flex: 1, minHeight: 0 },
  count: { fontSize: 12, marginRight: 4, fontVariant: ["tabular-nums"] },
  notice: { padding: 8, fontSize: 13 },
  progress: { alignSelf: "flex-start", paddingHorizontal: 9, paddingVertical: 5 },
  row: { borderBottomWidth: StyleSheet.hairlineWidth },
  rowActions: { flexDirection: "row", alignItems: "center", gap: 6 },
});
