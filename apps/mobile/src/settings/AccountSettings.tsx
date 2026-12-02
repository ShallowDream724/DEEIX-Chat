import type {
  ActiveSessionListResponse, AuthUserResponse, EmailVerificationStartResponse, IdentityProviderResponse,
  LoginOptionsResponse, TwoFactorRecoveryCodesResponse, TwoFactorSetupStartResponse, TwoFactorStatusResponse,
} from '@deeix/api-contract';
import * as Clipboard from 'expo-clipboard';
import { Copy, Ellipsis, Unlink } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Linking, StyleSheet, Text, View, type TextInputProps } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { isPasswordPolicyValid } from '@deeix/core';
import { createQRCodeSVG } from '../../../web/shared/lib/qr-code';
import type { SessionHost } from '../session/host';
import { bindIdentityProvider } from '../session/oauth';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest, useSettingsResource } from './api';
import {
  ActionState, confirmSetting, ResourceState, SettingActions, SettingButton, SettingDialog, SettingNote,
  useSettingAction, useSettingsText, useSettingsToast,
} from './controls';
import { useSettingsMessages } from './messages';
import { SettingsTable } from './SettingsTable';
import { SettingsButton, SettingsDropdown, SettingsField, SettingsSection, SettingsSelect, SettingsSeparator, SettingsTextInput, colorOpacity } from './settings-layout';

type Verification = 'none' | 'email' | 'two_factor';
type SecurityAction = 'password' | 'email' | 'verifyEmail' | 'delete';
type Identity = { id: number; providerSlug: string; providerName: string; providerDisplayName: string; email: string; linkedAt: string };

function SettingInput({ label, ...props }: TextInputProps & { label: string }) {
  return <SettingsField compact label={label}><SettingsTextInput {...props} accessibilityLabel={label} /></SettingsField>;
}

function VerificationCode({ session, path, payload, label, code, setCode, disabled }: {
  session: SessionHost; path?: string; payload?: object; label: string; code: string; setCode: (value: string) => void; disabled?: boolean;
}) {
  const t = useSettingsText();
  const action = useSettingAction();
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [debug, setDebug] = useState('');
  useEffect(() => {
    if (until <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(timer);
  }, [now, until]);
  const remaining = Math.max(0, Math.ceil((until - now) / 1000));
  const send = () => void action.run(async () => {
    const result = await settingRequest<EmailVerificationStartResponse & { debugCode?: string }>(session, path!, 'POST', payload);
    const now = Date.now();
    setNow(now);
    if (result.sent) setUntil(now + 60_000);
    setDebug(result.debugCode ?? '');
  }, t('验证码已发送', 'Verification code sent'));
  return <>
    <SettingInput label={label} value={code} onChangeText={setCode} maxLength={32} autoCapitalize="none" autoCorrect={false} editable={!disabled} />
    {path && <SettingActions>
      <SettingButton label={remaining ? t(`${remaining} 秒后重发`, `Resend in ${remaining}s`) : t('发送验证码', 'Send code')}
        disabled={disabled || action.busy || remaining > 0} onPress={send} />
    </SettingActions>}
    {!!debug && <SettingNote>{t('开发验证码', 'Development code')} {debug}</SettingNote>}
    <ActionState state={action} />
  </>;
}

function SecurityDialog({ session, mode, methods, emailVerification, close }: {
  session: SessionHost; mode: SecurityAction; methods: Verification[]; emailVerification: boolean; close: () => void;
}) {
  const t = useSettingsText();
  const action = useSettingAction();
  const user = session.user;
  const [method, setMethod] = useState<Verification>(mode === 'password' && user.mustResetPassword ? 'none' : methods[0] ?? 'none');
  const [code, setCode] = useState('');
  const [email, setEmail] = useState('');
  const [newCode, setNewCode] = useState('');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const bootstrap = !user.email.trim() || (user.emailSource === 'provider_unverified' && !user.emailVerifiedAt && !user.emailBootstrapUsedAt);
  const requiresCurrentPassword = user.passwordEnabled && !user.mustResetPassword;
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const usesMethod = (mode === 'password' && !user.mustResetPassword) || mode === 'delete' || (mode === 'email' && !bootstrap);
  const titles: Record<SecurityAction, string> = {
    password: requiresCurrentPassword ? t('修改密码', 'Change password') : t('设置密码', 'Set password'),
    email: bootstrap ? t('设置邮箱', 'Set email') : t('更改邮箱', 'Change email'),
    verifyEmail: t('验证当前邮箱', 'Verify current email'),
    delete: t('删除账号', 'Delete account'),
  };
  const methodsOptions = methods.map((value) => ({
    value,
    label: value === 'two_factor' ? t('身份验证器或恢复码', 'Authenticator or recovery code') :
      value === 'email' ? t('邮箱验证码', 'Email code') : t('无需验证', 'No verification required'),
  }));
  const startCurrent = {
    password: '/auth/password/change/start',
    delete: '/me/delete/start',
    email: '/me/email/change/start-current',
    verifyEmail: '/me/email/verify-current/start',
  };
  const submit = () => void action.run(async () => {
    const checked = { verificationMethod: method, code: code.trim() || undefined };
    switch (mode) {
      case 'password':
        await settingRequest(session, '/auth/password/change/complete', 'POST', { ...checked, currentPassword: requiresCurrentPassword ? currentPassword : undefined, newPassword: password });
        await session.clear();
        break;
      case 'delete':
        await settingRequest(session, '/me', 'DELETE', checked);
        await session.clear();
        break;
      case 'verifyEmail':
        await settingRequest(session, '/me/email/verify-current/complete', 'POST', { code: code.trim() });
        await session.reloadUser();
        break;
      case 'email':
        if (bootstrap) {
          await settingRequest(session, '/me/email/bootstrap/complete', 'POST', { email: email.trim(), code: newCode.trim() });
        } else {
          await settingRequest(session, '/me/email/change/complete', 'POST', {
            email: email.trim(), currentVerificationMethod: method, currentCode: code.trim(), newCode: newCode.trim(),
          });
        }
        await session.reloadUser();
        break;
    }
    close();
  });
  const needsCurrent = usesMethod && method !== 'none' || mode === 'verifyEmail';
  const disabled = action.busy || (needsCurrent && code.trim().length < 6) ||
    (mode === 'password' && (!isPasswordPolicyValid(password) || requiresCurrentPassword && !currentPassword)) ||
    (mode === 'email' && (!validEmail || emailVerification && newCode.trim().length !== 6)) ||
    (mode === 'delete' && method === 'none');
  return <SettingDialog workspace title={titles[mode]} maxWidth={480} onClose={() => { if (!action.busy) close(); }}
    description={mode === 'delete' ? t('此操作将永久删除账号。', 'This permanently deletes your account.') : undefined}>
    {mode === 'password' && <>
      {requiresCurrentPassword && <SettingInput label={t('当前密码', 'Current password')} secureTextEntry autoComplete="current-password" value={currentPassword} onChangeText={setCurrentPassword} />}
      <SettingInput label={t('新密码', 'New password')} secureTextEntry autoComplete="new-password" value={password} onChangeText={setPassword} maxLength={128} />
      <SettingNote>{t('至少 8 个字符，不能全为数字。', 'Use at least 8 characters. Include a character other than a digit.')}</SettingNote>
    </>}
    {mode === 'verifyEmail' && <SettingNote>{user.email}</SettingNote>}
    {mode === 'email' && <SettingInput label={t('新邮箱', 'New email')} autoCapitalize="none" keyboardType="email-address" autoComplete="email" value={email} onChangeText={setEmail} />}
    {usesMethod && methodsOptions.length > 1 && <SettingsField compact label={t('验证方式', 'Verification method')}>
      <SettingsSelect label={t('验证方式', 'Verification method')} value={method} options={methodsOptions}
        onChange={(value) => { setMethod(value); setCode(''); }} disabled={action.busy} />
    </SettingsField>}
    {needsCurrent && <VerificationCode key={method + mode} session={session}
      path={method === 'email' || mode === 'verifyEmail' ? startCurrent[mode] : undefined}
      payload={mode === 'verifyEmail' ? undefined : { verificationMethod: method }}
      label={method === 'two_factor' && mode !== 'verifyEmail' ? t('身份验证码或恢复码', 'Authenticator or recovery code') : t('当前邮箱验证码', 'Current email verification code')}
      code={code} setCode={setCode} disabled={action.busy} />}
    {mode === 'email' && emailVerification && <VerificationCode session={session}
      path={bootstrap ? '/me/email/bootstrap/start' : '/me/email/change/start-new'} payload={{ email: email.trim() }}
      label={t('新邮箱验证码', 'New email verification code')} code={newCode} setCode={setNewCode} disabled={action.busy || !validEmail} />}
    <ActionState state={action} />
    <View style={styles.footer}>
      <SettingsButton label={t('取消', 'Cancel')} onPress={close} disabled={action.busy} variant="ghost" />
      <SettingsButton label={mode === 'delete' ? titles[mode] : t('确认', 'Confirm')} variant={mode === 'delete' ? 'danger' : 'primary'}
        disabled={disabled} onPress={submit} />
    </View>
  </SettingDialog>;
}

type FactorMode = 'setup' | 'disable' | 'regenerate';
function TwoFactorDialog({ session, mode, initialSetup, reload, close }: {
  session: SessionHost; mode: FactorMode; initialSetup?: TwoFactorSetupStartResponse; reload: () => void; close: () => void;
}) {
  const t = useSettingsText();
  const action = useSettingAction();
  const [setup, setSetup] = useState(initialSetup);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState<string[]>();
  const [setupIncomplete, setSetupIncomplete] = useState(mode === 'setup');
  const [showQR, setShowQR] = useState(true);
  const [now, setNow] = useState(Date.now);
  const deadline = Date.parse(setup?.expiresAt ?? '');
  const seconds = Number.isFinite(deadline) ? Math.max(0, Math.ceil((deadline - now) / 1000)) : undefined;
  const expired = seconds === 0;
  const qr = useMemo(() => {
    if (!setup?.otpauthURL) return '';
    try { return createQRCodeSVG(setup.otpauthURL); } catch { return ''; }
  }, [setup?.otpauthURL]);
  useEffect(() => {
    if (!setup || expired || recovery) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expired, recovery, setup]);
  const prepare = () => void action.run(async () => {
    setSetup(await settingRequest<TwoFactorSetupStartResponse>(session, '/me/2fa/setup/start', 'POST'));
    setCode('');
    setNow(Date.now());
  });
  const finish = () => void action.run(async () => {
    const suffix = mode === 'setup' ? '/setup/confirm' : mode === 'disable' ? '/disable' : '/recovery/regenerate';
    const response = await settingRequest<TwoFactorRecoveryCodesResponse>(session, '/me/2fa' + suffix, 'POST', { code: code.trim() });
    setSetupIncomplete(false);
    setCode('');
    reload();
    void session.reloadUser().catch(() => {});
    if (mode === 'disable') close();
    else setRecovery(response.recoveryCodes);
  });
  const dismiss = () => {
    if (action.busy) return;
    if (setup && setupIncomplete) void settingRequest(session, '/me/2fa/setup', 'DELETE').catch(() => {});
    close();
  };
  const title = mode === 'setup' ? t('启用两步验证', 'Set up two-factor authentication') :
    mode === 'disable' ? t('停用两步验证', 'Disable two-factor authentication') : t('重新生成恢复码', 'Regenerate recovery codes');
  return <SettingDialog workspace title={recovery ? t('恢复码', 'Recovery codes') : title} onClose={dismiss}>
    {recovery ? <>
      <SettingNote>{t('请妥善保存恢复码。每个恢复码仅可使用一次。', 'Save these recovery codes securely. Each code works once.')}</SettingNote>
      <SettingInput label={t('恢复码', 'Recovery codes')} multiline editable={false} value={recovery.join('\n')} />
      <SettingActions><SettingButton label={t('复制恢复码', 'Copy recovery codes')} onPress={() => void action.run(() => Clipboard.setStringAsync(recovery.join('\n')), t('已复制', 'Copied'))} /></SettingActions>
    </> : <>
      {mode === 'setup' && (!setup || expired) && <SettingActions><SettingButton primary label={expired
        ? t('重新生成设置密钥', 'Generate a new setup key') : t('生成设置密钥', 'Generate setup key')} disabled={action.busy} onPress={prepare} /></SettingActions>}
      {setup && !expired && <>
        <SettingActions>
          {qr && <SettingButton label={t('二维码', 'QR code')} primary={showQR} onPress={() => setShowQR(true)} />}
          <SettingButton label={t('手动设置', 'Manual setup')} primary={!showQR || !qr} onPress={() => setShowQR(false)} />
          {setup.otpauthURL.startsWith('otpauth://totp/') && <SettingButton label={t('打开身份验证器', 'Open authenticator')}
            onPress={() => void action.run(() => Linking.openURL(setup.otpauthURL))} disabled={action.busy} />}
        </SettingActions>
        {showQR && qr ? <>
          <SettingNote>{t('用身份验证器扫描二维码。', 'Scan this code with your authenticator.')}</SettingNote>
          <SvgXml xml={qr} width={188} height={188} accessibilityLabel={t('两步验证设置二维码', 'Two-factor setup QR code')} />
        </> : <>
          <SettingInput label={t('设置密钥', 'Setup key')} value={setup.secret} editable={false} />
          <SettingActions>
            <SettingButton label={t('复制设置密钥', 'Copy setup key')} onPress={() => void action.run(() => Clipboard.setStringAsync(setup.secret), t('已复制', 'Copied'))} disabled={action.busy} />
          </SettingActions>
        </>}
        {seconds !== undefined && <SettingNote>{t(`此密钥将在 ${seconds} 秒后过期。`, `This key expires in ${seconds} seconds.`)}</SettingNote>}
      </>}
      {(mode !== 'setup' || setup && !expired) && <>
        {mode === 'regenerate' && <SettingNote>{t('新恢复码生成后，旧恢复码将失效。', 'Generating new recovery codes invalidates the old codes.')}</SettingNote>}
        <SettingInput label={mode === 'setup' ? t('身份验证码', 'Authenticator code') : t('身份验证码或恢复码', 'Authenticator or recovery code')}
          value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} maxLength={32} />
        <SettingActions><SettingButton label={t('确认', 'Confirm')} danger={mode === 'disable'} primary={mode !== 'disable'}
          disabled={action.busy || code.trim().length < 6} onPress={finish} /></SettingActions>
      </>}
    </>}
    <ActionState state={action} />
    <View style={styles.footer}><SettingsButton label={t('关闭', 'Close')} variant="ghost" disabled={action.busy} onPress={dismiss} /></View>
  </SettingDialog>;
}

function AccountActionRow({ label, value, children }: { label: string; value?: string; children: ReactNode }) {
  const { colors } = useMobileTheme();
  return (
    <View style={styles.accountRow}>
      <View style={styles.accountCopy}>
        <Text numberOfLines={1} style={[styles.accountTitle, { color: colors.foreground }]}>{label}</Text>
        {value && <Text numberOfLines={1} style={[styles.accountValue, { color: colors.muted }]}>{value}</Text>}
      </View>
      <View style={styles.accountActions}>{children}</View>
    </View>
  );
}

export function AccountSettings({ session }: { session: SessionHost }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const t = useSettingsText();
  const text = useSettingsMessages().accountPage;
  const { colors } = useMobileTheme();
  const toast = useSettingsToast();
  const capabilities = useMobileCapabilities(session);
  const action = useSettingAction();
  const [dialog, setDialog] = useState<SecurityAction>();
  const [factorDialog, setFactorDialog] = useState<FactorMode | 'manage'>();
  const [factorSetup, setFactorSetup] = useState<TwoFactorSetupStartResponse>();
  const factorSetupAction = useSettingAction();
  const login = useSettingsResource(useCallback((signal: AbortSignal) => session.publicJSON<LoginOptionsResponse>('/auth/login-options', undefined, signal), [session]));
  const sessions = useSettingsResource(useCallback((signal: AbortSignal) => settingRequest<ActiveSessionListResponse>(session, '/auth/sessions', 'GET', undefined, signal), [session]), capabilities.accountSecurity);
  const status = useSettingsResource(useCallback((signal: AbortSignal) => settingRequest<TwoFactorStatusResponse>(session, '/me/2fa', 'GET', undefined, signal), [session]), capabilities.accountSecurity);
  const identities = useSettingsResource(useCallback((signal: AbortSignal) => settingRequest<{ results: Identity[] }>(session, '/me/identities', 'GET', undefined, signal), [session]), capabilities.identityProviders);
  const user: AuthUserResponse = session.user;
  const totpEnabled = status.value?.totpEnabled ?? user.twoFactorEnabled;
  const totpAvailable = status.value?.available ?? user.twoFactorAvailable;
  const emailVerification = Boolean(login.value?.emailVerificationEnabled);
  const verifiedEmail = emailVerification && Boolean(user.emailVerifiedAt);
  const methods: Verification[] = [];
  if (totpEnabled) methods.push('two_factor');
  if (verifiedEmail) methods.push('email');
  if (methods.length === 0) methods.push('none');
  const bootstrap = !user.email.trim() || (user.emailSource === 'provider_unverified' && !user.emailVerifiedAt && !user.emailBootstrapUsedAt);
  const bound = identities.value?.results ?? [];
  const providers: IdentityProviderResponse[] = login.value?.providerAuthBridge?.enabled
    ? (login.value.providers ?? []).filter((item) => item.loginEnabled && !bound.some((identity) => identity.providerSlug === item.slug)) : [];
  const labels = { cancel: text.actions.cancel, confirm: t('确认', 'Confirm') };
  const dateFormat = new Intl.DateTimeFormat(user.locale || undefined, {
    year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
  const date = (value: string | null | undefined) => {
    const timestamp = Date.parse(value ?? '');
    return Number.isFinite(timestamp) ? dateFormat.format(timestamp) : '-';
  };
  const cell = (value: string, strong = false) => <Text numberOfLines={1}
    style={{ fontSize: 12, lineHeight: 18, fontWeight: strong ? '500' : '400', color: strong ? colors.foreground : colors.muted }}>{value || '-'}</Text>;
  const bind = (provider: IdentityProviderResponse) => void action.run(async () => {
    if (await bindIdentityProvider(session, provider.slug, colors)) {
      identities.retry();
      await session.reloadUser();
    }
  });
  return <>
    <SettingsSection title={text.title}>
      {capabilities.accountSecurity && <>
        <AccountActionRow label={user.email ? text.email.withAddress.replace('{email}', user.email) : text.email.label}
          value={user.email && emailVerification ? user.emailVerifiedAt ? text.email.verified : text.email.unverified : undefined}>
          {emailVerification && !!user.email && !user.emailVerifiedAt && (
            <SettingsButton label={text.actions.verify} onPress={() => setDialog('verifyEmail')} disabled={action.busy} />
          )}
          <SettingsButton label={bootstrap ? text.actions.set : text.actions.update} disabled={!login.value || action.busy} onPress={() => setDialog('email')} />
        </AccountActionRow>
        <AccountActionRow label={text.password}>
          <SettingsButton label={user.passwordEnabled ? text.actions.update : text.actions.set} disabled={!login.value || action.busy} onPress={() => setDialog('password')} />
        </AccountActionRow>
        {!login.value && <ResourceState error={login.error} retry={login.retry} />}
        {totpAvailable && <AccountActionRow label={text.twoFactor}>
          <SettingsButton label={factorSetupAction.busy ? text.actions.generating : totpEnabled ? text.actions.manage : text.actions.set}
            disabled={action.busy || factorSetupAction.busy} onPress={() => {
              if (totpEnabled) { setFactorDialog('manage'); return; }
              void factorSetupAction.run(async () => {
                setFactorSetup(await settingRequest<TwoFactorSetupStartResponse>(session, '/me/2fa/setup/start', 'POST'));
                setFactorDialog('setup');
              });
            }} />
        </AccountActionRow>}
        {factorSetupAction.error && <SettingNote error>{factorSetupAction.error}</SettingNote>}
        {status.error && <ResourceState error={status.error} retry={status.retry} />}
        <AccountActionRow label={text.logoutAllDevices}>
          <SettingsButton label={text.actions.logOut} disabled={action.busy} onPress={() => confirmSetting(
            text.logoutAllDevices, t('当前设备也会退出登录。', 'This device will also be signed out.'), labels,
            () => void action.run(async () => { await settingRequest(session, '/auth/logout-all', 'POST'); await session.clear(); }),
          )} />
        </AccountActionRow>
        <AccountActionRow label={text.deleteAccount}>
          <SettingsButton label={text.actions.deleteAccount} variant="danger" disabled={action.busy || methods[0] === 'none'}
            onPress={() => confirmSetting(text.deleteDialog.title, text.deleteDialog.description, labels, () => setDialog('delete'))} />
        </AccountActionRow>
        {methods[0] === 'none' && <SettingNote>{t('删除账号前，请启用两步验证或验证邮箱。', 'Enable two-factor authentication or verify your email before deleting the account.')}</SettingNote>}
      </>}
      <AccountActionRow label={text.publicID}>
        <View style={[styles.valuePill, { backgroundColor: colorOpacity(colors.bubble, .35) }]}>
          <Text numberOfLines={1} selectable style={[styles.accountValue, { color: colors.muted }]}>{user.publicID || '-'}</Text>
          <SettingsButton label={text.copyPublicID} small iconOnly icon={Copy} variant="ghost" disabled={!user.publicID || action.busy}
            onPress={() => void action.run(async () => { await Clipboard.setStringAsync(user.publicID); toast.show(text.toasts.publicIDCopied); })} />
        </View>
      </AccountActionRow>
      <AccountActionRow label={t('注册时间', 'Joined')}>
        <View style={[styles.valuePill, { backgroundColor: colorOpacity(colors.bubble, .35) }]}>
          <Text style={[styles.accountValue, { color: colors.muted }]}>{date(user.createdAt)}</Text>
        </View>
      </AccountActionRow>
      {action.error && <SettingNote error>{action.error}</SettingNote>}
    </SettingsSection>
    {capabilities.identityProviders && (!!bound.length || !!providers.length || identities.error) && <>
      <SettingsSeparator />
      <SettingsSection title={text.identity.title} actions={providers.length > 0 ? (
        <SettingsDropdown label={text.actions.bind} disabled={action.busy || !identities.value}
          options={providers.map((provider) => ({ label: provider.name, action: () => bind(provider) }))} />
      ) : undefined}>
        {identities.error && <ResourceState error={identities.error} retry={identities.retry} />}
        <SettingsTable empty={text.identity.empty} loading={!identities.value && !identities.error}
          columns={[
            { title: text.identity.provider, width: 180 }, { title: text.identity.username, width: 160 },
            { title: text.identity.email, width: 240 }, { title: text.identity.linkedAt, width: 164 },
          ]}
          rows={bound.map((identity) => ({
            id: identity.id,
            cells: [cell(identity.providerName || identity.providerSlug, true), cell(identity.providerDisplayName), cell(identity.email), cell(date(identity.linkedAt))],
            action: <SettingsButton label={text.identity.unlink} icon={Unlink} iconOnly variant="ghost"
              disabled={action.busy || !user.passwordEnabled && bound.length <= 1}
              onPress={() => confirmSetting(text.identity.unlink, identity.providerDisplayName || identity.providerName, labels, () => void action.run(async () => {
                await settingRequest(session, '/me/identities/' + identity.id, 'DELETE');
                identities.retry();
                await session.reloadUser();
                toast.show(t('已解除关联', 'Account unlinked'));
              }))} />,
          }))} />
      </SettingsSection>
    </>}
    {capabilities.accountSecurity && <>
      <SettingsSeparator />
      <SettingsSection title={text.session.title}>
        {sessions.error && <ResourceState error={sessions.error} retry={sessions.retry} />}
        <SettingsTable empty={text.session.empty} loading={!sessions.value && !sessions.error} rowHeight={54}
          columns={[
            { title: text.session.device, width: 260 }, { title: text.session.location, width: 220 },
            { title: text.session.createdAt, width: 152 }, { title: text.session.updatedAt, width: 152 },
          ]}
          rows={(sessions.value?.results ?? []).map((item) => {
            const current = item.current || item.sessionID === session.sessionID;
            const title = item.browserName && item.osName ? `${item.browserName} (${item.osName})` : item.deviceLabel || item.deviceName || text.session.unknownDevice;
            const location = [item.cityName, item.regionName, item.countryCode].filter(Boolean).join(', ') || text.session.unknownLocation;
            const logout = () => confirmSetting(
              t('退出设备', 'Sign out device'), title, labels, () => void action.run(async () => {
                await settingRequest(session, '/auth/sessions/' + encodeURIComponent(item.sessionID) + '/logout', 'POST');
                if (current) await session.clear();
                else sessions.retry();
                toast.show(t('设备已退出', 'Device signed out'));
              }),
            );
            return {
              id: item.sessionID,
              cells: [
                <View style={styles.device}>
                  <Text style={[styles.deviceName, { color: colors.foreground }]} numberOfLines={1}>{title}</Text>
                  {current && <Text style={[styles.current, { backgroundColor: colors.bubble, color: colors.foreground }]}>{text.session.current}</Text>}
                </View>,
                <View>{cell(location)}{cell(item.clientIP || text.session.unknownIP)}</View>,
                cell(date(item.createdAt)), cell(date(item.updatedAt || item.lastSeenAt)),
              ],
              action: <SettingsDropdown label={text.session.actions} icon={Ellipsis} iconOnly disabled={action.busy}
                options={[{ label: text.session.logoutThisSession, action: logout }]} />,
            };
          })} />
      </SettingsSection>
    </>}
    {dialog && <SecurityDialog session={session} mode={dialog} emailVerification={emailVerification} methods={methods} close={() => setDialog(undefined)} />}
    {factorDialog === 'manage' ? <SettingDialog workspace title={text.twoFactor} onClose={() => setFactorDialog(undefined)}>
      <SettingNote>{t(`剩余恢复码 ${status.value?.recoveryCount ?? user.twoFactorRecoveryCount}`,
        `${status.value?.recoveryCount ?? user.twoFactorRecoveryCount} recovery codes left`)}</SettingNote>
      <SettingActions>
        <SettingsButton label={t('生成新恢复码', 'New recovery codes')} onPress={() => setFactorDialog('regenerate')} />
        <SettingsButton label={t('停用两步验证', 'Disable 2FA')} variant="danger" onPress={() => setFactorDialog('disable')}
          disabled={status.value?.required || user.twoFactorRequired} />
      </SettingActions>
      <View style={styles.footer}><SettingsButton label={t('关闭', 'Close')} variant="ghost" onPress={() => setFactorDialog(undefined)} /></View>
    </SettingDialog> : factorDialog && <TwoFactorDialog session={session} mode={factorDialog} initialSetup={factorDialog === 'setup' ? factorSetup : undefined}
      close={() => { setFactorDialog(undefined); setFactorSetup(undefined); }} reload={status.retry} />}
  </>;
}

const styles = StyleSheet.create({
  accountRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16 },
  accountCopy: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: 8 },
  accountTitle: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  accountValue: { fontSize: 12, flexShrink: 1 },
  accountActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8, maxWidth: '66%' },
  valuePill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, minHeight: 24, borderRadius: 8 },
  device: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  deviceName: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  current: { fontSize: 11, fontWeight: '500', paddingVertical: 2, paddingHorizontal: 6, borderRadius: 6, overflow: 'hidden' },
  footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
});
