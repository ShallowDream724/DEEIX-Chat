import type { CapabilityFlags } from '@deeix/core';
import { ArrowLeft, Check, ChevronRight } from 'lucide-react-native';
import { useCallback, useRef, useState, type RefObject } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useOpenAnnouncements } from '../../announcements/announcement-host';
import type { MobileLocale, MobileSession } from '../../session/types';
import { useSessionAnnouncements } from '../../session/session-data';
import { AnchoredMenu } from './anchored-menu';
import { MenuRow } from './controls';
import type { ChatTheme } from './theme';

const languages: { value: MobileLocale; label: string }[] = [
  { value: 'en-US', label: 'English' },
  { value: 'zh-CN', label: '简体中文' },
];
const copy = {
  'en-US': {
    settings: 'Settings', announcements: 'Announcements', language: 'Language', upgrade: 'Upgrade plan', admin: 'Admin', logout: 'Sign out',
    localeFailed: 'Unable to save the language. Try again.', unread: 'Unread announcements',
  },
  'zh-CN': {
    settings: '设置', announcements: '公告', language: '语言', upgrade: '升级计划', admin: '管理后台', logout: '登出',
    localeFailed: '语言保存失败，请重试。', unread: '有未读公告',
  },
};

export function AccountMenu({ session, capabilities, anchor, colors, dark, onClose, onWorkspace, onLogout }: {
  session: MobileSession; capabilities: CapabilityFlags; anchor: RefObject<View | null>; colors: ChatTheme; dark: boolean;
  onClose: () => void; onWorkspace: (path: string) => void; onLogout: () => void;
}) {
  const [stage, setStage] = useState<'menu' | 'language'>('menu');
  const [locale, setLocale] = useState<MobileLocale>(() => /^zh(?:[-_]|$)/i.test(session.user.locale ?? '') ? 'zh-CN' : 'en-US');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const openAnnouncements = useOpenAnnouncements();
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
      {capabilities.announcements && <MenuRow label={t.announcements} colors={colors} onPress={() => { onClose(); openAnnouncements(); }}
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

const styles = StyleSheet.create({
  email: { paddingHorizontal: 10, paddingVertical: 8, fontSize: 13 },
  status: { padding: 9, fontSize: 14 },
  separator: { height: 1, marginHorizontal: 7, marginVertical: 4 },
  unread: { width: 7, height: 7, borderRadius: 4, marginRight: 5 },
});
