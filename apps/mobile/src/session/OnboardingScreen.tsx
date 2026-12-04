import type { AuthUserResponse, PatchMeRequest, TwoFactorRecoveryCodesResponse, TwoFactorSetupStartResponse } from "@deeix/api-contract";
import {
  DISPLAY_NAME_MAX_LENGTH, PASSWORD_MAX_LENGTH, USERNAME_MAX_LENGTH, isDisplayNameLengthValid, isPasswordPolicyValid,
  isUsernamePolicyValid, normalizeUsernameInput,
} from "@deeix/core";
import * as Clipboard from "expo-clipboard";
import { LocateFixed, Monitor, Moon, Sun, type LucideIcon } from "lucide-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Alert, BackHandler, Keyboard, Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import englishGuide from "../../../web/i18n/messages/en-US/guide.json";
import chineseGuide from "../../../web/i18n/messages/zh-CN/guide.json";
import { detectCurrentTimeZone } from "../../../web/shared/lib/time-zone";
import { parseObject } from "../settings/api";
import { TimeZonePicker } from "../system/TimeZonePicker";
import { useMobileTheme } from "../theme/mobile-theme";
import { resourceRequest, useResourceAction } from "../workspace/resources/resource-ui";
import { AuthBrand, AuthFeedback, AuthField, AuthIconAction, AuthPrimary, AuthScreen, AuthTextAction } from "./auth-ui";
import { ServiceError, type SessionHost } from "./host";
import type { MobileLocale } from "./types";

export function needsOnboarding(user: AuthUserResponse) {
  return user.mustResetPassword || user.initialSecurityRequired || user.initialUsernameRequired;
}

type Step = "welcome" | "account" | "security" | "appearance" | "profile" | "finish";
const steps: Step[] = ["welcome", "account", "security", "appearance", "profile", "finish"];
const presets = Object.keys(chineseGuide.themePreset) as (keyof typeof chineseGuide.themePreset)[];
const languages = [["zh-CN", "简体中文"], ["en-US", "English"]] as const;
const colorModes = [["light", Sun], ["system", Monitor], ["dark", Moon]] as const;

export function OnboardingScreen({ session, onSignOut }: { session: SessionHost; onSignOut: () => void }) {
  const theme = useMobileTheme();
  const { colors } = theme;
  const { width, fontScale } = useWindowDimensions();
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
  const [deviceZone] = useState(detectCurrentTimeZone);
  const [timezone, setTimezone] = useState(deviceZone);
  const [primaryPending, setPrimaryPending] = useState(false);
  const [notice, setNotice] = useState("");
  const action = useResourceAction();
  const english = locale === "en-US";
  const t = (zh: string, en: string) => english ? en : zh;
  const guide = english ? englishGuide : chineseGuide;
  const admin = viewer.role === "admin" || viewer.role === "superadmin";
  const stepIndex = steps.indexOf(step);
  const titles: Record<Step, string> = {
    welcome: admin ? guide.adminWelcomeTitle : guide.userWelcomeTitle,
    account: viewer.mustResetPassword ? guide.bootstrapTitle : admin ? guide.adminAccountTitle : guide.userAccountTitle,
    security: admin ? guide.adminTwoFactorTitle : guide.userTwoFactorTitle,
    appearance: guide.labels.themePreset,
    profile: guide.personalizationTitle,
    finish: guide.ready,
  };

  function next(step: Step) {
    Keyboard.dismiss();
    action.clearError();
    setNotice("");
    setStep(step);
  }
  function back() {
    if (action.busy) return;
    const previous = steps[stepIndex - 1];
    if (previous) next(previous);
  }
  const onHardwareBack = useEffectEvent(() => {
    if (!steps[stepIndex - 1]) return false;
    back();
    return true;
  });
  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => onHardwareBack());
    return () => listener.remove();
  }, []);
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

  const canEnable = viewer.twoFactorAvailable && !viewer.twoFactorEnabled;
  const showSkip = step === "security" && canEnable && !recovery.length;
  const primaryDisabled = showSkip && !!setup && otp.length !== 6;
  const securityAction = () => {
    if (recovery.length) setRecovery([]);
    else if (canEnable) return setup ? enableFactor() : prepareFactor();
    next("appearance");
  };
  const callbacks = { welcome, account, security: securityAction, appearance, profile, finish };
  const primaryLabels = {
    welcome: guide.start, account: guide.continue, appearance: guide.continue, profile: guide.continue, finish: guide.finish,
    security: showSkip ? setup ? guide.enable : t("生成设置密钥", "Generate setup key") : guide.continue,
  };
  const busyLabel = step === "security" ? setup ? guide.processing : guide.generating
    : step === "finish" ? guide.finishing : guide.saving;
  const presetColumns = width >= 560 && fontScale <= 1.3 ? 4 : 2;
  const deviceZoneDisabled = action.busy || timezone === deviceZone;

  async function pressPrimary() {
    setPrimaryPending(true);
    try {
      await callbacks[step]();
    } finally {
      setPrimaryPending(false);
    }
  }
  function copy(value: string, message: string) {
    void action.run(async (signal) => {
      await Clipboard.setStringAsync(value);
      if (!signal.aborted) setNotice(message);
    });
  }

  return (
    <AuthScreen maxWidth={420} screenKey={step}>
      <View style={styles.brandRow}>
        <AuthBrand compact />
        <View accessible accessibilityRole="progressbar" accessibilityLabel={t("设置进度", "Setup progress")}
          accessibilityValue={{ text: t(`第 ${stepIndex + 1} 步，共 ${steps.length} 步`, `Step ${stepIndex + 1} of ${steps.length}`) }}
          style={styles.progress}>
          {steps.map((item, index) => (
            <View key={item} style={[styles.dot, index === stepIndex && styles.currentDot, {
              backgroundColor: index <= stepIndex ? colors.foreground : colors.border,
              opacity: index < stepIndex ? .6 : 1,
            }]} />
          ))}
        </View>
      </View>
      <View style={styles.body}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{titles[step]}</Text>
        {step === "welcome" && <>
          <AuthFeedback>{admin ? guide.adminWelcomeDescription : guide.userWelcomeDescription}</AuthFeedback>
          <View style={styles.fieldGap}>
            <Text style={[styles.label, { color: colors.foreground }]}>{guide.labels.language}</Text>
            <View accessibilityRole="radiogroup" accessibilityLabel={guide.labels.language} style={styles.choiceRow}>
              {languages.map(([value, label]) => (
                <Choice key={value} label={label} checked={locale === value} disabled={action.busy} onPress={() => setLocale(value)} />
              ))}
            </View>
          </View>
        </>}
        {step === "account" && <>
          {(viewer.initialUsernameRequired || !!viewer.username) && (
            <AuthField label={guide.labels.username} placeholder={viewer.mustResetPassword ? guide.placeholders.adminUsername : guide.placeholders.username}
              value={username} onChangeText={setUsername} maxLength={USERNAME_MAX_LENGTH} autoComplete="username"
              editable={!action.busy} readOnly={!viewer.initialUsernameRequired} />
          )}
          {viewer.mustResetPassword
            ? <AuthField label={guide.labels.password} placeholder={guide.placeholders.adminPassword}
              value={password} onChangeText={setPassword} maxLength={PASSWORD_MAX_LENGTH}
              textContentType="newPassword" autoComplete="new-password" secureTextEntry editable={!action.busy} />
            : <AuthField label={guide.labels.displayName} placeholder={guide.placeholders.displayName}
              value={displayName} onChangeText={setDisplayName} maxLength={DISPLAY_NAME_MAX_LENGTH * 2}
              autoCapitalize="words" autoComplete="name" editable={!action.busy} />}
        </>}
        {step === "security" && (recovery.length ? <>
          <AuthFeedback>{t("请保存恢复码。每个恢复码仅可使用一次。", "Save your recovery codes. Each one can be used once.")}</AuthFeedback>
          <View style={[styles.securityBox, { backgroundColor: theme.mutedSurface, borderColor: colors.border }]}>
            <View style={styles.inlineActions}>
              <Text style={[styles.label, { color: colors.foreground }]}>{guide.labels.recoveryCodes}</Text>
              <AuthTextAction label={guide.actions.copyRecoveryCodes} disabled={action.busy}
                onPress={() => copy(recovery.join("\n"), guide.toasts.recoveryCodesCopied)} />
            </View>
            <View style={styles.recoveryCodes}>
              {recovery.map((code) => (
                <Text key={code} selectable style={[styles.code, { color: colors.foreground,
                  width: fontScale > 1.35 || width < 340 ? "100%" : "50%" }]}>{code}</Text>
              ))}
            </View>
          </View>
        </> : canEnable ? <>
          {!setup && <AuthFeedback>{t("使用身份验证器为账户增加保护。", "Add a second sign-in factor with an authenticator.")}</AuthFeedback>}
          {setup && <>
            <View style={[styles.securityBox, { backgroundColor: theme.mutedSurface, borderColor: colors.border }]}>
              <Text style={[styles.label, { color: colors.foreground }]}>{guide.labels.manualSecret}</Text>
              <Text selectable style={[styles.code, { color: colors.foreground }]}>{setup.secret}</Text>
              <View style={styles.inlineActions}>
                <AuthTextAction label={guide.actions.copySecretTitle} disabled={action.busy}
                  onPress={() => copy(setup.secret, guide.toasts.copied.replace("{label}", guide.toasts.secret))} />
                {setup.otpauthURL.startsWith("otpauth://totp/") && (
                  <AuthTextAction label={t("打开身份验证器", "Open authenticator")} disabled={action.busy}
                    onPress={() => void action.run(() => Linking.openURL(setup.otpauthURL))} />
                )}
              </View>
            </View>
            <AuthField label={guide.labels.otp} placeholder={guide.placeholders.otp} autoComplete="one-time-code"
              keyboardType="number-pad" maxLength={6} value={otp} onChangeText={(text) => setOtp(text.replace(/\D/g, ""))}
              editable={!action.busy} />
          </>}
        </> : <AuthFeedback>{viewer.twoFactorEnabled ? guide.states.twoFactorEnabled : guide.states.twoFactorUnavailable}</AuthFeedback>)}
        {step === "appearance" && <>
          <AuthFeedback>{guide.themePresetDescription}</AuthFeedback>
          <View accessibilityRole="radiogroup" accessibilityLabel={guide.labels.themePreset} style={styles.presetGrid}>
            {Array.from({ length: presets.length / presetColumns }, (_, index) => (
              <View key={index} style={styles.choiceRow}>
                {presets.slice(index * presetColumns, (index + 1) * presetColumns).map((value) => (
                  <Choice key={value} label={guide.themePreset[value]} checked={preset === value} onPress={() => setPreset(value)} disabled={action.busy} />
                ))}
              </View>
            ))}
          </View>
        </>}
        {step === "profile" && <>
          <AuthFeedback>{guide.personalizationDescription}</AuthFeedback>
          <View style={styles.fieldGap}>
            <Text style={[styles.label, { color: colors.foreground }]}>{guide.labels.region}</Text>
            <View style={styles.choiceRow}>
              <View style={styles.timezone}>
                <TimeZonePicker value={timezone} deviceZone={deviceZone} onChange={setTimezone} disabled={action.busy}
                  labels={{ title: guide.labels.timezone, search: t("搜索时区", "Search timezones"),
                    empty: t("没有匹配的时区", "No matching timezones"), close: t("关闭", "Close") }} />
              </View>
              <AuthIconAction label={guide.actions.syncTimezone} disabled={deviceZoneDisabled} onPress={() => setTimezone(deviceZone)}>
                <LocateFixed size={17} strokeWidth={1.7} color={colors.subtle} accessible={false} />
              </AuthIconAction>
            </View>
          </View>
          <View style={styles.fieldGap}>
            <Text style={[styles.label, { color: colors.foreground }]}>{guide.labels.theme}</Text>
            <View accessibilityRole="radiogroup" accessibilityLabel={guide.labels.theme} style={styles.choiceRow}>
              {colorModes.map(([value, Icon]) => (
                <Choice key={value} label={guide.theme[value]} icon={Icon} checked={theme.preferences.mode === value}
                  onPress={() => theme.updatePreferences({ mode: value })} disabled={action.busy} />
              ))}
            </View>
          </View>
        </>}
        {step === "finish" && (
          <AuthFeedback>{viewer.mustResetPassword ? guide.bootstrapReadyDescription
            : admin ? guide.adminReadyDescription : guide.userReadyDescription}</AuthFeedback>
        )}
        {action.error ? <AuthFeedback error>{action.error}</AuthFeedback> : notice ? <AuthFeedback>{notice}</AuthFeedback> : null}
      </View>
      <View style={styles.footer}>
        <AuthPrimary label={primaryLabels[step]} busyLabel={busyLabel} busy={action.busy && primaryPending}
          disabled={action.busy || primaryDisabled} onPress={() => void pressPrimary()} />
        <View style={styles.navigation}>
          {step !== "welcome" && <AuthTextAction label={guide.back} disabled={action.busy} onPress={back} />}
          {showSkip && <AuthTextAction label={guide.skip} disabled={action.busy} onPress={() => void skipFactor()} />}
          <AuthTextAction label={t("退出登录", "Sign out")} disabled={action.busy} onPress={onSignOut} style={styles.signOut} />
        </View>
      </View>
    </AuthScreen>
  );
}

function Choice({ label, icon: Icon, checked, disabled, onPress }: {
  label: string; icon?: LucideIcon; checked: boolean; disabled: boolean; onPress: () => void;
}) {
  const { colors, controlAccent, focusRing } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked, disabled }} disabled={disabled} onPress={onPress}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} style={styles.choice}>
      {({ pressed }) => (
        <View style={[styles.choiceFace, {
          borderColor: focused ? focusRing : checked ? colors.foreground : colors.border,
          backgroundColor: checked || pressed ? controlAccent : colors.background,
          opacity: disabled ? .6 : 1,
        }]}>
          {Icon && <Icon size={14} strokeWidth={1.7} color={colors.foreground} accessible={false} />}
          <Text style={[styles.choiceLabel, { color: colors.foreground, fontWeight: checked ? "600" : "400" }]}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  brandRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 16, marginBottom: 26 },
  progress: { flexDirection: "row", alignItems: "center", gap: 5 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  currentDot: { width: 16 },
  body: { gap: 12 },
  title: { fontSize: 24, fontWeight: "600", marginBottom: 2 },
  label: { fontSize: 13, fontWeight: "500" },
  fieldGap: { gap: 5 },
  choiceRow: { flexDirection: "row", alignItems: "stretch", gap: 8 },
  choice: { flex: 1, minWidth: 44, minHeight: 44, justifyContent: "center", paddingVertical: 5 },
  choiceFace: {
    flex: 1, minHeight: 34, borderWidth: 1, borderRadius: 8, flexDirection: "row",
    alignItems: "center", justifyContent: "center", gap: 5, paddingHorizontal: 5, paddingVertical: 3,
  },
  choiceLabel: { flexShrink: 1, fontSize: 13, textAlign: "center" },
  presetGrid: { gap: 2 },
  securityBox: { gap: 6, borderWidth: 1, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12 },
  inlineActions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center" },
  recoveryCodes: { flexDirection: "row", flexWrap: "wrap", rowGap: 5 },
  code: { fontFamily: "monospace", fontSize: 13 },
  timezone: { flex: 1, minWidth: 0 },
  footer: { marginTop: 24, gap: 3 },
  navigation: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 10, marginHorizontal: -6 },
  signOut: { marginLeft: "auto" },
});
