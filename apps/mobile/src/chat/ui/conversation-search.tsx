import type { ConversationSearchPageResponse, ConversationSearchResultResponse } from '@deeix/api-contract';
import { Archive, ArrowRight, Folder, MessageCircleMore, Search, X } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, SectionList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileSession } from '../../session/types';
import { AndroidSystemBars } from '../../system/android-system-bars';
import { requestData } from './chat-web-api';
import { IconButton, TextButton } from './controls';
import type { ChatTheme } from './theme';

type Result = ConversationSearchResultResponse;
type Page = {
  query: string;
  number: number;
  rows: Result[];
  hasMore: boolean;
  status: 'loading' | 'ready' | 'error';
};
const pageSize = 20;
const emptyResults: Result[] = [];
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });

function dateGroups(rows: readonly Result[]) {
  const now = new Date();
  const today = now.toDateString();
  const year = now.getFullYear();
  const groups = new Map<number, { key: string; title: string; data: { item: Result; date: string }[] }>();
  for (const item of rows) {
    const date = new Date(item.updatedAt);
    const valid = Number.isFinite(date.getTime());
    const sameDay = valid && date.toDateString() === today;
    const sameYear = valid && date.getFullYear() === year;
    const month = valid ? `${date.getMonth() + 1}月` : '';
    const datePrefix = sameDay ? '' : sameYear ? month : valid ? `${date.getFullYear()}年${month}` : '';
    const label = valid ? `${datePrefix ? `${datePrefix}${date.getDate()}日 ` : ''}${clock.format(date)}` : '';
    const order = sameDay ? Infinity : valid ? date.getFullYear() * 12 + date.getMonth() : -Infinity;
    const title = sameDay ? '今天' : sameYear ? month : datePrefix;
    const group = groups.get(order);
    if (group) group.data.push({ item, date: label });
    else groups.set(order, { key: String(order), title, data: [{ item, date: label }] });
  }
  return [...groups.entries()].sort(([a], [b]) => b - a).map(([, group]) => group);
}

function useSearchPage(request: MobileSession['request'], query: string) {
  const [state, setState] = useState<Page>();
  const pending = useRef<AbortController | null>(null);
  const load = useCallback((term: string, page: number, previous = emptyResults) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const next: Page = { query: term, number: page, rows: previous, hasMore: false, status: 'loading' };
    setState(next);

    const complete = (result?: ConversationSearchPageResponse) => {
      if (pending.current !== controller || controller.signal.aborted) return;
      pending.current = null;
      clearTimeout(deadline);
      if (!result) {
        setState({ ...next, status: 'error' });
        return;
      }
      const byID = new Map(previous.map((item) => [item.publicID, item]));
      for (const item of result.results ?? []) byID.set(item.publicID, item);
      setState({ ...next, status: 'ready', rows: [...byID.values()], hasMore: result.hasMore });
    };
    const params = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
    if (term) params.set('q', term);
    const timer = setTimeout(() => {
      void requestData<ConversationSearchPageResponse>(request, `/api/v1/conversations/search?${params}`, { signal: controller.signal })
        .then(complete, () => complete());
    }, term && page === 1 ? 250 : 0);
    const deadline = setTimeout(() => { complete(); controller.abort(); }, 20_000);
    controller.signal.addEventListener('abort', () => { clearTimeout(timer); clearTimeout(deadline); }, { once: true });
  }, [request]);

  useEffect(() => {
    load(query, 1);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [load, query]);

  const page = state?.query === query ? state : undefined;
  return {
    page,
    more: () => { if (!pending.current && page?.status === 'ready' && page.hasMore) load(query, page.number + 1, page.rows); },
    retry: () => { if (!pending.current && page?.status === 'error') load(query, page.number, page.rows); },
  };
}

export function ConversationSearch({ session, colors, dark, recent, currentID, onClose, onSelect }: {
  session: MobileSession; colors: ChatTheme; dark: boolean; recent: readonly Result[]; currentID?: string;
  onClose: () => void; onSelect: (item: Result) => void;
}) {
  const insets = useSafeAreaInsets();
  const [value, setValue] = useState('');
  const [keyboardInset, setKeyboardInset] = useState(0);
  const input = useRef<TextInput>(null);
  const query = value.trim().toLocaleLowerCase();
  const { page, more, retry } = useSearchPage(session.request, query);
  const searchRows = page?.rows ?? emptyResults;
  const rows = useMemo(() => {
    if (query) return searchRows;
    if (!searchRows.length) return recent;
    const recentIDs = new Set(recent.map((item) => item.publicID));
    return [...recent, ...searchRows.filter((item) => !recentIDs.has(item.publicID))];
  }, [query, recent, searchRows]);
  const sections = useMemo(() => dateGroups(rows), [rows]);
  const firstResult = sections[0]?.data[0]?.item;
  const failed = page?.status === 'error';
  const loading = !page || page.status === 'loading';
  const searching = query.length > 0;
  const dismiss = () => { Keyboard.dismiss(); onClose(); };
  const choose = (item: Result) => { dismiss(); onSelect(item); };

  return <Modal transparent animationType="fade" onRequestClose={dismiss} onShow={() => input.current?.focus()}
    statusBarTranslucent navigationBarTranslucent supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}>
    <View collapsable={false} style={[styles.overlay, { backgroundColor: colors.scrim }]}>
      <AndroidSystemBars dark={dark} onKeyboardInset={setKeyboardInset} />
      <Pressable style={StyleSheet.absoluteFill} onPress={dismiss} accessible={false} importantForAccessibility="no" />
      <KeyboardAvoidingView pointerEvents="box-none" behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.layout, { marginBottom: keyboardInset, marginTop: insets.top + 12, marginLeft: insets.left + 16, marginRight: insets.right + 16 }]}>
        <View accessibilityViewIsModal style={[styles.dialog, { backgroundColor: colors.background, borderColor: colors.border }]}>
          <View style={[styles.inputRow, { borderBottomColor: colors.border }]}>
            <Search size={18} strokeWidth={1.4} color={colors.muted} accessible={false} />
            <TextInput ref={input} value={value} onChangeText={setValue} accessibilityLabel="搜索对话或消息内容" placeholder="搜索对话或消息内容"
              placeholderTextColor={colors.subtle} style={[styles.input, { color: colors.foreground }]} maxLength={200}
              autoCapitalize="none" autoCorrect={false} returnKeyType="search" submitBehavior="submit"
              onSubmitEditing={() => { if (firstResult) choose(firstResult); else Keyboard.dismiss(); }} />
            <IconButton icon={X} colors={colors} size={36} label={value ? '清空搜索' : '关闭搜索'} onPress={() => {
              if (!value) { dismiss(); return; }
              setValue('');
              input.current?.focus();
            }} />
          </View>
          <SectionList key={query} sections={sections} style={styles.list} contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled" stickySectionHeadersEnabled={false}
            keyExtractor={({ item }) => item.publicID} onEndReached={more} onEndReachedThreshold={0.4}
            renderSectionHeader={({ section }) => section.title ? (
              <Text accessibilityRole="header" style={[styles.group, { color: colors.muted }]}>{section.title}</Text>
            ) : null}
            renderItem={({ item: { item, date } }) => {
              const selected = currentID === item.publicID;
              return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={() => choose(item)}
                style={({ pressed }) => [styles.result, { backgroundColor: selected || pressed ? colors.bubble : 'transparent' }]}>
                <MessageCircleMore size={16} strokeWidth={1.4} color={colors.muted} accessible={false} />
                <Text numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>{item.title?.trim() || '新对话'}</Text>
                {!!item.projectName && <View style={[styles.badge, { backgroundColor: colors.surface }]}>
                  <Folder size={11} strokeWidth={1.4} color={colors.muted} accessible={false} />
                  <Text numberOfLines={1} style={[styles.meta, { color: colors.muted }]}>{item.projectName}</Text>
                </View>}
                {item.status === 'archived' && <Archive size={13} strokeWidth={1.4} color={colors.muted} accessibilityLabel="已归档" />}
                {selected ? <ArrowRight size={15} strokeWidth={1.4} color={colors.muted} accessible={false} /> :
                  <Text style={[styles.meta, { color: colors.subtle }]}>{date}</Text>}
              </Pressable>;
            }}
            ListEmptyComponent={<View style={styles.empty}>
              {searching && loading && <ActivityIndicator color={colors.muted} />}
              <Text style={[styles.meta, { color: colors.muted }]}>{!searching ? '暂无最近对话' : loading ? '正在搜索相关内容…' : failed ? '暂时无法加载对话' : '没有找到匹配的结果'}</Text>
              {searching && failed && <TextButton colors={colors} label="重试" onPress={retry} />}
            </View>}
            ListFooterComponent={rows.length && page && page.number > 1 && (failed || loading) ? <View style={styles.more}>
              {failed ? <TextButton colors={colors} label="重新加载更多对话" onPress={retry} /> : <ActivityIndicator color={colors.muted} />}
            </View> : null} />
        </View>
      </KeyboardAvoidingView>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1 },
  layout: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingBottom: 12 },
  dialog: { width: '100%', maxWidth: 560, minHeight: 0, flexShrink: 1, borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: 'hidden' },
  inputRow: { flexDirection: 'row', flexShrink: 0, alignItems: 'center', minHeight: 49, paddingLeft: 14, paddingRight: 5, gap: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, minWidth: 0, paddingVertical: 9, fontSize: 15 },
  list: { maxHeight: 320, minHeight: 0, flexGrow: 0, flexShrink: 1 },
  listContent: { padding: 7 },
  group: { paddingTop: 7, paddingBottom: 3, paddingHorizontal: 8, fontSize: 12, fontWeight: '500' },
  result: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 8, minHeight: 44, borderRadius: 7 },
  title: { flex: 1, fontSize: 13, fontWeight: '500' },
  badge: { maxWidth: '24%', flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 4, paddingVertical: 2, borderRadius: 3 },
  meta: { fontSize: 11, fontVariant: ['tabular-nums'], flexShrink: 1 },
  empty: { minHeight: 126, justifyContent: 'center', alignItems: 'center', gap: 7 },
  more: { minHeight: 38, justifyContent: 'center', alignItems: 'center' },
});
