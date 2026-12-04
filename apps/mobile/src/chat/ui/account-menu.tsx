import type { CapabilityFlags } from '@deeix/core';
import { ArrowLeft, Check, ChevronRight } from 'lucide-react-native';
import { useCallback, useRef, useState, type RefObject } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import type { MobileLocale, MobileSession } from '../../session/types';
import { recordClosedAnnouncements, useSessionAnnouncements } from '../../session/session-data';
import { PictureViewer, type PictureSource } from '../../pictures/PictureViewer';
import { requestData } from './chat-web-api';
import { AnchoredMenu } from './anchored-menu';
import { MenuRow, Panel, TextButton } from './controls';
import { MessageMarkdown } from './message-markdown';
import { RichReader } from './rich-reader';
import type { ChatTheme } from './theme';

const languages: { value: MobileLocale; label: string }[] = [
  { value: 'en-US', label: 'English' },
  { value: 'zh-CN', label: '简体中文' },
];
const copy = {
  'en-US': {
    settings: 'Settings', announcements: 'Announcements', language: 'Language', upgrade: 'Upgrade plan', admin: 'Admin', logout: 'Sign out',
    localeFailed: 'Unable to save the language. Try again.', unread: 'Unread announcements', announcementFailed: 'Unable to load announcements',
    empty: 'No current announcements', closeFailed: 'Unable to save announcement status', retry: 'Retry', refresh: 'Refresh', close: 'Close',
    order: ['Default', 'Type', 'Time'],
  },
  'zh-CN': {
    settings: '设置', announcements: '公告', language: '语言', upgrade: '升级计划', admin: '管理后台', logout: '登出',
    localeFailed: '语言保存失败，请重试。', unread: '有未读公告', announcementFailed: '公告加载失败',
    empty: '暂无当前公告', closeFailed: '公告关闭状态保存失败', retry: '重试', refresh: '刷新', close: '关闭',
    order: ['默认', '类型', '时间'],
  },
};

export function AccountMenu({ session, capabilities, anchor, colors, dark, onClose, onWorkspace, onLogout }: {
  session: MobileSession; capabilities: CapabilityFlags; anchor: RefObject<View | null>; colors: ChatTheme; dark: boolean;
  onClose: () => void; onWorkspace: (path: string) => void; onLogout: () => void;
}) {
  const [stage, setStage] = useState<'menu' | 'language' | 'announcements'>('menu');
  const [locale, setLocale] = useState<MobileLocale>(() => /^zh(?:[-_]|$)/i.test(session.user.locale ?? '') ? 'zh-CN' : 'en-US');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const getAnchor = useCallback(() => anchor.current, [anchor]);
  const t = copy[locale];
  const role = session.user.role;
  const isAdmin = role === 'admin' || role === 'superadmin';
  const badge = useSessionAnnouncements(session, false, capabilities.announcements && stage === 'menu');
  const unread = badge.rows.some((item) => !item.closedAt && (!item.expiresAt || Date.parse(item.expiresAt) > Date.now()));

  const navigate = (path: string) => { onClose(); onWorkspace(path); };
  const selectLocale = async (next: MobileLocale) => {
    if (next === locale || pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      await session.setLocale(next);
      setLocale(next);
    } catch {
      setError(t.localeFailed);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const dismiss = () => { if (!pending.current) onClose(); };
  const back = () => {
    if (pending.current) return;
    if (stage === 'language') setStage('menu');
    else onClose();
  };
  if (stage === 'announcements' && capabilities.announcements) return <AccountAnnouncements session={session} locale={locale} colors={colors} dark={dark} onClose={onClose} />;

  return <AnchoredMenu stage={stage} getAnchor={getAnchor} colors={colors} dark={dark} onClose={dismiss} onBack={back}
    minTriggerWidth={224} preferredSide="above">
    {stage === 'language' ? <>
      <MenuRow icon={ArrowLeft} label={t.language} colors={colors} disabled={saving} onPress={back} />
      {languages.map(({ value, label }) => <MenuRow label={label} key={value} colors={colors} disabled={saving}
        accessibilityState={{ selected: value === locale }} tail={value === locale ? <Check size={16} color={colors.accent} /> : undefined}
        onPress={() => void selectLocale(value)} />)}
      {saving && <ActivityIndicator style={styles.status} color={colors.muted} />}
      {error && <Text accessibilityRole="alert" style={[styles.status, { color: colors.danger }]}>{error}</Text>}
    </> : <>
      {session.user.email ? <Text numberOfLines={1} style={[styles.email, { color: colors.muted }]}>{session.user.email}</Text> : null}
      <MenuRow label={t.settings} colors={colors} onPress={() => navigate('/settings')} />
      {capabilities.announcements && <MenuRow label={t.announcements} colors={colors} onPress={() => setStage('announcements')}
        tail={unread ? <View accessible accessibilityLabel={t.unread} style={[styles.unread, { backgroundColor: colors.danger }]} /> : undefined} />}
      <MenuRow label={t.language} colors={colors} tail={<ChevronRight size={15} color={colors.muted} />} onPress={() => setStage('language')} />
      {capabilities.billingGating && <>
        <View style={[styles.separator, { backgroundColor: colors.border }]} />
        <MenuRow label={t.upgrade} colors={colors} onPress={() => navigate('/settings/subscription')} />
      </>}
      <View style={[styles.separator, { backgroundColor: colors.border }]} />
      {isAdmin && <MenuRow label={t.admin} colors={colors} onPress={() => navigate('/admin')} />}
      <MenuRow label={t.logout} colors={colors} onPress={() => { onClose(); onLogout(); }} />
    </>}
  </AnchoredMenu>;
}

const typeOrder = ['critical', 'warning', 'info', 'normal', 'general'];

function AccountAnnouncements({ session, locale, colors, dark, onClose }: {
  session: MobileSession; locale: MobileLocale; colors: ChatTheme; dark: boolean; onClose: () => void;
}) {
  const announcements = useSessionAnnouncements(session, true);
  const items = announcements.rows.filter((item) => !item.expiresAt || Date.parse(item.expiresAt) > Date.now());
  const [selected, setSelected] = useState<number>();
  const [order, setOrder] = useState(0);
  const [saving, setSaving] = useState(false);
  const [closeFailed, setCloseFailed] = useState(false);
  const [rich, setRich] = useState(false);
  const [picture, setPicture] = useState<PictureSource>();
  const pending = useRef(false);
  const t = copy[locale];
  const sorted = order === 0 ? items : [...items].sort((a, b) => Number(Boolean(a.closedAt)) - Number(Boolean(b.closedAt))
    || (order === 1 ? announcementRank(a.type) - announcementRank(b.type) : 0) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.id - a.id);
  const active = sorted.find((item) => item.id === selected) ?? sorted[0];

  const closeAnnouncements = async () => {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setCloseFailed(false);
    const sessionID = session.sessionID;
    try {
      const unreadItems = items.filter((item) => !item.closedAt);
      const results = await Promise.allSettled(unreadItems.map((item) => requestData(
        session.request, `/api/v1/announcements/${encodeURIComponent(String(item.id))}/close`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ updatedAt: item.updatedAt }) },
      )));
      if (sessionID !== session.sessionID) return;
      const closed = unreadItems.filter((_, index) => results[index].status === 'fulfilled');
      recordClosedAnnouncements(session, closed);
      if (results.every((result) => result.status === 'fulfilled')) onClose();
      else setCloseFailed(true);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const loading = announcements.value === undefined && announcements.error === undefined;

  return <>
    <Panel title={t.announcements} colors={colors} onClose={() => { if (!pending.current) onClose(); }}>
      {announcements.error !== undefined && <>
        <Text accessibilityRole="alert" style={[styles.status, { color: colors.danger }]}>{t.announcementFailed}</Text>
        <TextButton label={t.retry} colors={colors} onPress={() => void announcements.refresh()} />
      </>}
      {loading ? <ActivityIndicator color={colors.muted} style={styles.status} /> : !active ? (
        announcements.error === undefined && <Text style={[styles.status, { color: colors.muted }]}>{t.empty}</Text>
      ) : <>
        {items.length > 1 && <>
          <View style={styles.sort}>{t.order.map((label, index) => <TextButton key={label} label={label} colors={colors} primary={index === order}
            onPress={() => { setOrder(index); setSelected(undefined); }} />)}</View>
          {sorted.map((item) => <MenuRow key={item.id} label={item.title} colors={colors} onPress={() => setSelected(item.id)}
            accessibilityState={{ selected: active.id === item.id }} tail={active.id === item.id ? <Check size={16} color={colors.accent} /> : undefined} />)}
        </>}
        <View style={[styles.announcement, { borderTopColor: colors.border }]}>
          <Text accessibilityRole="header" style={[styles.announcementTitle, { color: colors.foreground }]}>{active.title}</Text>
          <MessageMarkdown content={active.contentMarkdown} colors={colors} origin={session.origin} onOpenRich={() => setRich(true)}
            onImage={(uri, name, frame) => setPicture({ uri, name, frame })} />
        </View>
      </>}
      {closeFailed && <Text accessibilityRole="alert" style={[styles.status, { color: colors.danger }]}>{t.closeFailed}</Text>}
      <View style={styles.sort}>
        {announcements.value !== undefined && announcements.error === undefined && <TextButton label={t.refresh} colors={colors}
          disabled={saving || announcements.loading} onPress={() => void announcements.refresh()} />}
        <TextButton label={t.close} colors={colors} primary disabled={saving} onPress={() => void closeAnnouncements()} />
      </View>
    </Panel>
    {rich && active && <RichReader content={active.contentMarkdown} colors={colors} dark={dark} onClose={() => setRich(false)} />}
    {picture && <PictureViewer source={picture} session={session} onClose={() => setPicture(undefined)} />}
  </>;
}

function announcementRank(type: string) {
  const index = typeOrder.indexOf(type);
  return index < 0 ? typeOrder.length : index;
}

const styles = StyleSheet.create({
  email: { paddingHorizontal: 10, paddingVertical: 8, fontSize: 13 },
  status: { padding: 9, fontSize: 14 },
  separator: { height: 1, marginHorizontal: 7, marginVertical: 4 },
  unread: { width: 7, height: 7, borderRadius: 4, marginRight: 5 },
  sort: { flexDirection: 'row', gap: 4, padding: 4 },
  announcement: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 9, paddingTop: 10 },
  announcementTitle: { fontSize: 16, fontWeight: '600', marginBottom: 9 },
});
