import type { SettingsSection } from '@deeix/core';
import { useCallback, useSyncExternalStore } from 'react';
import { Image, Linking, ScrollView, StyleSheet } from 'react-native';
import packageInfo from '../../package.json';
import { serviceFetch, type SessionHost } from '../session/host';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { useMobileTheme } from '../theme/mobile-theme';
import { AccountSettings } from './AccountSettings';
import { ChatSettings } from './ChatSettings';
import { GeneralSettings } from './GeneralSettings';
import { ModelSettings } from './ModelSettings';
import { SubscriptionSettings } from './SubscriptionSettings';
import { useSettingsResource } from './api';
import { ActionState, ResourceState, SettingButton, SettingGroup, SettingItem, SettingNote, SettingsLocale, SettingsToastProvider, useSettingAction, useSettingsText } from './controls';

type ServerVersion = { product?: string; version?: string; buildID?: string; commit?: string };

function AboutSettings({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const action = useSettingAction();
  const version = useSettingsResource(useCallback(async (signal: AbortSignal) => {
    const response = await serviceFetch(session.origin, '/api/v1/version', { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result: ServerVersion & { data?: ServerVersion } = await response.json();
    return result.data ?? result;
  }, [session]));
  const links: [string, string, string][] = [
    [t('官网', 'Website'), 'deeix.com', 'https://deeix.com'],
    [t('官方组织', 'GitHub organization'), 'DEEIX', 'https://github.com/DEEIX-AI'],
    [t('项目仓库', 'Repository'), 'DEEIX-Chat', 'https://github.com/DEEIX-AI/DEEIX-Chat'],
    [t('社交媒体', 'Social'), '@DEEIX_AI', 'https://x.com/DEEIX_AI'],
    [t('博客', 'Blog'), 'blog.cheny.me', 'https://blog.cheny.me/'],
    [t('联系', 'Contact'), 'support@deeix.com', 'mailto:support@deeix.com'],
    [t('许可证', 'License'), 'Apache 2.0', 'https://www.apache.org/licenses/LICENSE-2.0'],
  ];
  return <>
    <SettingGroup title="DEEIX Chat">
      <Image source={require('../../assets/login-logo.png')} resizeMode="contain" style={{ width: 180, height: 46, alignSelf: 'flex-start' }} />
      <SettingItem title={t('客户端版本', 'App version')} detail={`v${packageInfo.version} · ${packageInfo.version.includes('-') ? t('预览版', 'Prerelease') : t('稳定版', 'Stable')}`} />
      {version.value ? <SettingItem title={t('服务版本', 'Server version')} detail={[version.value.product, version.value.version, version.value.buildID || version.value.commit].filter(Boolean).join(' · ')} />
        : <ResourceState error={version.error} retry={version.retry} />}
      <SettingNote>{session.origin}</SettingNote>
      <SettingNote>{t(
        'DEEIX Chat 是面向多用户 AI 应用的模型接入与对话运营平台，统一管理模型、上游路由、文件、工具、计费与账号安全。',
        'DEEIX Chat is a multi-user AI platform for model access and conversations, with unified controls for routing, files, tools, billing, and account security.',
      )}</SettingNote>
    </SettingGroup>
    <SettingGroup title={t('详细信息', 'Details')}>
      {links.map(([label, display, url]) => <SettingItem key={label} title={label} detail={display}>
        <SettingButton label={t('打开', 'Open')} disabled={action.busy} onPress={() => void action.run(() => Linking.openURL(url))} />
      </SettingItem>)}
      <SettingNote>© DEEIX</SettingNote>
      <ActionState state={action} />
    </SettingGroup>
  </>;
}

function SettingsContent({ section, session }: { section: SettingsSection; session: SessionHost }) {
  const flags = useMobileCapabilities(session);
  const t = useSettingsText();
  const unavailable = <SettingNote>{t('当前服务未启用此功能。', 'This feature is unavailable on this server.')}</SettingNote>;
  switch (section) {
    case 'general': return <GeneralSettings session={session} />;
    case 'chat': return <ChatSettings session={session} />;
    case 'account': return <AccountSettings session={session} />;
    case 'models': return flags.multiUser ? <ModelSettings session={session} /> : unavailable;
    case 'subscription': return flags.billingGating ? <SubscriptionSettings session={session} /> : unavailable;
    case 'about': return <AboutSettings session={session} />;
    case 'network': return unavailable;
  }
}

export function NativeUserSettingsSection({ section, session }: { section: SettingsSection; session: SessionHost }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const { colors } = useMobileTheme();
  return <SettingsLocale.Provider value={session.user.locale === 'en-US'}>
    <SettingsToastProvider>
      <ScrollView key={section} style={{ flex: 1, backgroundColor: colors.background }} keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}>
        <SettingsContent section={section} session={session} />
      </ScrollView>
    </SettingsToastProvider>
  </SettingsLocale.Provider>;
}

const styles = StyleSheet.create({
  content: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 4, paddingBottom: 30 },
});
