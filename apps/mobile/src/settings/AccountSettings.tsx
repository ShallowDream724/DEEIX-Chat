import type {
  ActiveSessionListResponse, AuthUserResponse, EmailVerificationStartResponse, IdentityProviderResponse,
  LoginOptionsResponse, TwoFactorRecoveryCodesResponse, TwoFactorSetupStartResponse, TwoFactorStatusResponse,
} from '@deeix/api-contract';
import * as Clipboard from 'expo-clipboard';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Linking } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { isPasswordPolicyValid } from '@deeix/core';
import { createQRCodeSVG } from '../../../web/shared/lib/qr-code';
import type { SessionHost } from '../session/host';
import { bindIdentityProvider } from '../session/oauth';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest, useSettingsResource } from './api';
import {
  ActionState, confirmSetting, ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingInput, SettingItem, SettingNote,
  SettingPicker, useSettingAction, useSettingsText,
} from './controls';

type Verification = 'none' | 'email' | 'two_factor';
type SecurityAction = 'password' | 'email' | 'verifyEmail' | 'delete';
type Identity = { id: number; providerSlug: string; providerName: string; providerDisplayName: string; email: string; linkedAt: string };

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
  return <SettingDialog title={titles[mode]} onClose={() => { if (!action.busy) close(); }}>
    {mode === 'delete' && <SettingNote error>{t('此操作将永久删除账号。', 'This permanently deletes your account.')}</SettingNote>}
    {mode === 'password' && <>
      {requiresCurrentPassword && <SettingInput label={t('当前密码', 'Current password')} secureTextEntry autoComplete="current-password" value={currentPassword} onChangeText={setCurrentPassword} />}
      <SettingInput label={t('新密码', 'New password')} secureTextEntry autoComplete="new-password" value={password} onChangeText={setPassword} maxLength={128} />
      <SettingNote>{t('至少 8 个字符，不能全为数字。', 'Use at least 8 characters. Include a character other than a digit.')}</SettingNote>
    </>}
    {mode === 'verifyEmail' && <SettingNote>{user.email}</SettingNote>}
    {mode === 'email' && <SettingInput label={t('新邮箱', 'New email')} autoCapitalize="none" keyboardType="email-address" autoComplete="email" value={email} onChangeText={setEmail} />}
    {usesMethod && methodsOptions.length > 1 && <SettingPicker label={t('验证方式', 'Verification method')} value={method} options={methodsOptions}
      onChange={(value) => { setMethod(value); setCode(''); }} disabled={action.busy} />}
    {needsCurrent && <VerificationCode key={method + mode} session={session}
      path={method === 'email' || mode === 'verifyEmail' ? startCurrent[mode] : undefined}
      payload={mode === 'verifyEmail' ? undefined : { verificationMethod: method }}
      label={method === 'two_factor' && mode !== 'verifyEmail' ? t('身份验证码或恢复码', 'Authenticator or recovery code') : t('当前邮箱验证码', 'Current email verification code')}
      code={code} setCode={setCode} disabled={action.busy} />}
    {mode === 'email' && emailVerification && <VerificationCode session={session}
      path={bootstrap ? '/me/email/bootstrap/start' : '/me/email/change/start-new'} payload={{ email: email.trim() }}
      label={t('新邮箱验证码', 'New email verification code')} code={newCode} setCode={setNewCode} disabled={action.busy || !validEmail} />}
    <ActionState state={action} />
    <SettingActions><SettingButton label={mode === 'delete' ? titles[mode] : t('确认', 'Confirm')} danger={mode === 'delete'} primary={mode !== 'delete'}
      disabled={disabled} onPress={submit} /></SettingActions>
  </SettingDialog>;
}

type FactorMode = 'setup' | 'disable' | 'regenerate';
function TwoFactorDialog({ session, mode, reload, close }: { session: SessionHost; mode: FactorMode; reload: () => void; close: () => void }) {
  const t = useSettingsText();
  const action = useSettingAction();
  const [setup, setSetup] = useState<TwoFactorSetupStartResponse>();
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
  return <SettingDialog title={recovery ? t('恢复码', 'Recovery codes') : title} onClose={dismiss}>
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
  </SettingDialog>;
}

export function AccountSettings({ session }: { session: SessionHost }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const capabilities = useMobileCapabilities(session);
  const action = useSettingAction();
  const [dialog, setDialog] = useState<SecurityAction>();
  const [factorDialog, setFactorDialog] = useState<FactorMode>();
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
  const labels = { cancel: t('取消', 'Cancel'), confirm: t('确认', 'Confirm') };
  const date = (value: string | null | undefined) => value ? new Date(value).toLocaleString(user.locale || undefined) : '—';
  return <>
    <SettingGroup title={t('账号', 'Account')}>
      <SettingItem title={t('用户名', 'Username')} detail={user.username} />
      <SettingItem title={t('注册时间', 'Joined')} detail={date(user.createdAt)} />
      {capabilities.accountSecurity && <>
        <SettingItem title={t('邮箱', 'Email')} detail={user.email ?
          [user.email, emailVerification ? user.emailVerifiedAt ? t('已验证', 'Verified') : t('未验证', 'Unverified') : ''].filter(Boolean).join(' · ') : t('未设置', 'Unset')}>
          <SettingButton label={bootstrap ? t('设置', 'Set') : t('更改', 'Change')} disabled={!login.value || action.busy} onPress={() => setDialog('email')} />
        </SettingItem>
        {emailVerification && !!user.email && !user.emailVerifiedAt && <SettingActions><SettingButton label={t('验证当前邮箱', 'Verify current email')} onPress={() => setDialog('verifyEmail')} disabled={action.busy} /></SettingActions>}
        <SettingItem title={t('密码', 'Password')} detail={user.passwordEnabled ? t('已设置', 'Set') : t('未设置', 'Unset')}>
          <SettingButton label={user.passwordEnabled ? t('更改', 'Change') : t('设置', 'Set')} disabled={!login.value || action.busy} onPress={() => setDialog('password')} />
        </SettingItem>
        {!login.value && <ResourceState error={login.error} retry={login.retry} />}
        {totpAvailable && <>
          <SettingItem title={t('两步验证', 'Two-factor authentication')} detail={totpEnabled
            ? t(`已启用 · 剩余恢复码 ${status.value?.recoveryCount ?? user.twoFactorRecoveryCount}`, `Enabled · ${status.value?.recoveryCount ?? user.twoFactorRecoveryCount} recovery codes left`)
            : t('未启用', 'Disabled')}>
            {!totpEnabled && <SettingButton label={t('启用', 'Enable')} onPress={() => setFactorDialog('setup')} disabled={action.busy} />}
          </SettingItem>
          {totpEnabled && <SettingActions>
            <SettingButton label={t('生成新恢复码', 'New recovery codes')} onPress={() => setFactorDialog('regenerate')} disabled={action.busy} />
            <SettingButton label={t('停用两步验证', 'Disable 2FA')} danger onPress={() => setFactorDialog('disable')} disabled={action.busy || status.value?.required || user.twoFactorRequired} />
          </SettingActions>}
        </>}
        {status.error && <ResourceState error={status.error} retry={status.retry} />}
        <SettingActions>
          <SettingButton label={t('退出所有设备', 'Sign out all devices')} disabled={action.busy} onPress={() => confirmSetting(
            t('退出所有设备', 'Sign out all devices'), t('当前设备也会退出登录。', 'This device will also be signed out.'), labels,
            () => void action.run(async () => { await settingRequest(session, '/auth/logout-all', 'POST'); await session.clear(); }),
          )} />
          <SettingButton label={t('删除账号', 'Delete account')} danger disabled={action.busy || methods[0] === 'none'}
            onPress={() => confirmSetting(t('删除账号', 'Delete account'), t('确认后需要验证身份。', 'You will need to verify your identity.'), labels, () => setDialog('delete'))} />
        </SettingActions>
        {methods[0] === 'none' && <SettingNote>{t('删除账号前，请启用两步验证或验证邮箱。', 'Enable two-factor authentication or verify your email before deleting the account.')}</SettingNote>}
      </>}
      <ActionState state={action} />
    </SettingGroup>
    {capabilities.identityProviders && (!!bound.length || !!providers.length || identities.error) && <SettingGroup title={t('关联账号', 'Linked accounts')}>
      {identities.error && <ResourceState error={identities.error} retry={identities.retry} />}
      {bound.map((identity) => <SettingItem key={identity.id} title={identity.providerDisplayName || identity.providerName} detail={[identity.email, date(identity.linkedAt)].filter(Boolean).join(' · ')}>
        <SettingButton label={t('解除关联', 'Unlink')} danger disabled={action.busy || !user.passwordEnabled && bound.length <= 1}
          onPress={() => confirmSetting(t('解除关联', 'Unlink account'), identity.providerDisplayName || identity.providerName, labels, () => void action.run(async () => {
            await settingRequest(session, '/me/identities/' + identity.id, 'DELETE');
            identities.retry();
            await session.reloadUser();
          }, t('已解除关联', 'Account unlinked')))} />
      </SettingItem>)}
      {providers.map((provider) => <SettingItem key={provider.slug} title={provider.name}>
        <SettingButton label={t('关联', 'Link')} disabled={action.busy || !identities.value} onPress={() => void action.run(async () => {
          if (await bindIdentityProvider(session, provider.slug, colors)) {
            identities.retry();
            await session.reloadUser();
          }
        })} />
      </SettingItem>)}
    </SettingGroup>}
    {capabilities.accountSecurity && <SettingGroup title={t('活动会话', 'Active sessions')}>
      {!sessions.value ? <ResourceState error={sessions.error} retry={sessions.retry} /> : <>
        {!sessions.value.results?.length && <SettingNote>{t('没有活动会话', 'No active sessions')}</SettingNote>}
        {sessions.value.results?.map((item) => {
          const current = item.sessionID === session.sessionID;
          const title = item.deviceLabel || [item.browserName, item.osName].filter(Boolean).join(' · ') || t('未知设备', 'Unknown device');
          const detail = [current ? t('当前设备', 'This device') : '', item.cityName, item.regionName, item.countryCode, item.clientIP, date(item.lastSeenAt)].filter(Boolean).join(' · ');
          return <SettingItem key={item.sessionID} title={title} detail={detail}>
            <SettingButton label={t('退出', 'Sign out')} disabled={action.busy} onPress={() => confirmSetting(
              t('退出设备', 'Sign out device'), title, labels, () => void action.run(async () => {
                await settingRequest(session, '/auth/sessions/' + encodeURIComponent(item.sessionID) + '/logout', 'POST');
                if (current) await session.clear();
                else sessions.retry();
              }, t('设备已退出', 'Device signed out')),
            )} />
          </SettingItem>;
        })}
      </>}
    </SettingGroup>}
    {dialog && <SecurityDialog session={session} mode={dialog} emailVerification={emailVerification} methods={methods} close={() => setDialog(undefined)} />}
    {factorDialog && <TwoFactorDialog session={session} mode={factorDialog} close={() => setFactorDialog(undefined)} reload={status.retry} />}
  </>;
}
