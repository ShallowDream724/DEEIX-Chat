import type { ConversationProjectResponse, ConversationResponse } from '@deeix/api-contract';
import { ArrowLeft, Blend, BookOpen, ChevronDown, ChevronRight, Folder, FolderArchive, Layers, List, MessageCircleMore, PanelLeft, Plus, Search } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Image, Keyboard, Pressable, ScrollView, SectionList, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileSession } from '../../session/types';
import { useSessionFeaturePolicy, useSessionProjects } from '../../session/session-data';
import { useMobileCapabilities } from '../../session/use-mobile-capabilities';
import { workspaceRoutes } from '../../workspace/workspaceRoutes';
import { AccountMenu } from './account-menu';
import { IconButton, MenuRow, TextButton } from './controls';
import { ProfileAvatar } from '../../settings/ProfileAvatar';
import { requestData } from './chat-web-api';
import { ConversationActions, type HistoryActions, type HistoryConversation } from './conversation-actions';
import { ConversationSearch } from './conversation-search';
import type { ScreenshotMode } from './conversation-screenshot';
import { useChatTheme, type ChatTheme } from './theme';
import type { ChatDrawerPanel } from './use-chat-drawer';

type Thread = HistoryConversation;
type SectionKey = 'projects' | 'starred' | 'recent' | 'project';
type Row = { kind: 'thread'; item: Thread } | { kind: 'project'; item: ConversationProjectResponse }
  | { kind: 'group' | 'empty' | 'all-starred' | 'manage-projects'; label: string };
type Section = { id: SectionKey; title: string; data: Row[] };
const allStarred = workspaceRoutes.recent + '?starred=true';
const projectPageSize = 25;

function asThreads(items: readonly Thread[]): Row[] {
  return items.map((item) => ({ kind: 'thread', item }));
}

function recentRows(items: ConversationResponse[]): Row[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const week = new Date(today);
  week.setDate(week.getDate() - 7);
  const groups: Record<string, ConversationResponse[]> = { '': [], '昨天': [], '7 天内': [], '更早': [] };
  for (const item of items) {
    if (item.isStarred || item.projectID) continue;
    const updated = Date.parse(item.updatedAt);
    const label = updated >= +today ? '' : updated >= +yesterday ? '昨天' : updated >= +week ? '7 天内' : '更早';
    groups[label].push(item);
  }
  return Object.entries(groups).flatMap(([label, rows]) => rows.length
    ? [...(label ? [{ kind: 'group', label } as const] : []), ...asThreads(rows)] : []);
}

export function ChatSidebar({ colors, dark, drawer, open, active, session, currentID, conversations, historyLoading, hasMore, actions, onLoadMore, onOpen, onClose, onNew, onConversation, onScreenshot, onProjectChat, onCurrentRemoved, onDeleted, onWorkspace, onLogout }: {
  colors: ChatTheme; dark: boolean; drawer?: ChatDrawerPanel; open: boolean; active: boolean; session: MobileSession; currentID?: string;
  conversations: ConversationResponse[]; historyLoading: boolean; hasMore: boolean; actions: HistoryActions;
  onLoadMore: () => void; onOpen: () => void; onClose: () => void; onNew: () => void;
  onConversation: (id: string, project?: ConversationProjectResponse) => void;
  onScreenshot: (id: string, mode: ScreenshotMode, project?: ConversationProjectResponse) => void;
  onProjectChat: (project: ConversationProjectResponse) => void;
  onCurrentRemoved: (id: string, deleted: boolean) => void; onDeleted: (id: string) => void;
  onWorkspace: (path: string) => void; onLogout: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  const { sidebar, mutedSurface } = useChatTheme();
  const navColors = { ...colors, foreground: sidebar.foreground, bubble: sidebar.accent };
  const fixedCommands = height - insets.top - insets.bottom > 440 * Math.max(1, fontScale);
  const tablet = !drawer;
  const [searchOpen, setSearchOpen] = useState(false);
  const [projectThreads, setProjectThreads] = useState<ConversationResponse[]>([]);
  const [selectedProjectID, setSelectedProjectID] = useState<string>();
  const [requestState, setRequestState] = useState<'pending' | 'error' | 'idle'>('idle');
  const [projectPage, setProjectPage] = useState(1);
  const [projectHasMore, setProjectHasMore] = useState(false);
  const [projectAttempt, setProjectAttempt] = useState(0);
  const [starPage, setStarPage] = useState<{ results: ConversationResponse[]; total: number }>();
  const [starAttempt, setStarAttempt] = useState(0);
  const [collapsed, setCollapsed] = useState<Partial<Record<SectionKey, boolean>>>({});
  const [accountOpen, setAccountOpen] = useState(false);
  const [target, setTarget] = useState<Thread>();
  const accountAnchor = useRef<View>(null);
  const rowAnchors = useRef(new Map<string, View>());
  const capabilities = useMobileCapabilities(session);
  const request = session.request;
  const featurePolicy = useSessionFeaturePolicy(session, active);
  const knowledgeBaseEnabled = featurePolicy?.knowledgeBaseEnabled !== false;
  const projectStore = useSessionProjects(session, active && (open || searchOpen));
  const projects = useMemo(() => projectStore.rows.filter((item) => item.status === 'active'), [projectStore.rows]);
  const project = projects.find((item) => item.publicID === selectedProjectID);
  const projectID = project?.publicID;

  const recordAnchor = useCallback((id: string, node: View | null) => {
    if (node) rowAnchors.current.set(id, node);
    else rowAnchors.current.delete(id);
  }, []);
  const targetID = target?.publicID;
  const getAnchor = useCallback(() => targetID ? rowAnchors.current.get(targetID) ?? null : null, [targetID]);

  useEffect(() => {
    if (!open) {
      setTarget(undefined);
      if (!tablet) setAccountOpen(false);
    }
    if (!active || !open && !tablet) setSearchOpen(false);
  }, [active, open, tablet]);

  useEffect(() => {
    if (!active || !open || !selectedProjectID || projectID || projectStore.value === undefined || projectStore.error) return;
    setSelectedProjectID(undefined);
  }, [active, open, projectID, projectStore.error, projectStore.value, selectedProjectID]);

  useEffect(() => {
    if (!open || !active || !projectID) return;
    const controller = new AbortController();
    const path = `/api/v1/conversations?status=active&page=${projectPage}&page_size=${projectPageSize}&project=${encodeURIComponent(projectID)}`;
    setRequestState('pending');
    void requestData<{ results: ConversationResponse[]; total: number }>(request, path, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        const items = result?.results ?? [];
        setProjectThreads((previous) => projectPage === 1 ? items : [...new Map([...previous, ...items].map((item) => [item.publicID, item])).values()]);
        setProjectHasMore((result?.total ?? 0) > projectPage * projectPageSize);
        setRequestState('idle');
      }, () => { if (!controller.signal.aborted) setRequestState('error'); });
    return () => controller.abort();
  }, [active, open, projectAttempt, projectID, projectPage, request]);

  useEffect(() => {
    if (!open || !active) return;
    const controller = new AbortController();
    void requestData<{ results: ConversationResponse[]; total: number }>(
      request, '/api/v1/conversations?status=active&starred=starred&page=1&page_size=5', { signal: controller.signal },
    ).then((result) => { if (!controller.signal.aborted) setStarPage(result); }, () => {});
    return () => controller.abort();
  }, [active, open, request, starAttempt]);

  const conversationsByID = useMemo(() => new Map(conversations.map((item) => [item.publicID, item])), [conversations]);
  const recent = useMemo(() => conversations.slice(0, 20), [conversations]);
  const sections = useMemo<Section[]>(() => {
    if (selectedProjectID) {
      const items = projectThreads.map((item) => conversationsByID.get(item.publicID) ?? item)
        .filter((item) => item.status === 'active' && item.projectID === projectID);
      return [{ id: 'project', title: '', data: items.length ? asThreads(items)
        : requestState === 'idle' ? [{ kind: 'empty', label: '暂无对话' }] : [] }];
    }
    const starred = [...new Map([...(starPage?.results ?? []), ...conversations]
      .map((item) => [item.publicID, item])).values()].filter((item) => item.isStarred && item.status === 'active')
      .sort((left, right) => Date.parse(right.starredAt ?? right.updatedAt) - Date.parse(left.starredAt ?? left.updatedAt));
    const history = recentRows(conversations);
    const projectRows = projects.map<Row>((item) => ({ kind: 'project', item }));
    if (!projectRows.length) projectRows.push({ kind: 'empty', label: '暂无项目' });
    projectRows.push({ kind: 'manage-projects', label: '管理项目' });
    const starredRows = asThreads(starred.slice(0, 5));
    if ((starPage?.total ?? 0) > 5 || starred.length > 5) starredRows.push({ kind: 'all-starred', label: '全部星标对话' });
    return [
      { id: 'projects', title: '项目', data: collapsed.projects ? [] : projectRows },
      ...(starredRows.length ? [{ id: 'starred' as const, title: '星标', data: collapsed.starred ? [] : starredRows }] : []),
      { id: 'recent', title: '最近', data: collapsed.recent ? [] : history.length ? history
        : historyLoading ? [] : [{ kind: 'empty', label: '暂无对话' }] },
    ];
  }, [collapsed, conversations, conversationsByID, historyLoading, projectID, projectThreads, projects, requestState, selectedProjectID, starPage]);

  function navigate(nextProject?: ConversationProjectResponse) {
    setSelectedProjectID(nextProject?.publicID);
    setProjectThreads([]);
    setProjectPage(1);
    setProjectHasMore(false);
    setRequestState(nextProject ? 'pending' : 'idle');
    setAccountOpen(false);
  }

  function loadMore() {
    if (!active || !open) return;
    if (!selectedProjectID) {
      if (!collapsed.recent && !searchOpen && hasMore && !historyLoading) onLoadMore();
    } else if (projectHasMore && requestState === 'idle') {
      setRequestState('pending');
      setProjectPage(projectPage + 1);
    }
  }

  function showActions(next: Thread) {
    Keyboard.dismiss();
    onOpen();
    setTarget(next);
  }

  function onChanged(id: string, updated?: ConversationResponse, change?: 'mutation' | 'archive' | 'delete' | 'share') {
    if (!updated) {
      setProjectThreads((previous) => previous.filter((item) => item.publicID !== id));
      if (change === 'delete') onDeleted(id);
    } else {
      setProjectThreads((previous) => previous.map((item) => item.publicID === id ? updated : item));
    }
    if (change !== 'share') {
      setStarPage((previous) => {
        if (!previous) return previous;
        const hadStar = previous.results.some((item) => item.publicID === id);
        if (!hadStar) return previous;
        return updated?.isStarred && updated.status === 'active' ? {
          ...previous, results: previous.results.map((item) => item.publicID === id ? updated : item),
        } : { results: previous.results.filter((item) => item.publicID !== id), total: previous.total - 1 };
      });
      setStarAttempt((value) => value + 1);
      if (projectID) {
        setProjectPage(1);
        setProjectAttempt((value) => value + 1);
      }
    }
  }

  const userName = session.user.displayName || session.user.email || '账户';
  const accountAvatar = <ProfileAvatar session={session} size={28} rounded />;
  const showAccount = () => {
    Keyboard.dismiss();
    if (open) onOpen();
    setAccountOpen(true);
  };
  const accountMenu = accountOpen && <AccountMenu anchor={accountAnchor} session={session} capabilities={capabilities}
    colors={colors} dark={dark} onClose={() => setAccountOpen(false)} onWorkspace={onWorkspace} onLogout={onLogout} />;
  const select = (item: Thread) => onConversation(item.publicID, projectStore.rows.find((entry) => entry.publicID === item.projectID));
  const showSearch = () => setSearchOpen(true);
  const searchDialog = active && searchOpen && <ConversationSearch session={session} colors={colors} dark={dark} recent={recent}
    currentID={currentID} onClose={() => setSearchOpen(false)} onSelect={select} />;
  const mainLinks = [
    { icon: MessageCircleMore, label: '对话', path: workspaceRoutes.recent },
    { icon: Layers, label: '文件', path: workspaceRoutes.files },
    ...(knowledgeBaseEnabled ? [{ icon: BookOpen, label: '知识库', path: workspaceRoutes.knowledgeBases }] : []),
    { icon: Blend, label: '指令库', path: workspaceRoutes.library },
  ];
  const commands = !selectedProjectID ? (
    <View style={[styles.commandsArea, fixedCommands && styles.gutter]}>
      <View style={styles.menuGroup}>
        <MenuRow colors={navColors} sidebar="navigation" icon={Plus} iconBackground={mutedSurface} label="新对话" onPress={onNew} />
        {tablet && <MenuRow colors={navColors} sidebar="navigation" icon={Search} label="搜索" onPress={showSearch} />}
      </View>
      <View style={styles.menuGroup}>
        {mainLinks.map(({ icon, label, path }) => <MenuRow key={path} colors={navColors} sidebar="navigation" icon={icon}
          label={label} onPress={() => onWorkspace(path)} />)}
      </View>
    </View>
  ) : null;
  if (drawer ? !drawer.visible : !open) return tablet ? <>
    <View style={[styles.rail, { backgroundColor: colors.surface, borderRightColor: colors.border, paddingTop: insets.top + 6, paddingBottom: insets.bottom }]}>
      <ScrollView style={styles.railBody} contentContainerStyle={styles.railItems} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <IconButton colors={navColors} icon={PanelLeft} label="展开侧边栏" onPress={() => { navigate(); onOpen(); }} />
        <View style={styles.menuGroup}>
          <IconButton colors={navColors} icon={Plus} label="新对话" onPress={onNew} />
          <IconButton colors={navColors} icon={Search} label="搜索" onPress={showSearch} />
        </View>
        <View style={styles.menuGroup}>
          {mainLinks.map(({ icon, label, path }) => <IconButton key={path} colors={navColors} icon={icon} label={label} onPress={() => onWorkspace(path)} />)}
        </View>
      </ScrollView>
      <Pressable ref={accountAnchor} collapsable={false} accessibilityRole="button" accessibilityLabel={userName}
        accessibilityState={{ expanded: accountOpen }} onPress={showAccount} style={styles.railAccount}>{accountAvatar}</Pressable>
    </View>
    {searchDialog}
    {accountMenu}
  </> : null;

  const interactive = drawer?.interactive ?? true;
  return <>
    <Animated.View pointerEvents={interactive ? 'auto' : 'none'} accessibilityViewIsModal={drawer?.interactive}
      accessibilityElementsHidden={!interactive} importantForAccessibility={interactive ? 'auto' : 'no-hide-descendants'}
      onAccessibilityEscape={drawer ? onClose : undefined}
      style={[styles.panel, {
        width: drawer?.width ?? 274, backgroundColor: colors.surface, borderRightColor: colors.border,
        paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: drawer ? insets.left : 0,
      }, drawer && [styles.drawer, { transform: [{ translateX: drawer.translateX }] }]]}>
      <View style={styles.header}>
        {selectedProjectID && <IconButton icon={ArrowLeft} label="返回" colors={navColors} size={32} iconSize={16}
          hitSlop={6} style={styles.headerAction} onPress={() => navigate()} />}
        {!selectedProjectID ? (
          <View accessible accessibilityRole="header" accessibilityLabel="DEEIX" style={styles.heading}>
            <Image source={require('../../../assets/login-logo.png')} accessible={false} resizeMode="contain" style={[styles.wordmark, { tintColor: navColors.foreground }]} />
          </View>
        ) : <Text accessibilityRole="header" numberOfLines={1} style={[styles.heading, { color: navColors.foreground }]}>{project?.name || '项目'}</Text>}
        <IconButton icon={tablet ? PanelLeft : Search} label={tablet ? '收起侧边栏' : '搜索'} colors={navColors}
          color={navColors.foreground} size={32} iconSize={18} hitSlop={6} style={styles.headerAction} onPress={tablet ? onClose : showSearch} />
      </View>
      {fixedCommands && commands}
      <SectionList sections={sections} style={styles.body} contentContainerStyle={styles.gutter}
        keyboardShouldPersistTaps="handled" stickySectionHeadersEnabled={false}
        key={selectedProjectID ?? 'home'}
        keyExtractor={(row) => 'item' in row ? row.item.publicID : row.kind + row.label} onEndReached={loadMore} onEndReachedThreshold={0.55}
        initialNumToRender={20} windowSize={7}
        ItemSeparatorComponent={() => <View style={styles.rowGap} />}
        ListHeaderComponent={project ? (
          <View style={[styles.sectionSpacing, styles.menuGroup]}>
            <MenuRow colors={navColors} sidebar="navigation" icon={Plus} iconBackground={mutedSurface}
              label="项目内新对话" onPress={() => onProjectChat(project)} />
            <MenuRow colors={navColors} sidebar="navigation" icon={Folder} label="管理项目"
              onPress={() => onWorkspace(`${workspaceRoutes.projects}?project=${encodeURIComponent(project.publicID)}`)} />
          </View>
        ) : fixedCommands ? null : commands}
        renderSectionHeader={({ section }) => section.title ? (
          <View style={styles.sectionHeader}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: !collapsed[section.id] }}
              onPress={() => setCollapsed((old) => ({ ...old, [section.id]: !old[section.id] }))}
              style={styles.sectionTitle}>
              {({ pressed }) => {
                const Chevron = collapsed[section.id] ? ChevronRight : ChevronDown;
                const tint = pressed ? navColors.foreground : navColors.muted;
                return <>
                  <Text style={[styles.sectionLabel, { color: tint }]}>{section.title}</Text>
                  <Chevron size={12} strokeWidth={1.5} color={tint} accessible={false} />
                </>;
              }}
            </Pressable>
            {section.id === 'projects' && <IconButton colors={navColors} icon={Plus} label="新建项目"
              size={28} iconSize={14} hitSlop={2} style={styles.headerAction} onPress={() => onWorkspace(workspaceRoutes.projects + '?create=true')} />}
          </View>
        ) : null}
        renderSectionFooter={({ section }) => section.title ? <View style={styles.sectionEnd} /> : null}
        renderItem={({ item: row, index, section }) => {
          if (row.kind === 'project') return <MenuRow colors={navColors} sidebar="navigation" icon={FolderArchive} label={row.item.name}
            onPress={() => navigate(row.item)} tail={<ChevronRight size={14} color={navColors.muted} accessible={false} />} />;
          if (row.kind === 'thread') return <ConversationRow item={row.item} current={row.item.publicID === currentID}
            colors={navColors} activeColor={sidebar.accentForeground}
            onOpen={select} onActions={showActions} recordAnchor={recordAnchor} />;
          if (row.kind === 'all-starred') return <MenuRow colors={navColors} sidebar="secondary" icon={List} label={row.label} onPress={() => onWorkspace(allStarred)} />;
          if (row.kind === 'manage-projects') return <MenuRow colors={navColors} sidebar="secondary" icon={Folder}
            label={row.label} onPress={() => onWorkspace(workspaceRoutes.projects)} />;
          if (row.kind === 'group') return <Text accessibilityRole="header"
            style={[styles.dateGroup, index > 0 && styles.laterDateGroup, { color: navColors.subtle }]}>{row.label}</Text>;
          return <Text style={[styles.empty, section.id === 'projects' && styles.projectsEmpty, { color: navColors.subtle }]}>{row.label}</Text>;
        }}
        ListFooterComponent={selectedProjectID && requestState === 'error'
          ? <TextButton colors={colors} label="重试" onPress={() => setProjectAttempt((n) => n + 1)} />
          : (selectedProjectID ? requestState === 'pending' : historyLoading && !collapsed.recent && !searchOpen)
            ? <ActivityIndicator style={styles.loading} color={colors.muted} /> : null} />
      <View style={[styles.footer, { borderTopColor: colors.border }]}>
        <Pressable ref={accountAnchor} collapsable={false} accessibilityRole="button" accessibilityLabel={userName} accessibilityState={{ expanded: accountOpen }}
          onPress={showAccount} style={({ pressed }) => [styles.account, { backgroundColor: pressed || accountOpen ? colors.bubble : 'transparent' }]}>
          {accountAvatar}
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontWeight: '500', fontSize: 14 }}>{userName}</Text>
          <ChevronDown size={15} strokeWidth={1.65} color={colors.muted} />
        </Pressable>
      </View>
    </Animated.View>
    {target && <ConversationActions key={target.publicID} item={conversationsByID.get(target.publicID) ?? target} getAnchor={getAnchor}
      projects={projectStore.value === undefined ? undefined : projects} actions={actions} session={session} canShare={capabilities.sharing} colors={colors} dark={dark} onClose={() => setTarget(undefined)}
      onChanged={onChanged} onCurrentRemoved={onCurrentRemoved} onScreenshot={target.messageCount > 0 ? (mode) => {
        setTarget(undefined);
        onScreenshot(target.publicID, mode, projectStore.rows.find((entry) => entry.publicID === target.projectID));
      } : undefined} />}
    {searchDialog}
    {accountMenu}
  </>;
}

function ConversationRow({ item, current, colors, activeColor, onOpen, onActions, recordAnchor }: {
  item: Thread; current: boolean; colors: ChatTheme; activeColor: string; onOpen: (item: Thread) => void; onActions: (target: Thread) => void;
  recordAnchor: (id: string, node: View | null) => void;
}) {
  const anchor = useCallback((node: View | null) => recordAnchor(item.publicID, node), [item.publicID, recordAnchor]);
  const showActions = () => onActions(item);
  return <Pressable ref={anchor} collapsable={false} accessibilityRole="button" accessibilityState={{ selected: current }}
    accessibilityActions={[{ name: 'conversationMenu', label: '会话菜单' }]}
    onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'conversationMenu') showActions(); }}
    onPress={() => onOpen(item)} onLongPress={showActions} delayLongPress={430}
    style={({ pressed }) => [styles.threadButton, { backgroundColor: pressed || current ? colors.bubble : 'transparent' }]}>
    {({ pressed }) => <Text numberOfLines={1}
      style={[styles.threadTitle, { color: current || pressed ? activeColor : colors.foreground }]}>{item.title || '新对话'}</Text>}
  </Pressable>;
}

const styles = StyleSheet.create({
  panel: { flexGrow: 0, flexShrink: 0, minHeight: 0, height: '100%', borderRightWidth: StyleSheet.hairlineWidth },
  drawer: { position: 'absolute', top: 0, left: 0, zIndex: 2 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 48, paddingStart: 16, paddingEnd: 8, paddingVertical: 8 },
  headerAction: { borderRadius: 6 },
  heading: { flex: 1, fontSize: 17, fontWeight: '600' },
  wordmark: { width: 64, height: 20 },
  body: { flex: 1, minHeight: 0 },
  gutter: { paddingHorizontal: 8 },
  commandsArea: { gap: 16, paddingVertical: 8 },
  menuGroup: { gap: 2 },
  rowGap: { height: 2 },
  sectionSpacing: { paddingVertical: 8 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', paddingTop: 8 },
  sectionTitle: { flex: 1, minHeight: 32, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 4 },
  sectionLabel: { flexShrink: 1, fontSize: 12, lineHeight: 16, fontWeight: '500', includeFontPadding: false },
  sectionEnd: { height: 8 },
  empty: { fontSize: 12, lineHeight: 16, paddingHorizontal: 8, paddingVertical: 8, includeFontPadding: false },
  projectsEmpty: { paddingVertical: 4 },
  dateGroup: { fontSize: 11, lineHeight: 16, fontWeight: '500', paddingHorizontal: 8, paddingBottom: 2, includeFontPadding: false },
  laterDateGroup: { paddingTop: 12 },
  threadButton: { minHeight: 32, justifyContent: 'center', paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6 },
  threadTitle: { fontSize: 14, lineHeight: 20, includeFontPadding: false },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, marginHorizontal: 9, paddingVertical: 4 },
  account: { flexDirection: 'row', alignItems: 'center', minHeight: 49, paddingHorizontal: 8, gap: 9, borderRadius: 8 },
  loading: { marginVertical: 10 },
  rail: { width: 53, alignItems: 'center', gap: 9, borderRightWidth: StyleSheet.hairlineWidth },
  railBody: { flex: 1, minHeight: 0, alignSelf: 'stretch' },
  railItems: { alignItems: 'center', gap: 9 },
  railAccount: { width: 43, height: 47, alignItems: 'center', justifyContent: 'center' },
});
