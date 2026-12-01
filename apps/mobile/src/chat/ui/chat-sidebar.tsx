import type { ConversationProjectResponse, ConversationResponse, ConversationSearchResultResponse } from '@deeix/api-contract';
import { ArrowLeft, Blend, ChevronDown, ChevronRight, Folder, Layers, LogOut, MessageCircleMore, MessageSquare, PanelLeft, Plus, Search, Settings, ShieldCheck, Star } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, KeyboardAvoidingView, Modal, Platform, Pressable, SectionList, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileSession } from '../../session/types';
import { AndroidSystemBars } from '../../system/android-system-bars';
import { IconButton, MenuRow, TextButton } from './controls';
import { requestData, resolveHttpURL } from './chat-web-api';
import type { ChatTheme } from './theme';

type Thread = ConversationResponse | ConversationSearchResultResponse;
type SectionKey = 'projects' | 'starred' | 'recent' | 'search';
type Row = { kind: 'thread'; item: Thread } | { kind: 'project'; item: ConversationProjectResponse } | { kind: 'empty'; label: string };
type Section = { id: SectionKey; title: string; data: Row[] };

export function ChatSidebar({ colors, dark, tablet, open, session, currentID, conversations, historyLoading, hasMore, onLoadMore, onOpen, onClose, onNew, onConversation, onStar, onWorkspace, onLogout }: {
  colors: ChatTheme; dark: boolean; tablet: boolean; open: boolean; session: MobileSession; currentID?: string;
  conversations: ConversationResponse[]; historyLoading: boolean; hasMore: boolean;
  onLoadMore: () => void; onOpen: () => void; onClose: () => void; onNew: () => void;
  onConversation: (id: string) => void; onStar: (id: string, starred: boolean) => void;
  onWorkspace: (path: string) => void; onLogout: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [view, setView] = useState<'home' | 'search' | 'recent' | 'project'>('home');
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<Thread[]>([]);
  const [projects, setProjects] = useState<ConversationProjectResponse[]>([]);
  const [project, setProject] = useState<ConversationProjectResponse | null>(null);
  const [requestState, setRequestState] = useState<'pending' | 'error' | 'idle'>('idle');
  const [searchPage, setSearchPage] = useState(1);
  const [searchHasMore, setSearchHasMore] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [collapsed, setCollapsed] = useState<Partial<Record<SectionKey, boolean>>>({});
  const [accountOpen, setAccountOpen] = useState(false);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const request = session.request;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void requestData<ConversationProjectResponse[]>(request, '/api/v1/conversation-projects?status=active', { signal: controller.signal })
      .then((items) => setProjects(items ?? []), () => undefined);
    return () => controller.abort();
  }, [open, request]);

  useEffect(() => {
    if (!open || (view !== 'search' && view !== 'project')) return;
    const q = query.trim();
    if (view === 'search' && !q) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      setRequestState('pending');
      const path = view === 'project' && project
        ? `/api/v1/conversations?status=active&page=${searchPage}&page_size=25&project=${encodeURIComponent(project.publicID)}`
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
  }, [open, project, query, request, searchAttempt, searchPage, view]);

  const visibleSearch = useMemo(() => search.map((item) => conversations.find((thread) => thread.publicID === item.publicID) ?? item), [search, conversations]);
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
    setProject(nextProject ?? null);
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
    if (view === 'home' || view === 'recent' || (view === 'search' && !query.trim())) {
      if (hasMore && !historyLoading) onLoadMore();
    } else if (searchHasMore && requestState === 'idle') {
      setRequestState('pending');
      setSearchPage((page) => page + 1);
    }
  }

  const userName = session.user.displayName || session.user.email || '账户';
  const avatar = resolveHttpURL(session.origin, session.user.avatarURL);
  const accountAvatar = avatar ? <Image source={{ uri: avatar }} style={styles.avatar} /> : (
    <View style={[styles.avatar, { backgroundColor: colors.foreground }]}><Text style={{ color: colors.inverse, fontSize: 13, fontWeight: '600' }}>{Array.from(userName)[0]?.toLocaleUpperCase()}</Text></View>
  );
  if (!open) return tablet ? (
    <View style={[styles.rail, { backgroundColor: colors.surface, borderRightColor: colors.border, paddingTop: insets.top + 6, paddingBottom: insets.bottom }]}>
      <IconButton colors={colors} icon={PanelLeft} label="展开侧边栏" onPress={() => { navigate('home'); onOpen(); }} />
      <View style={styles.railGroup}>
        <IconButton colors={colors} icon={Plus} label="新对话" onPress={onNew} />
        <IconButton colors={colors} icon={Search} label="搜索" onPress={() => { navigate('search'); onOpen(); }} />
      </View>
      <View style={styles.railGroup}>
        <IconButton colors={colors} icon={MessageCircleMore} label="对话" onPress={() => { navigate('recent'); onOpen(); }} />
        <IconButton colors={colors} icon={Layers} label="文件" onPress={() => onWorkspace('/files')} />
        <IconButton colors={colors} icon={Blend} label="指令库" onPress={() => onWorkspace('/library')} />
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={userName} onPress={() => { navigate('home'); setAccountOpen(true); onOpen(); }} style={styles.railAccount}>{accountAvatar}</Pressable>
    </View>
  ) : null;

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
              <MenuRow colors={colors} icon={Layers} label="文件" onPress={() => onWorkspace('/files')} />
              <MenuRow colors={colors} icon={Blend} label="指令库" onPress={() => onWorkspace('/library')} />
            </View>
          </View>
        ) : view === 'search' ? (
          <View style={[styles.search, { borderColor: colors.border, backgroundColor: colors.background }]}>
            <Search size={16} color={colors.muted} />
            <TextInput autoFocus value={query} onChangeText={changeQuery} accessibilityLabel="搜索对话或消息" placeholder="搜索对话或消息" placeholderTextColor={colors.subtle} style={[styles.searchInput, { color: colors.foreground }]} returnKeyType="search" />
          </View>
        ) : view === 'project' && project ? (
          <MenuRow colors={colors} icon={Plus} label="项目内新对话" onPress={() => onWorkspace(`/chat?project_id=${encodeURIComponent(project.publicID)}`)} />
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
          const item = row.item;
          const current = item.publicID === currentID;
          const name = item.title || '新对话';
          return (
            <View style={[styles.thread, { backgroundColor: current ? colors.bubble : 'transparent' }]}>
              <Pressable accessibilityRole="button" accessibilityState={{ selected: current }} onPress={() => onConversation(item.publicID)}
                style={({ pressed }) => [styles.threadButton, { backgroundColor: pressed ? colors.bubble : 'transparent' }]}>
                <MessageSquare color={colors.muted} size={16} strokeWidth={1.65} />
                <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontWeight: current ? '600' : '400', fontSize: 14 }}>{name}</Text>
              </Pressable>
              <IconButton colors={colors} icon={Star} label={item.isStarred ? `取消星标，${name}` : `设为星标，${name}`} color={item.isStarred ? colors.accent : colors.subtle}
                accessibilityState={{ selected: item.isStarred }} size={39} iconSize={15} onPress={() => onStar(item.publicID, !item.isStarred)} />
            </View>
          );
        }}
        ListFooterComponent={requestState === 'error' ? <TextButton colors={colors} label="重试" onPress={() => setSearchAttempt((n) => n + 1)} /> : (historyLoading || requestState === 'pending') ? <ActivityIndicator style={styles.loading} color={colors.muted} /> : null} />
      <View style={[styles.footer, { borderTopColor: colors.border }]}>
        {accountOpen && (
          <View>
            <MenuRow colors={colors} icon={Settings} label="设置" onPress={() => onWorkspace('/settings/general')} />
            {session.user.role === 'admin' && <MenuRow colors={colors} icon={ShieldCheck} label="管理后台" onPress={() => onWorkspace('/admin')} />}
            <MenuRow colors={colors} icon={LogOut} label="退出登录" onPress={onLogout} />
          </View>
        )}
        <Pressable accessibilityRole="button" accessibilityLabel={userName} accessibilityState={{ expanded: accountOpen }}
          onPress={() => setAccountOpen((value) => !value)} style={({ pressed }) => [styles.account, { backgroundColor: pressed ? colors.bubble : 'transparent' }]}>
          {accountAvatar}
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontWeight: '500', fontSize: 14 }}>{userName}</Text>
          <ChevronDown size={15} strokeWidth={1.65} color={colors.muted} />
        </Pressable>
      </View>
    </View>
  );
  if (tablet) return panel;
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View collapsable={false} style={[styles.overlay, { backgroundColor: colors.scrim }]}>
        <AndroidSystemBars dark={dark} onKeyboardInset={setKeyboardInset} />
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <KeyboardAvoidingView pointerEvents="box-none" behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={[styles.overlay, { marginBottom: keyboardInset }]}>{panel}</KeyboardAvoidingView>
      </View>
    </Modal>
  );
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
  thread: { flexDirection: 'row', alignItems: 'center', borderRadius: 8 },
  threadButton: { flex: 1, minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 9, paddingLeft: 9, borderRadius: 8 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, marginHorizontal: 9, paddingVertical: 4 },
  account: { flexDirection: 'row', alignItems: 'center', minHeight: 49, paddingHorizontal: 8, gap: 9, borderRadius: 8 },
  avatar: { width: 29, height: 29, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  search: { flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 41, paddingHorizontal: 9, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, marginVertical: 5 },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 6 },
  loading: { marginVertical: 10 },
  rail: { width: 53, alignItems: 'center', gap: 9, paddingTop: 6, borderRightWidth: StyleSheet.hairlineWidth },
  railGroup: { gap: 2 },
  railAccount: { marginTop: 'auto', width: 43, height: 47, alignItems: 'center', justifyContent: 'center' },
});
