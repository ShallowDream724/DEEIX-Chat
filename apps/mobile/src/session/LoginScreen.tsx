import { useEffect, useRef, useState } from "react";
import { Keyboard, Linking, StyleSheet, Text, type TextInput, View } from "react-native";
import type { LoginOptionsResponse, LoginResponse } from "@deeix/api-contract";
import { Eye, EyeOff } from "lucide-react-native";
import copy from "../../../web/i18n/messages/zh-CN/login.json";
import {
	DEFAULT_ORIGIN,
	type SessionHost,
	serverOrigin,
	verifyOrigin,
} from "./host";
import { providerLogin } from "./oauth";
import { ProviderButton } from "./ProviderButton";
import { useMobileTheme } from "../theme/mobile-theme";
import { AuthBrand, AuthFeedback, AuthField, AuthIconAction, AuthPrimary, AuthScreen, AuthTextAction } from "./auth-ui";

type Mode = "login" | "register" | "reset" | "domain";
type Props = {
	host: SessionHost;
	onOrigin: (origin: string) => Promise<void>;
	initialError?: string;
};

export function LoginScreen({ host, onOrigin, initialError = "" }: Props) {
	const { colors } = useMobileTheme();
	const [mode, setMode] = useState<Mode>("login");
	const [options, setOptions] = useState<LoginOptionsResponse>();
	const [account, setAccount] = useState(""),
		[password, setPassword] = useState(""),
		[code, setCode] = useState("");
	const [revealed, setRevealed] = useState(false),
		[domain, setDomain] = useState(host.origin);
	const [challenge, setChallenge] = useState<LoginResponse>(),
		[emailFactor, setEmailFactor] = useState(false);
	const [pending, setPending] = useState<string>(),
		[notice, setNotice] = useState(""),
		[error, setError] = useState(initialError);
	const busy = pending !== undefined;
	const [cooldown, setCooldown] = useState(0),
		[query, setQuery] = useState(0);
	const alive = useRef(true),
		inFlight = useRef(false);
	const passwordField = useRef<TextInput>(null);
	useEffect(() => {
		alive.current = true;
		const controller = new AbortController();
		host
			.publicJSON<LoginOptionsResponse>(
				"/auth/login-options",
				undefined,
				controller.signal,
			)
			.then(setOptions)
			.catch(() => {
				if (!controller.signal.aborted)
					setError("暂时无法读取登录方式，请检查网络或切换域名");
			});
		return () => {
			alive.current = false;
			controller.abort();
		};
	}, [host, query]);
	useEffect(() => {
		if (!cooldown) return;
		const timer = setTimeout(
			() => setCooldown((v) => Math.max(0, v - 1)),
			1000,
		);
		return () => clearTimeout(timer);
	}, [cooldown]);
	function changeMode(next: Mode) {
		setMode(next);
		setError("");
		setNotice("");
		setPassword("");
		setCode("");
		setChallenge(undefined);
		setCooldown(0);
		setRevealed(false);
		if (next === "domain") setDomain(host.origin);
	}
	async function run(work: () => Promise<void>, source = "submit") {
		if (inFlight.current) return;
		inFlight.current = true;
		setPending(source);
		setError("");
		setNotice("");
		try {
			await work();
		} catch (failure) {
			if (alive.current)
				setError(
					failure instanceof Error ? failure.message : "请求失败，请重试",
				);
		} finally {
			inFlight.current = false;
			if (alive.current) setPending(undefined);
		}
	}
	async function accept(result: LoginResponse | null) {
		if (!result || !alive.current) return;
		if (result.twoFactorRequired) {
			setChallenge(result);
			setPassword("");
			setCode("");
			setEmailFactor(
				!result.verificationMethods?.includes("two_factor") &&
					!!result.verificationMethods?.includes("email"),
			);
			return;
		}
		Keyboard.dismiss();
		await host.acceptLogin(result);
	}
	const submit = () =>
		run(async () => {
			if (mode === "domain") {
				const next = serverOrigin(domain);
				await verifyOrigin(next);
				if (next === host.origin) {
					changeMode("login");
					setQuery((v) => v + 1);
				} else await onOrigin(next);
			} else if (challenge) {
				await accept(
					await host.publicJSON<LoginResponse>("/auth/2fa/verify", {
						challengeToken: challenge.twoFactorChallengeToken,
						code: code.trim(),
						verificationMethod: emailFactor ? "email" : "two_factor",
					}),
				);
			} else if (mode === "register") {
				await accept(
					await host.publicJSON<LoginResponse>(
						"/auth/register/email/complete",
						{ email: account.trim(), password, code: code.trim() },
					),
				);
			} else if (mode === "reset") {
				await host.publicJSON("/auth/password/reset/complete", {
					email: account.trim(),
					newPassword: password,
					code: code.trim(),
				});
				changeMode("login");
				setNotice("密码已更新，请重新登录");
			} else {
				await accept(
					await host.publicJSON<LoginResponse>("/auth/login", {
						username: account.trim(),
						password,
					}),
				);
			}
		});
	const sendCode = () =>
		run(async () => {
			if (challenge)
				await host.publicJSON("/auth/2fa/email/start", {
					challengeToken: challenge.twoFactorChallengeToken,
				});
			else
				await host.publicJSON(
					mode === "register"
						? "/auth/register/email/start"
						: "/auth/password/reset/start",
					{ email: account.trim() },
				);
			setNotice("验证码已发送，请查看邮箱");
			setCooldown(60);
		}, "code");
	const isEmailFlow = mode === "register" || mode === "reset";
	const useCode =
		!!challenge ||
		mode === "reset" ||
		(mode === "register" && options?.emailVerificationEnabled);
	const sendEmail = challenge ? emailFactor : isEmailFlow;
	const isDomain = mode === "domain";
	const isLogin = mode === "login" && !challenge;
	const passwordLogin =
		!options || options.emailEnabled || options.usernameEnabled;
	const primary =
		mode === "domain" || challenge || isEmailFlow || passwordLogin;
	const canSubmit =
		mode === "domain"
			? !!domain.trim()
			: challenge
				? code.trim().length >= 6
				: !!account.trim() &&
					password.length > 0 &&
					(!useCode || code.trim().length >= 6);
	const [submitLabel, pendingLabel] = isDomain ? ["保存域名", "正在验证域名"]
		: challenge ? [copy.verifyAndSignIn, copy.signingIn]
		: mode === "register" ? [copy.register, copy.registering]
		: mode === "reset" ? [copy.resetPassword, copy.resettingPassword]
		: [copy.signIn, copy.signingIn];
	const heading = isDomain ? "切换域名" : challenge ? "验证身份" : mode === "register" ? "注册账号" : copy.resetPassword;
	const accountLabel = isEmailFlow || (options?.emailEnabled && !options.usernameEnabled) ? copy.email
		: options?.emailEnabled && options.usernameEnabled ? copy.account : copy.username;
	const accountPlaceholder = accountLabel === copy.account ? copy.emailOrUsername : accountLabel;
	const authenticatorCode = !!challenge && !emailFactor;
	const alternateFactor = challenge?.verificationMethods?.includes("two_factor") && challenge.verificationMethods.includes("email");
	const providers = (mode === "login" || mode === "register") && !challenge && options?.providerAuthBridge?.enabled
		? options.providers.filter((provider) => mode === "register" ? provider.registrationEnabled : provider.loginEnabled)
		: [];
	const backToLogin = () => changeMode("login");
	const submitFromKeyboard = () => { if (canSubmit) void submit(); };

	return (
		<AuthScreen maxWidth={400} screenKey={challenge ? "verification" : mode}>
			<View style={isLogin ? styles.brand : styles.headingGroup}>
				<AuthBrand compact={!isLogin} />
				{!isLogin && <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{heading}</Text>}
			</View>
			<View style={styles.fields}>
				{isDomain ? (
					<AuthField label="域名" value={domain} onChangeText={setDomain} keyboardType="url"
						returnKeyType="go" onSubmitEditing={submitFromKeyboard} selectTextOnFocus placeholder={DEFAULT_ORIGIN} editable={!busy} />
				) : (
					<>
						{!challenge && primary && (
							<>
								<AuthField label={accountLabel} placeholder={accountPlaceholder} value={account} onChangeText={setAccount}
									keyboardType={isEmailFlow ? "email-address" : "default"} autoComplete={isEmailFlow ? "email" : "username"}
									editable={!busy} returnKeyType="next" onSubmitEditing={() => passwordField.current?.focus()} />
								<AuthField inputRef={passwordField} label={mode === "reset" ? copy.newPassword : copy.password}
									placeholder={isEmailFlow ? copy.newPasswordPlaceholder : copy.password}
									value={password} onChangeText={setPassword} secureTextEntry={!revealed}
									autoComplete={isEmailFlow ? "new-password" : "current-password"} editable={!busy}
									returnKeyType="done" onSubmitEditing={submitFromKeyboard}
									labelAction={isLogin && options?.passwordResetEnabled && (
										<AuthTextAction label={copy.forgotPassword} onPress={() => changeMode("reset")} disabled={busy} />
									)}
									accessory={(
										<AuthIconAction label={revealed ? "隐藏密码" : "显示密码"} onPress={() => setRevealed(!revealed)} disabled={busy}>
											{revealed ? <EyeOff size={17} color={colors.subtle} accessible={false} />
												: <Eye size={17} color={colors.subtle} accessible={false} />}
										</AuthIconAction>
									)} />
							</>
						)}
						{useCode && (
							<AuthField label={authenticatorCode ? copy.twoFactorCode : copy.verificationCode}
								placeholder={authenticatorCode ? copy.twoFactorPlaceholder : copy.verificationCodePlaceholder}
								value={code} onChangeText={setCode} autoComplete="one-time-code" editable={!busy}
								keyboardType={authenticatorCode ? "default" : "number-pad"} returnKeyType="done" onSubmitEditing={submitFromKeyboard}
								accessory={sendEmail && (
									<AuthTextAction label={pending === "code" ? copy.sending : cooldown
										? copy.resendIn.replace("{seconds}", String(cooldown)) : copy.send}
										onPress={sendCode} disabled={busy || cooldown > 0 || (!challenge && !account.trim())} style={styles.sendCode} />
								)} />
						)}
					</>
				)}
				{error ? <AuthFeedback error>{error}</AuthFeedback> : notice ? <AuthFeedback>{notice}</AuthFeedback> : null}
				{primary && <AuthPrimary label={submitLabel} busyLabel={pendingLabel} onPress={submit}
					busy={pending === "submit"} disabled={!canSubmit || busy} />}
			</View>
			{providers.length > 0 && (
				<View style={[styles.providers, primary && styles.afterPrimary]}>
					{providers.map((provider) => {
						const source = "provider:" + provider.publicID;
						return (
							<ProviderButton key={provider.publicID} origin={host.origin} provider={provider}
								register={mode === "register"} disabled={busy} busy={pending === source}
								onPress={() => run(async () => accept(await providerLogin(
									host, provider.slug, mode === "register" ? "register" : "login", colors,
								)), source)} />
						);
					})}
				</View>
			)}
			{isLogin && options?.emailRegistrationEnabled && (
				<View style={styles.centeredLinks}>
					<Text style={[styles.hint, { color: colors.subtle }]}>{copy.noAccount}</Text>
					<AuthTextAction label={options.turnstileRegistrationEnabled ? copy.registerInBrowser : copy.register} disabled={busy} emphasized
						onPress={() => {
							if (options.turnstileRegistrationEnabled) void run(async () => { await Linking.openURL(host.origin + "/login"); }, "register");
							else changeMode("register");
						}} />
				</View>
			)}
			{isEmailFlow && !challenge && (
				<View style={styles.centeredLinks}>
					<Text style={[styles.hint, { color: colors.subtle }]}>{mode === "register" ? copy.alreadyHaveAccount : copy.rememberPassword}</Text>
					<AuthTextAction label={copy.signIn} disabled={busy} emphasized onPress={backToLogin} />
				</View>
			)}
			{challenge && (
				<View style={styles.verificationLinks}>
					{alternateFactor && (
						<AuthTextAction label={emailFactor ? copy.useTwoFactorVerification : copy.useEmailVerification} disabled={busy}
							onPress={() => { setEmailFactor(!emailFactor); setCode(""); setError(""); }} />
					)}
					<AuthTextAction label={passwordLogin ? copy.backToPasswordLogin : copy.backToLoginMethods} disabled={busy} onPress={backToLogin} />
				</View>
			)}
			<View style={styles.footer}>
				{isDomain ? (
					<>
						<AuthTextAction label={copy.backToLogin} disabled={busy} onPress={backToLogin} />
						{domain !== DEFAULT_ORIGIN && (
							<AuthTextAction label="恢复默认域名" disabled={busy} onPress={() => setDomain(DEFAULT_ORIGIN)} style={styles.endLink} />
						)}
					</>
				) : (
					<>
						{isLogin && (pending === "refresh" || (error && (!options || initialError))) && (
							<AuthTextAction label={pending === "refresh" ? "正在连接" : "重新连接"} disabled={busy}
								onPress={() => void run(async () => { await host.refresh(); setQuery((value) => value + 1); }, "refresh")} />
						)}
						<AuthTextAction label="切换域名" disabled={busy} onPress={() => changeMode("domain")} style={styles.endLink} />
					</>
				)}
			</View>
		</AuthScreen>
	);
}

const styles = StyleSheet.create({
	brand: { marginBottom: 24 },
	headingGroup: { gap: 16, marginBottom: 16 },
	title: { fontSize: 23, fontWeight: "600" },
	fields: { gap: 11 },
	sendCode: { paddingHorizontal: 10 },
	providers: { gap: 1 },
	afterPrimary: { marginTop: 12 },
	centeredLinks: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", alignItems: "center", marginTop: 7 },
	verificationLinks: { alignItems: "center", marginTop: 4 },
	hint: { fontSize: 13 },
	footer: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", marginTop: 4, marginHorizontal: -6 },
	endLink: { marginLeft: "auto" },
});
