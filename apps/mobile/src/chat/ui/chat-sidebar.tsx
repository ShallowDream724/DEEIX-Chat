import type { ConversationProjectResponse, ConversationResponse } from '@deeix/api-contract';
import { ArrowLeft, Blend, BookOpen, ChevronDown, ChevronRight, Folder, Layers, List, MessageCircleMore, PanelLeft, Plus, Search } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Image, Keyboard, Pressable, SectionList, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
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
import type { ChatTheme } from './theme';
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
  const accountAvatar = <ProfileAvatar session={session} size={29} rounded />;
  const showAccount = () => {
    Keyboard.dismiss();
    if (open) onOpen();
    setAccountOpen(true);
  };
  const accountMenu = accountOpen && <AccountMenu anchor={accountAnchor} session={session} capabilities={capabilities}
    colors={colors} dark={dark} onClose={() => setAccountOpen(false)} onWorkspace={onWorkspace} onLogout={onLogout} />;
  const select = (item: Thread) => onConversation(item.publicID, projectStore.rows.find((entry) => entry.publicID === item.projectID));
  const searchDialog = active && searchOpen && <ConversationSearch session={session} colors={colors} dark={dark} recent={recent}
    currentID={currentID} onClose={() => setSearchOpen(false)} onSelect={select} />;
  const mainLinks = [
    { icon: MessageCircleMore, label: '对话', path: workspaceRoutes.recent },
    { icon: Layers, label: '文件', path: workspaceRoutes.files },
    ...(knowledgeBaseEnabled ? [{ icon: BookOpen, label: '知识库', path: workspaceRoutes.knowledgeBases }] : []),
    { icon: Blend, label: '指令库', path: workspaceRoutes.library },
  ];
  const commands = !selectedProjectID ? (
    <View style={fixedCommands ? styles.commandsArea : undefined}>
      <View style={styles.commands}>
        <MenuRow colors={colors} icon={Plus} label="新对话" onPress={onNew} />
        <MenuRow colors={colors} icon={Search} label="搜索" onPress={() => setSearchOpen(true)} />
      </View>
      <View style={styles.commands}>
        {mainLinks.map(({ icon, label, path }) => <MenuRow key={path} colors={colors} icon={icon} label={label} onPress={() => onWorkspace(path)} />)}
      </View>
    </View>
  ) : null;
  if (drawer ? !drawer.visible : !open) return tablet ? <>
    <View style={[styles.rail, { backgroundColor: colors.surface, borderRightColor: colors.border, paddingTop: insets.top + 6, paddingBottom: insets.bottom }]}>
      <IconButton colors={colors} icon={PanelLeft} label="展开侧边栏" onPress={() => { navigate(); onOpen(); }} />
      <View style={styles.railGroup}>
        <IconButton colors={colors} icon={Plus} label="新对话" onPress={onNew} />
        <IconButton colors={colors} icon={Search} label="搜索" onPress={() => setSearchOpen(true)} />
      </View>
      <View style={styles.railGroup}>
        {mainLinks.map(({ icon, label, path }) => <IconButton key={path} colors={colors} icon={icon} label={label} onPress={() => onWorkspace(path)} />)}
      </View>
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
      style={[styles.panel, {
        width: drawer?.width ?? 274, backgroundColor: colors.surface, borderRightColor: colors.border,
        paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: drawer ? insets.left : 0,
      }, drawer && [styles.drawer, { transform: [{ translateX: drawer.translateX }] }]]}>
      <View style={styles.header}>
        {selectedProjectID && <IconButton icon={ArrowLeft} label="返回" colors={colors} size={38} onPress={() => navigate()} />}
        {!selectedProjectID ? (
          <View accessible accessibilityRole="header" accessibilityLabel="DEEIX" style={styles.heading}>
            <Image source={require('../../../assets/login-logo.png')} accessible={false} resizeMode="contain" style={[styles.wordmark, { tintColor: colors.foreground }]} />
          </View>
        ) : <Text accessibilityRole="header" numberOfLines={1} style={[styles.heading, { color: colors.foreground }]}>{project?.name || '项目'}</Text>}
        <IconButton icon={PanelLeft} label={tablet ? '收起侧边栏' : '关闭侧边栏'} colors={colors} size={40} onPress={onClose} />
      </View>
      {fixedCommands && commands}
      <SectionList sections={sections} style={styles.body} keyboardShouldPersistTaps="handled" stickySectionHeadersEnabled={false}
        key={selectedProjectID ?? 'home'}
        keyExtractor={(row) => 'item' in row ? row.item.publicID : row.kind + row.label} onEndReached={loadMore} onEndReachedThreshold={0.55}
        initialNumToRender={20} windowSize={7}
        ListHeaderComponent={project ? (
          <View>
            <MenuRow colors={colors} icon={Plus} label="项目内新对话" onPress={() => onProjectChat(project)} />
            <MenuRow colors={colors} icon={Folder} label="管理项目"
              onPress={() => onWorkspace(`${workspaceRoutes.projects}?project=${encodeURIComponent(project.publicID)}`)} />
          </View>
        ) : fixedCommands ? null : commands}
        renderSectionHeader={({ section }) => section.title ? (
          <View style={styles.sectionHeader}>
            <Pressable accessibilityRole="button" accessibilityState={{ expanded: !collapsed[section.id] }}
              onPress={() => setCollapsed((old) => ({ ...old, [section.id]: !old[section.id] }))}
              style={styles.sectionTitle}>
              <Text style={{ color: colors.muted, fontSize: 13, fontWeight: '500' }}>{section.title}</Text>
              {collapsed[section.id] ? <ChevronRight size={13} color={colors.muted} /> : <ChevronDown size={13} color={colors.muted} />}
            </Pressable>
            {section.id === 'projects' && <IconButton colors={colors} icon={Plus} label="新建项目"
              size={34} onPress={() => onWorkspace(workspaceRoutes.projects + '?create=true')} />}
          </View>
        ) : null}
        renderItem={({ item: row }) => {
          if (row.kind === 'project') return <MenuRow colors={colors} icon={Folder} label={row.item.name} onPress={() => navigate(row.item)}
            tail={<ChevronRight size={15} color={colors.muted} />} />;
          if (row.kind === 'thread') return <ConversationRow item={row.item} current={row.item.publicID === currentID} colors={colors}
            onOpen={select} onActions={showActions} recordAnchor={recordAnchor} />;
          if (row.kind === 'all-starred') return <MenuRow colors={colors} icon={List} label={row.label} onPress={() => onWorkspace(allStarred)} />;
          if (row.kind === 'manage-projects') return <MenuRow colors={colors} icon={Folder} label={row.label} onPress={() => onWorkspace(workspaceRoutes.projects)} />;
          return <Text accessibilityRole={row.kind === 'group' ? 'header' : undefined} style={[styles.empty, { color: colors.subtle }]}>{row.label}</Text>;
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

function ConversationRow({ item, current, colors, onOpen, onActions, recordAnchor }: {
  item: Thread; current: boolean; colors: ChatTheme; onOpen: (item: Thread) => void; onActions: (target: Thread) => void;
  recordAnchor: (id: string, node: View | null) => void;
}) {
  const anchor = useCallback((node: View | null) => recordAnchor(item.publicID, node), [item.publicID, recordAnchor]);
  const showActions = () => onActions(item);
  return <Pressable ref={anchor} collapsable={false} accessibilityRole="button" accessibilityState={{ selected: current }}
    accessibilityActions={[{ name: 'conversationMenu', label: '会话菜单' }]}
    onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'conversationMenu') showActions(); }}
    onPress={() => onOpen(item)} onLongPress={showActions} delayLongPress={430}
    style={({ pressed }) => [styles.threadButton, { backgroundColor: pressed || current ? colors.bubble : 'transparent' }]}>
    <Text numberOfLines={1} style={{ color: colors.foreground, fontWeight: current ? '600' : '400', fontSize: 14 }}>{item.title || '新对话'}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  panel: { flexGrow: 0, flexShrink: 0, minHeight: 0, height: '100%', borderRightWidth: StyleSheet.hairlineWidth },
  drawer: { position: 'absolute', top: 0, left: 0, zIndex: 2 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 53, paddingLeft: 15, paddingRight: 8 },
  heading: { flex: 1, fontSize: 17, fontWeight: '600' },
  wordmark: { width: 66, height: 24 },
  body: { flex: 1, paddingHorizontal: 9 },
  commandsArea: { paddingHorizontal: 9 },
  commands: { marginBottom: 8 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', marginTop: 7 },
  sectionTitle: { flex: 1, minHeight: 34, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 9, gap: 4 },
  empty: { fontSize: 12, paddingHorizontal: 9, paddingVertical: 5 },
  threadButton: { minHeight: 42, justifyContent: 'center', paddingHorizontal: 9, borderRadius: 8 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, marginHorizontal: 9, paddingVertical: 4 },
  account: { flexDirection: 'row', alignItems: 'center', minHeight: 49, paddingHorizontal: 8, gap: 9, borderRadius: 8 },
  loading: { marginVertical: 10 },
  rail: { width: 53, alignItems: 'center', gap: 9, paddingTop: 6, borderRightWidth: StyleSheet.hairlineWidth },
  railGroup: { gap: 2 },
  railAccount: { marginTop: 'auto', width: 43, height: 47, alignItems: 'center', justifyContent: 'center' },
});
