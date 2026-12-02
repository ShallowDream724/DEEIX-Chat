import type { AuthUserResponse, PatchMeRequest, TwoFactorRecoveryCodesResponse, TwoFactorSetupStartResponse } from "@deeix/api-contract";
import {
  DISPLAY_NAME_MAX_LENGTH, PASSWORD_MAX_LENGTH, USERNAME_MAX_LENGTH, isDisplayNameLengthValid, isPasswordPolicyValid,
  isUsernamePolicyValid, normalizeUsernameInput,
} from "@deeix/core";
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Alert, Linking } from "react-native";
import { parseObject } from "../settings/api";
import { SettingActions, SettingButton, SettingGroup, SettingInput, SettingNote, SettingPicker, SettingsLocale } from "../settings/controls";
import { useMobileTheme } from "../theme/mobile-theme";
import { webPalette } from "../theme/web-palette";
import { ResourceContent, resourceRequest, useResourceAction } from "../workspace/resources/resource-ui";
import { WorkspaceLayout } from "../workspace/workspace-layout";
import { ServiceError, type SessionHost } from "./host";
import type { MobileLocale } from "./types";

export function needsOnboarding(user: AuthUserResponse) {
  return user.mustResetPassword || user.initialSecurityRequired || user.initialUsernameRequired;
}

type Step = "welcome" | "account" | "security" | "appearance" | "profile" | "finish";
type Preset = keyof typeof webPalette;
const steps: Step[] = ["welcome", "account", "security", "appearance", "profile", "finish"];
const presetLabels: Record<Preset, [string, string]> = {
  default: ["默认", "Default"], azure: ["天蓝", "Azure"], cobalt: ["钴蓝", "Cobalt"], graphite: ["石墨", "Graphite"],
  lagoon: ["浅湾", "Lagoon"], ink: ["墨色", "Ink"], ochre: ["赭石", "Ochre"], sepia: ["棕褐", "Sepia"],
};

export function OnboardingScreen({ session, onSignOut }: { session: SessionHost; onSignOut: () => void }) {
  const theme = useMobileTheme();
  const [viewer, setViewer] = useState(session.user);
  const [step, setStep] = useState<Step>("welcome");
  const [locale, setLocale] = useState<MobileLocale>(viewer.locale === "en-US" ? "en-US" : "zh-CN");
  const [username, setUsername] = useState(viewer.username || "");
  const [displayName, setDisplayName] = useState(viewer.displayName || "");
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<TwoFactorSetupStartResponse>();
  const [otp, setOtp] = useState("");
  const [recovery, setRecovery] = useState<string[]>([]);
  const [preset, setPreset] = useState(theme.preferences.preset);
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || viewer.timezone || "UTC");
  const action = useResourceAction();
  const english = locale === "en-US";
  const t = (zh: string, en: string) => english ? en : zh;
  const titles: Record<Step, string> = {
    welcome: t("欢迎使用 DEEIX", "Welcome to DEEIX"),
    account: t("账户资料", "Account details"),
    security: t("两步验证", "Two-factor authentication"),
    appearance: t("主题配色", "Theme colors"),
    profile: t("个性化", "Personalization"),
    finish: t("完成设置", "Finish setup"),
  };

  function next(step: Step) { action.clearError(); setStep(step); }
  function back() {
    if (action.busy) return;
    const previous = steps[steps.indexOf(step) - 1];
    if (previous) next(previous);
  }
  async function patch(change: PatchMeRequest, signal: AbortSignal) {
    const result = await resourceRequest<{ user: AuthUserResponse }>(session, "/me", signal, "PATCH", change);
    if (!signal.aborted) setViewer(result.user);
  }
  async function welcome() {
    const success = await action.run(async () => {
      if (locale !== session.user.locale) setViewer(await session.setLocale(locale));
    });
    if (success) next("account");
  }
  async function account() {
    const success = await action.run(async (signal) => {
      if (viewer.mustResetPassword && !isPasswordPolicyValid(password)) {
        throw new Error(t("密码需要至少 8 个字符，且不能全为数字。", "Use at least 8 characters and include a non-numeric character."));
      }
      if (!viewer.mustResetPassword && !isDisplayNameLengthValid(displayName)) {
        throw new Error(t("显示名称应为 3 到 16 个字符。", "Use 3 to 16 characters for your display name."));
      }
      if (viewer.initialUsernameRequired) {
        const changed = normalizeUsernameInput(username);
        if (changed === normalizeUsernameInput(viewer.username) || !isUsernamePolicyValid(changed)) {
          throw new Error(t("请输入新的有效用户名。", "Enter a different, valid username."));
        }
        const result = await resourceRequest<{ user: AuthUserResponse }>(session, "/me/username", signal, "PATCH", { username: changed });
        if (!signal.aborted) setViewer(result.user);
      }
      if (!viewer.mustResetPassword) {
        if (displayName.trim() !== viewer.displayName) await patch({ displayName: displayName.trim() }, signal);
      }
    });
    if (success) next("security");
  }
  async function prepareFactor() {
    await action.run(async (signal) => {
      const result = await resourceRequest<TwoFactorSetupStartResponse>(session, "/me/2fa/setup/start", signal, "POST");
      if (!signal.aborted) { setSetup(result); setOtp(""); }
    });
  }
  async function enableFactor() {
    await action.run(async (signal) => {
      const result = await resourceRequest<TwoFactorRecoveryCodesResponse>(session, "/me/2fa/setup/confirm", signal, "POST", { code: otp });
      if (!result.status?.totpEnabled) throw new Error(t("两步验证尚未启用。", "Two-factor authentication is still disabled."));
      if (!signal.aborted) {
        setViewer((user) => ({ ...user, twoFactorEnabled: true }));
        setSetup(undefined);
        setOtp("");
        setRecovery(result.recoveryCodes ?? []);
      }
    });
  }
  async function skipFactor() {
    const success = await action.run(async (signal) => {
      if (setup) await resourceRequest(session, "/me/2fa/setup", signal, "DELETE");
      if (!signal.aborted) { setSetup(undefined); setOtp(""); }
    });
    if (success) next("appearance");
  }
  async function appearance() {
    const saved = parseObject(viewer.appearancePreferences);
    const success = await action.run(async (signal) => {
      if (saved.preset !== preset) await patch({ appearancePreferences: JSON.stringify({ ...saved, preset }) }, signal);
      if (!signal.aborted) theme.updatePreferences({ preset });
    });
    if (success) next("profile");
  }
  async function profile() {
    const zone = timezone.trim();
    const success = await action.run(async (signal) => {
      if (zone && zone !== viewer.timezone) await patch({ timezone: zone }, signal);
    });
    if (success) next("finish");
  }
  async function finish() {
    const mustReset = viewer.mustResetPassword;
    await action.run(async (signal) => {
      try {
        await resourceRequest(session, "/me/onboarding/complete", signal, "POST", mustReset ? { newPassword: password.trim() } : undefined);
      } catch (error) {
        if (error instanceof ServiceError && error.errorCode === "auth.password_reuse_not_allowed") setStep("account");
        throw error;
      }
      if (signal.aborted) return;
      setPassword("");
      setRecovery([]);
      if (mustReset) {
        await session.clear();
        Alert.alert(t("密码已更新", "Password updated"), t("请使用新密码登录。", "Sign in again with your new password."));
      } else {
        const profile = await session.reloadUser();
        if (needsOnboarding(profile)) throw new Error(t("服务器未完成账户设置。", "Account setup is still pending on the server."));
      }
    });
  }

  const proceed = (onPress: () => void, label = t("继续", "Continue")) =>
    <SettingButton primary label={label} onPress={onPress} disabled={action.busy} />;
  const canEnable = viewer.twoFactorAvailable && !viewer.twoFactorEnabled;
  return <SettingsLocale.Provider value={english}>
    <WorkspaceLayout title={t("首次登录设置", "First sign-in setup")} english={english} onBack={back} backEnabled={step !== "welcome" && !action.busy}>
      <ResourceContent>
        <SettingGroup title={titles[step]}>
          {step === "welcome" && <>
            <SettingNote>{t("先完成账户设置，再开始对话。", "Set up your account before starting a conversation.")}</SettingNote>
            <SettingPicker label={t("语言", "Language")} value={locale} options={[
              { value: "zh-CN", label: "简体中文" }, { value: "en-US", label: "English" },
            ] as const} onChange={setLocale} disabled={action.busy} />
            <SettingActions>{proceed(() => void welcome())}</SettingActions>
          </>}
          {step === "account" && <>
            {viewer.initialUsernameRequired && <SettingInput label={t("用户名", "Username")} value={username} onChangeText={setUsername}
              maxLength={USERNAME_MAX_LENGTH} autoCapitalize="none" autoCorrect={false} editable={!action.busy} />}
            {viewer.mustResetPassword
              ? <SettingInput label={t("新密码", "New password")} value={password} onChangeText={setPassword} maxLength={PASSWORD_MAX_LENGTH}
                textContentType="newPassword" autoComplete="new-password" secureTextEntry editable={!action.busy} />
              : <SettingInput label={t("显示名称", "Display name")} value={displayName} onChangeText={setDisplayName}
                maxLength={DISPLAY_NAME_MAX_LENGTH * 2} editable={!action.busy} />}
            <SettingActions>{proceed(() => void account())}</SettingActions>
          </>}
          {step === "security" && (recovery.length ? <>
            <SettingNote>{t("请保存恢复码。每个恢复码仅可使用一次。", "Save your recovery codes. Each one can be used once.")}</SettingNote>
            <SettingInput label={t("恢复码", "Recovery codes")} value={recovery.join("\n")} multiline editable={false} />
            <SettingActions>
              <SettingButton label={t("复制恢复码", "Copy recovery codes")} disabled={action.busy}
                onPress={() => void action.run(() => Clipboard.setStringAsync(recovery.join("\n")))} />
              {proceed(() => { setRecovery([]); next("appearance"); })}
            </SettingActions>
          </> : canEnable ? <>
            <SettingNote>{t("使用身份验证器为账户增加保护。", "Add a second sign-in factor with an authenticator.")}</SettingNote>
            {setup && <>
              <SettingInput label={t("设置密钥", "Setup key")} value={setup.secret} editable={false} />
              <SettingActions>
                <SettingButton label={t("复制设置密钥", "Copy setup key")} disabled={action.busy}
                  onPress={() => void action.run(() => Clipboard.setStringAsync(setup.secret))} />
                {setup.otpauthURL.startsWith("otpauth://totp/") && <SettingButton label={t("打开身份验证器", "Open authenticator")}
                  disabled={action.busy} onPress={() => void action.run(() => Linking.openURL(setup.otpauthURL))} />}
              </SettingActions>
              <SettingInput label={t("6 位验证码", "6-digit code")} keyboardType="number-pad" maxLength={6} value={otp}
                onChangeText={(text) => setOtp(text.replace(/\D/g, ""))} editable={!action.busy} />
            </>}
            <SettingActions>
              <SettingButton label={t("跳过", "Skip")} onPress={() => void skipFactor()} disabled={action.busy} />
              {setup ? <SettingButton primary label={t("启用", "Enable")} onPress={() => void enableFactor()} disabled={action.busy || otp.length !== 6} />
                : proceed(() => void prepareFactor(), t("生成设置密钥", "Generate setup key"))}
            </SettingActions>
          </> : <>
            <SettingNote>{viewer.twoFactorEnabled ? t("账户已启用两步验证。", "Your account has two-factor authentication.")
              : t("当前服务未提供两步验证。", "This server does not offer two-factor authentication.")}</SettingNote>
            <SettingActions>{proceed(() => next("appearance"))}</SettingActions>
          </>)}
          {step === "appearance" && <>
            <SettingPicker label={t("主题配色", "Theme colors")} value={preset}
              options={(Object.keys(presetLabels) as Preset[]).map((value) => ({ value, label: presetLabels[value][english ? 1 : 0] }))}
              onChange={setPreset} disabled={action.busy} />
            <SettingActions>{proceed(() => void appearance())}</SettingActions>
          </>}
          {step === "profile" && <>
            <SettingInput label={t("时区", "Time zone")} value={timezone} onChangeText={setTimezone} autoCapitalize="none"
              autoCorrect={false} editable={!action.busy} />
            <SettingActions>{proceed(() => void profile())}</SettingActions>
          </>}
          {step === "finish" && <>
            <SettingNote>{viewer.mustResetPassword
              ? t("保存新密码后，你需要重新登录。", "After saving your new password, sign in again.")
              : t("账户设置完成后即可开始对话。", "You can start a conversation once setup is complete.")}</SettingNote>
            <SettingActions>{proceed(() => void finish(), t("完成设置", "Finish setup"))}</SettingActions>
          </>}
          {action.error && <SettingNote error>{action.error}</SettingNote>}
        </SettingGroup>
        <SettingActions><SettingButton label={t("退出登录", "Sign out")} onPress={onSignOut} disabled={action.busy} /></SettingActions>
      </ResourceContent>
    </WorkspaceLayout>
  </SettingsLocale.Provider>;
}
