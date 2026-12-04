import type { AnnouncementResponse } from '@deeix/api-contract';
import { ArrowLeft, ChevronRight, X } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  ANNOUNCEMENT_SORT_MODES, isAnnouncementRead, normalizeAnnouncementType, sortAnnouncements, type AnnouncementSortMode,
} from '../../../web/features/announcements/model/announcement-order';
import { IconButton, TextButton } from '../chat/ui/controls';
import { MessageMarkdown } from '../chat/ui/message-markdown';
import { RichReader } from '../chat/ui/rich-reader';
import { PictureViewer, type PictureSource } from '../pictures/PictureViewer';
import type { MobileLocale, MobileSession } from '../session/types';
import { AndroidSystemBars } from '../system/android-system-bars';
import { useMobileTheme, type ChatTheme } from '../theme/mobile-theme';

export type AnnouncementQueue = { status: 'loading' | 'error' } | { status: 'ready'; items: AnnouncementResponse[] };

const emptyItems: AnnouncementResponse[] = [];
const copy = {
  'en-US': {
    title: 'Announcements', close: 'Close', back: 'Back to announcements', unread: 'Unread', readAll: 'Mark all as read',
    failed: 'Unable to load announcements', empty: 'No current announcements', retry: 'Retry',
    sort: { default: 'Default', type: 'Type', time: 'Time' },
    types: { critical: 'Critical', warning: 'Warning', info: 'Information', normal: 'Normal', general: 'General' },
  },
  'zh-CN': {
    title: '公告', close: '关闭', back: '返回公告列表', unread: '未读', readAll: '全部已读',
    failed: '公告加载失败', empty: '暂无当前公告', retry: '重试',
    sort: { default: '默认', type: '类型', time: '时间' },
    types: { critical: '紧急', warning: '警告', info: '信息', normal: '常规', general: '一般' },
  },
};

// The type accents and unread dot use web's fixed Tailwind hues, not the theme: some themes make danger near-black.
const typeAccent = {
  critical: ['#ef4444', '#f87171'], warning: ['#eab308', '#facc15'], info: ['#3b82f6', '#60a5fa'], normal: ['#10b981', '#34d399'],
} as const;
const unreadDot = ['#ef4444', '#f87171'] as const;

// Hermes on Android formats every locale's numeric date as month/day/year, so build web's pattern directly.
function formatDate(value: string, locale: MobileLocale) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  const [year, month, day] = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0'));
  return locale === 'zh-CN' ? `${year}/${month}/${day}` : `${month}/${day}/${year}`;
}

function AnnouncementMeta({ item, labels, locale, colors, dark }: {
  item: AnnouncementResponse; labels: (typeof copy)[MobileLocale]['types']; locale: MobileLocale; colors: ChatTheme; dark: boolean;
}) {
  const type = normalizeAnnouncementType(item.type);
  const accent = type === 'general' ? colors.border : typeAccent[type][dark ? 1 : 0];
  return <View style={styles.meta}>
    <View style={[styles.accent, { backgroundColor: accent }]} />
    <Text style={[styles.metaText, (type === 'critical' || type === 'warning') && styles.important, { color: colors.muted }]}>{labels[type]}</Text>
    <Text style={[styles.metaText, styles.date, { color: colors.muted }]}>{formatDate(item.updatedAt, locale)}</Text>
  </View>;
}

export function AnnouncementPanel({ session, locale, queue, onRetry, onRead, onClose }: {
  session: MobileSession; locale: MobileLocale; queue: AnnouncementQueue; onRetry: () => void;
  onRead: (items: AnnouncementResponse[]) => Promise<AnnouncementResponse[]>;
  onClose: (unread: AnnouncementResponse[]) => void;
}) {
  const { colors, dark } = useMobileTheme();
  const t = copy[locale];
  const originalItems = queue.status === 'ready' ? queue.items : emptyItems;
  const hasList = originalItems.length > 1;
  const [selected, setSelected] = useState<AnnouncementResponse>();
  const [sort, setSort] = useState<AnnouncementSortMode>('default');
  const [rich, setRich] = useState(false);
  const [picture, setPicture] = useState<PictureSource>();
  const marked = useRef(new Set<number>());
  const [markedIDs, setMarkedIDs] = useState<ReadonlySet<number>>(marked.current);
  const active = selected ?? (originalItems.length === 1 ? originalItems[0] : undefined);
  const items = useMemo(() => sortAnnouncements(originalItems.map((item) => markedIDs.has(item.id)
    ? { ...item, closedAt: item.updatedAt } : item), sort), [markedIDs, originalItems, sort]);
  const hasUnread = items.some((item) => !isAnnouncementRead(item));
  const meta = (item: AnnouncementResponse) => <AnnouncementMeta item={item} labels={t.types} locale={locale} colors={colors} dark={dark} />;

  const markRead = useCallback((targets: AnnouncementResponse[]) => {
    const unread = targets.filter((item) => !isAnnouncementRead(item) && !marked.current.has(item.id));
    if (!unread.length) return;
    for (const item of unread) marked.current.add(item.id);
    setMarkedIDs(new Set(marked.current));
    void onRead(unread).then((saved) => {
      if (saved.length === unread.length) return;
      const savedIDs = new Set(saved.map((item) => item.id));
      for (const item of unread) if (!savedIDs.has(item.id)) marked.current.delete(item.id);
      setMarkedIDs(new Set(marked.current));
    });
  }, [onRead]);

  useEffect(() => { if (active) markRead([active]); }, [active, markRead]);

  const close = () => onClose(originalItems.filter((item) => !isAnnouncementRead(item) && !marked.current.has(item.id)));
  const back = () => { if (selected) setSelected(undefined); else close(); };

  return <>
    <Modal animationType="fade" onRequestClose={back} statusBarTranslucent navigationBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}>
      <SafeAreaView accessibilityViewIsModal style={[styles.screen, { backgroundColor: colors.surface }]}>
        <AndroidSystemBars dark={dark} backgroundColor={colors.surface} />
        <View style={[styles.header, { borderColor: colors.border }]}>
          {selected && <IconButton icon={ArrowLeft} label={t.back} colors={colors} onPress={back} />}
          <Text accessibilityRole="header" style={[styles.headerTitle, { color: colors.foreground }]}>{t.title}</Text>
          <IconButton icon={X} label={t.close} colors={colors} onPress={close} />
        </View>
        {active ? <ScrollView key={active.id} style={styles.scroll} contentContainerStyle={styles.detail}>
          {meta(active)}
          <Text accessibilityRole="header" style={[styles.detailTitle, { color: colors.foreground }]}>{active.title}</Text>
          <MessageMarkdown content={active.contentMarkdown} colors={colors} origin={session.origin} onOpenRich={() => setRich(true)}
            onImage={(uri, name, frame) => setPicture({ uri, name, frame })} />
        </ScrollView> : hasList ? <>
          <View style={[styles.sort, { borderColor: colors.border }]} accessibilityRole="tablist">
            {ANNOUNCEMENT_SORT_MODES.map((key) => <Pressable key={key} accessibilityRole="tab"
              accessibilityState={{ selected: sort === key }} onPress={() => setSort(key)}
              style={({ pressed }) => [styles.sortOption, { backgroundColor: sort === key || pressed ? colors.bubble : 'transparent' }]}>
              <Text style={[styles.sortText, { color: sort === key ? colors.foreground : colors.muted }]}>{t.sort[key]}</Text>
            </Pressable>)}
          </View>
          <ScrollView key="list" style={styles.scroll} contentContainerStyle={styles.list}>
            {items.map((item) => {
              const unread = !isAnnouncementRead(item);
              return <Pressable key={item.id} accessibilityRole="button" accessibilityHint={unread ? t.unread : undefined}
                onPress={() => setSelected(item)} style={({ pressed }) => [styles.row,
                  { borderColor: colors.border, backgroundColor: pressed ? colors.bubble : 'transparent' }]}>
                <View style={[styles.dot, { backgroundColor: unread ? unreadDot[dark ? 1 : 0] : 'transparent' }]} />
                <View style={styles.rowBody}>
                  <Text numberOfLines={2} style={[styles.rowTitle, { color: colors.foreground, fontWeight: unread ? '600' : '500' }]}>{item.title}</Text>
                  {meta(item)}
                </View>
                <ChevronRight size={16} color={colors.muted} accessible={false} />
              </Pressable>;
            })}
          </ScrollView>
          {hasUnread && <View style={[styles.footer, { borderColor: colors.border }]}>
            <TextButton label={t.readAll} colors={colors} onPress={() => markRead(items)} />
          </View>}
        </> : <View style={styles.status}>
          {queue.status === 'loading' ? <ActivityIndicator color={colors.muted} /> : queue.status === 'error' ? <>
            <Text accessibilityRole="alert" style={{ color: colors.danger }}>{t.failed}</Text>
            <TextButton label={t.retry} colors={colors} onPress={onRetry} />
          </> : <Text style={{ color: colors.muted }}>{t.empty}</Text>}
        </View>}
      </SafeAreaView>
    </Modal>
    {rich && active && <RichReader content={active.contentMarkdown} colors={colors} dark={dark} onClose={() => setRich(false)} />}
    {picture && <PictureViewer source={picture} session={session} onClose={() => setPicture(undefined)} />}
  </>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  scroll: { flex: 1 },
  header: { minHeight: 52, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  headerTitle: { flex: 1, marginHorizontal: 8, fontSize: 16, fontWeight: '600' },
  sort: { paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', flexWrap: 'wrap', gap: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  sortOption: { minHeight: 36, paddingHorizontal: 12, borderRadius: 8, justifyContent: 'center' },
  sortText: { fontSize: 13, fontWeight: '500' },
  list: { paddingHorizontal: 16 },
  row: { minHeight: 62, paddingVertical: 10, paddingHorizontal: 3, flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  dot: { alignSelf: 'flex-start', marginTop: 6, width: 7, height: 7, borderRadius: 4 },
  rowBody: { flex: 1, minWidth: 0, gap: 3 },
  rowTitle: { fontSize: 15 },
  meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 2 },
  accent: { width: 2, height: 11, borderRadius: 1, marginEnd: -4 },
  metaText: { fontSize: 12 },
  important: { fontWeight: '600' },
  date: { fontVariant: ['tabular-nums'] },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, alignItems: 'flex-end', paddingHorizontal: 8, paddingVertical: 4 },
  detail: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 18, paddingBottom: 28 },
  detailTitle: { fontSize: 21, fontWeight: '700', marginTop: 7, marginBottom: 15 },
  status: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 8, padding: 16 },
});
