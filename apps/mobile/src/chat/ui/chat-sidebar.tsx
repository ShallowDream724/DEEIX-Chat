import type { ConversationProjectResponse, ConversationResponse } from '@deeix/api-contract';
import { ArrowLeft, Blend, BookOpen, ChevronDown, ChevronRight, Folder, Layers, MessageCircleMore, PanelLeft, Plus, Search } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, SectionList, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileSession } from '../../session/types';
import { useSessionProjects } from '../../session/session-data';
import { useMobileCapabilities } from '../../session/use-mobile-capabilities';
import { AndroidSystemBars } from '../../system/android-system-bars';
import { workspaceRoutes } from '../../workspace/workspaceRoutes';
import { AccountMenu } from './account-menu';
import { IconButton, MenuRow, TextButton } from './controls';
import { ProfileAvatar } from '../../settings/ProfileAvatar';
import { requestData } from './chat-web-api';
import { ConversationActions, type HistoryActions, type HistoryConversation } from './conversation-actions';
import type { ChatTheme } from './theme';

type Thread = HistoryConversation;
type SectionKey = 'projects' | 'starred' | 'recent' | 'search';
type Row = { kind: 'thread'; item: Thread } | { kind: 'project'; item: ConversationProjectResponse } | { kind: 'empty'; label: string };
type Section = { id: SectionKey; title: string; data: Row[] };

export function ChatSidebar({ colors, dark, tablet, open, active, session, currentID, conversations, historyLoading, hasMore, actions, onLoadMore, onOpen, onClose, onNew, onConversation, onProjectChat, onCurrentRemoved, onDeleted, onWorkspace, onLogout }: {
  colors: ChatTheme; dark: boolean; tablet: boolean; open: boolean; active: boolean; session: MobileSession; currentID?: string;
  conversations: ConversationResponse[]; historyLoading: boolean; hasMore: boolean; actions: HistoryActions;
  onLoadMore: () => void; onOpen: () => void; onClose: () => void; onNew: () => void;
  onConversation: (id: string, project?: ConversationProjectResponse) => void;
  onProjectChat: (project: ConversationProjectResponse) => void;
  onCurrentRemoved: (id: string, deleted: boolean) => void; onDeleted: (id: string) => void;
  onWorkspace: (path: string) => void; onLogout: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [view, setView] = useState<'home' | 'search' | 'recent' | 'project'>('home');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<Thread[]>([]);
  const [selectedProjectID, setSelectedProjectID] = useState<string>();
  const [requestState, setRequestState] = useState<'pending' | 'error' | 'idle'>('idle');
  const [searchPage, setSearchPage] = useState(1);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [collapsed, setCollapsed] = useState<Partial<Record<SectionKey, boolean>>>({});
  const [accountOpen, setAccountOpen] = useState(false);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [target, setTarget] = useState<Thread>();
  const accountAnchor = useRef<View>(null);
  const rowAnchors = useRef(new Map<string, View>());
  const capabilities = useMobileCapabilities(session);
  const request = session.request;
  const projectStore = useSessionProjects(session, active && open);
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
  }, [open, tablet]);

  useEffect(() => {
    if (!active || !open || view !== 'project' || projectID || projectStore.value === undefined || projectStore.error) return;
    setView('home');
    setSelectedProjectID(undefined);
  }, [active, open, projectID, projectStore.error, projectStore.value, view]);

  useEffect(() => {
    if (!open || !active || (view !== 'search' && view !== 'project')) return;
    const q = query.trim();
    if (view === 'search' && !q || view === 'project' && !projectID) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      setRequestState('pending');
      const path = view === 'project' && projectID
        ? `/api/v1/conversations?status=active&page=${searchPage}&page_size=25&project=${encodeURIComponent(projectID)}`
        : `/api/v1/conversations/search?page=${searchPage}&page_size=25&q=${encodeURIComponent(q)}`;
      void requestData<{ results: Thread[]; hasMore?: boolean; total?: number }>(request, path, { signal: controller.signal })
        .then((result) => {
          if (controller.signal.aborted) return;
          const items = result?.results ?? [];
          setSearch((previous) => searchPage === 1 ? items : [...previous, ...items.filter((next) => !previous.some((item) => item.publicID === next.publicID))]);
          setSearchHasMore(result?.hasMore ?? (result?.total ?? 0) > searchPage * 25);
          setRequestState('idle');
        }, () => { if (!controller.signal.aborted) setRequestState('error'); });
    }, view === 'search' && searchPage === 1 ? 220 : 0);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [active, open, projectID, query, request, searchAttempt, searchPage, view]);

  const conversationsByID = useMemo(() => new Map(conversations.map((item) => [item.publicID, item])), [conversations]);
  const visibleSearch = useMemo(() => search.map((item) => conversationsByID.get(item.publicID) ?? item)
    .filter((item) => view !== 'project' || (item.status === 'active' && item.projectID === projectID)), [search, conversationsByID, projectID, view]);
  const sections = useMemo<Section[]>(() => {
    const display = (items: Thread[], empty: string): Row[] => items.length ? items.map((item) => ({ kind: 'thread', item })) : [{ kind: 'empty', label: empty }];
    if (view === 'search' || view === 'project') return [{ id: 'search', title: '', data: requestState === 'idle' ? display(visibleSearch, query.trim() ? '未找到相关对话' : '暂无对话') : display(visibleSearch, '') }];
    if (view === 'recent') return [{ id: 'recent', title: '', data: display(conversations, '暂无对话') }];
    return [
      { id: 'projects', title: '项目', data: collapsed.projects ? [] : projects.length ? projects.map((item) => ({ kind: 'project', item })) : [{ kind: 'empty', label: '暂无项目' }] },
      { id: 'starred', title: '星标', data: collapsed.starred ? [] : display(conversations.filter((item) => item.isStarred), '暂无星标对话') },
      { id: 'recent', title: '最近', data: collapsed.recent ? [] : display(conversations.filter((item) => !item.isStarred && !item.projectID), '暂无对话') },
    ];
  }, [collapsed, conversations, projects, query, requestState, view, visibleSearch]);

  function navigate(next: typeof view, nextProject?: ConversationProjectResponse) {
    setView(next);
    setQuery('');
    setSelectedProjectID(nextProject?.publicID);
    setSearch([]);
    setSearchPage(1);
    setSearchHasMore(false);
    setRequestState(next === 'project' ? 'pending' : 'idle');
    setAccountOpen(false);
  }

  function changeQuery(value: string) {
    setQuery(value);
    setSearch([]);
    setSearchPage(1);
    setSearchHasMore(false);
    setRequestState(value.trim() ? 'pending' : 'idle');
  }

  function loadMore() {
    if (!active || !open) return;
    if (view === 'home' || view === 'recent' || (view === 'search' && !query.trim())) {
      if (hasMore && !historyLoading) onLoadMore();
    } else if (searchHasMore && requestState === 'idle') {
      setRequestState('pending');
      setSearchPage((page) => page + 1);
    }
  }

  function showActions(next: Thread) {
    Keyboard.dismiss();
    onOpen();
    setTarget(next);
  }

  function onChanged(id: string, updated?: ConversationResponse, change?: 'mutation' | 'archive' | 'delete' | 'share') {
    if (!updated) {
      setSearch((previous) => previous.filter((item) => item.publicID !== id));
      if (change === 'delete') onDeleted(id);
    } else {
      setSearch((previous) => previous.map((item) => item.publicID === id ? updated : item));
    }
    if (change !== 'share' && (view === 'project' || view === 'search' && query.trim())) {
      setSearchPage(1);
      setSearchAttempt((value) => value + 1);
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
  if (!open) return tablet ? <>
    <View style={[styles.rail, { backgroundColor: colors.surface, borderRightColor: colors.border, paddingTop: insets.top + 6, paddingBottom: insets.bottom }]}>
      <IconButton colors={colors} icon={PanelLeft} label="展开侧边栏" onPress={() => { navigate('home'); onOpen(); }} />
      <View style={styles.railGroup}>
        <IconButton colors={colors} icon={Plus} label="新对话" onPress={onNew} />
        <IconButton colors={colors} icon={Search} label="搜索" onPress={() => { navigate('search'); onOpen(); }} />
      </View>
      <View style={styles.railGroup}>
        <IconButton colors={colors} icon={MessageCircleMore} label="对话" onPress={() => { navigate('recent'); onOpen(); }} />
        <IconButton colors={colors} icon={Layers} label="文件" onPress={() => onWorkspace(workspaceRoutes.files)} />
        <IconButton colors={colors} icon={BookOpen} label="知识库" onPress={() => onWorkspace(workspaceRoutes.knowledgeBases)} />
        <IconButton colors={colors} icon={Blend} label="指令库" onPress={() => onWorkspace(workspaceRoutes.library)} />
        <IconButton colors={colors} icon={Folder} label="项目" onPress={() => onWorkspace(workspaceRoutes.projects)} />
      </View>
      <Pressable ref={accountAnchor} collapsable={false} accessibilityRole="button" accessibilityLabel={userName}
        accessibilityState={{ expanded: accountOpen }} onPress={showAccount} style={styles.railAccount}>{accountAvatar}</Pressable>
    </View>
    {accountMenu}
  </> : null;

  const title = view === 'search' ? '搜索' : view === 'recent' ? '对话' : project?.name || 'DEEIX';
  const panel = (
    <View accessibilityViewIsModal={!tablet} style={[styles.panel, { width: tablet ? 274 : Math.min(width - 36, 316), backgroundColor: colors.surface, borderRightColor: colors.border, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: tablet ? 0 : insets.left }]}>
      <View style={styles.header}>
        {view !== 'home' && <IconButton icon={ArrowLeft} label="返回" colors={colors} size={38} onPress={() => navigate('home')} />}
        {view === 'home' ? (
          <View accessible accessibilityRole="header" accessibilityLabel="DEEIX" style={styles.heading}>
            <Image source={require('../../../assets/login-logo.png')} accessible={false} resizeMode="contain" style={[styles.wordmark, { tintColor: colors.foreground }]} />
          </View>
        ) : <Text accessibilityRole="header" numberOfLines={1} style={[styles.heading, { color: colors.foreground }]}>{title}</Text>}
        <IconButton icon={PanelLeft} label={tablet ? '收起侧边栏' : '关闭侧边栏'} colors={colors} size={40} onPress={onClose} />
      </View>
      <SectionList sections={sections} style={styles.body} keyboardShouldPersistTaps="handled" stickySectionHeadersEnabled={false}
        keyExtractor={(row) => row.kind === 'empty' ? row.label : row.item.publicID} onEndReached={loadMore} onEndReachedThreshold={0.55}
        initialNumToRender={20} windowSize={7}
        ListHeaderComponent={view === 'home' ? (
          <View>
            <View style={styles.commands}>
              <MenuRow colors={colors} icon={Plus} label="新对话" onPress={onNew} />
              <MenuRow colors={colors} icon={Search} label="搜索" onPress={() => navigate('search')} />
            </View>
            <View style={styles.commands}>
              <MenuRow colors={colors} icon={MessageCircleMore} label="对话" onPress={() => navigate('recent')} />
              <MenuRow colors={colors} icon={Layers} label="文件" onPress={() => onWorkspace(workspaceRoutes.files)} />
              <MenuRow colors={colors} icon={BookOpen} label="知识库" onPress={() => onWorkspace(workspaceRoutes.knowledgeBases)} />
              <MenuRow colors={colors} icon={Blend} label="指令库" onPress={() => onWorkspace(workspaceRoutes.library)} />
              <MenuRow colors={colors} icon={Folder} label="项目" onPress={() => onWorkspace(workspaceRoutes.projects)} />
            </View>
          </View>
        ) : view === 'search' ? (
          <View style={[styles.search, { borderColor: colors.border, backgroundColor: colors.background }]}>
            <Search size={16} color={colors.muted} />
            <TextInput autoFocus value={query} onChangeText={changeQuery} accessibilityLabel="搜索对话或消息" placeholder="搜索对话或消息" placeholderTextColor={colors.subtle} style={[styles.searchInput, { color: colors.foreground }]} returnKeyType="search" />
          </View>
        ) : view === 'project' && project ? (
          <View>
            <MenuRow colors={colors} icon={Plus} label="项目内新对话" onPress={() => onProjectChat(project)} />
            <MenuRow colors={colors} icon={Folder} label="管理项目"
              onPress={() => onWorkspace(`${workspaceRoutes.projects}?project=${encodeURIComponent(project.publicID)}`)} />
          </View>
        ) : null}
        renderSectionHeader={({ section }) => section.title ? (
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: !collapsed[section.id] }}
            onPress={() => setCollapsed((old) => ({ ...old, [section.id]: !old[section.id] }))}
            style={styles.sectionTitle}>
            <Text style={{ flex: 1, color: colors.muted, fontSize: 13, fontWeight: '500' }}>{section.title}</Text>
            {collapsed[section.id] ? <ChevronRight size={13} color={colors.muted} /> : <ChevronDown size={13} color={colors.muted} />}
          </Pressable>
        ) : null}
        renderItem={({ item: row }) => {
          if (row.kind === 'empty') return row.label ? <Text style={[styles.empty, { color: colors.subtle }]}>{row.label}</Text> : null;
          if (row.kind === 'project') return <MenuRow colors={colors} icon={Folder} label={row.item.name} onPress={() => navigate('project', row.item)} tail={<ChevronRight size={15} color={colors.muted} />} />;
          return <ConversationRow item={row.item} current={row.item.publicID === currentID} colors={colors}
            onOpen={(id) => onConversation(id, projects.find((entry) => entry.publicID === row.item.projectID))}
            onActions={showActions} recordAnchor={recordAnchor} />;
        }}
        ListFooterComponent={requestState === 'error' ? <TextButton colors={colors} label="重试" onPress={() => setSearchAttempt((n) => n + 1)} /> : (historyLoading || requestState === 'pending') ? <ActivityIndicator style={styles.loading} color={colors.muted} /> : null} />
      <View style={[styles.footer, { borderTopColor: colors.border }]}>
        <Pressable ref={accountAnchor} collapsable={false} accessibilityRole="button" accessibilityLabel={userName} accessibilityState={{ expanded: accountOpen }}
          onPress={showAccount} style={({ pressed }) => [styles.account, { backgroundColor: pressed || accountOpen ? colors.bubble : 'transparent' }]}>
          {accountAvatar}
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontWeight: '500', fontSize: 14 }}>{userName}</Text>
          <ChevronDown size={15} strokeWidth={1.65} color={colors.muted} />
        </Pressable>
      </View>
    </View>
  );
  return <>
    {tablet ? panel : (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View collapsable={false} style={[styles.overlay, { backgroundColor: colors.scrim }]}>
        <AndroidSystemBars dark={dark} onKeyboardInset={setKeyboardInset} />
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <KeyboardAvoidingView pointerEvents="box-none" behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.overlay, { marginBottom: keyboardInset }]}>{panel}</KeyboardAvoidingView>
      </View>
    </Modal>
    )}
    {target && <ConversationActions key={target.publicID} item={conversationsByID.get(target.publicID) ?? target} getAnchor={getAnchor}
      projects={projectStore.value === undefined ? undefined : projects} actions={actions} session={session} canShare={capabilities.sharing} colors={colors} dark={dark} onClose={() => setTarget(undefined)}
      onChanged={onChanged} onCurrentRemoved={onCurrentRemoved} />}
    {accountMenu}
  </>;
}

function ConversationRow({ item, current, colors, onOpen, onActions, recordAnchor }: {
  item: Thread; current: boolean; colors: ChatTheme; onOpen: (id: string) => void; onActions: (target: Thread) => void;
  recordAnchor: (id: string, node: View | null) => void;
}) {
  const anchor = useCallback((node: View | null) => recordAnchor(item.publicID, node), [item.publicID, recordAnchor]);
  const showActions = () => onActions(item);
  return <Pressable ref={anchor} collapsable={false} accessibilityRole="button" accessibilityState={{ selected: current }}
    accessibilityActions={[{ name: 'conversationMenu', label: '会话菜单' }]}
    onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'conversationMenu') showActions(); }}
    onPress={() => onOpen(item.publicID)} onLongPress={showActions} delayLongPress={430}
    style={({ pressed }) => [styles.threadButton, { backgroundColor: pressed || current ? colors.bubble : 'transparent' }]}>
    <Text numberOfLines={1} style={{ color: colors.foreground, fontWeight: current ? '600' : '400', fontSize: 14 }}>{item.title || '新对话'}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1 },
  panel: { flexGrow: 0, flexShrink: 0, minHeight: 0, height: '100%', borderRightWidth: StyleSheet.hairlineWidth },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 53, paddingLeft: 15, paddingRight: 8 },
  heading: { flex: 1, fontSize: 17, fontWeight: '600' },
  wordmark: { width: 66, height: 24 },
  body: { flex: 1, paddingHorizontal: 9 },
  commands: { marginBottom: 8 },
  sectionTitle: { minHeight: 32, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 9, marginTop: 7 },
  empty: { fontSize: 12, paddingHorizontal: 9, paddingVertical: 5 },
  threadButton: { minHeight: 42, justifyContent: 'center', paddingHorizontal: 9, borderRadius: 8 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, marginHorizontal: 9, paddingVertical: 4 },
  account: { flexDirection: 'row', alignItems: 'center', minHeight: 49, paddingHorizontal: 8, gap: 9, borderRadius: 8 },
  search: { flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 41, paddingHorizontal: 9, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, marginVertical: 5 },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 6 },
  loading: { marginVertical: 10 },
  rail: { width: 53, alignItems: 'center', gap: 9, paddingTop: 6, borderRightWidth: StyleSheet.hairlineWidth },
  railGroup: { gap: 2 },
  railAccount: { marginTop: 'auto', width: 43, height: 47, alignItems: 'center', justifyContent: 'center' },
});
