import React, { useEffect, useRef, useState } from "react";
import {
	ActivityIndicator,
	Image,
	Keyboard,
	KeyboardAvoidingView,
	Linking,
	Platform,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import type { TextInputProps } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { LoginOptionsResponse, LoginResponse } from "@deeix/api-contract";
import { ArrowLeft, Eye, EyeOff } from "lucide-react-native";
import {
	DEFAULT_ORIGIN,
	type SessionHost,
	serverOrigin,
	verifyOrigin,
} from "./host";
import { providerLogin } from "./oauth";
import { useMobileTheme } from "../theme/mobile-theme";

type Mode = "login" | "register" | "reset" | "domain";
type Props = {
	host: SessionHost;
	onOrigin: (origin: string) => Promise<void>;
	initialError?: string;
};

export function LoginScreen({ host, onOrigin, initialError = "" }: Props) {
	const { dark, colors } = useMobileTheme();
	const {
		background: paper,
		foreground: ink,
		muted,
		border: line,
		surface: fieldBg,
	} = colors;
	const [mode, setMode] = useState<Mode>("login");
	const [options, setOptions] = useState<LoginOptionsResponse>();
	const [account, setAccount] = useState(""),
		[password, setPassword] = useState(""),
		[code, setCode] = useState("");
	const [revealed, setRevealed] = useState(false),
		[domain, setDomain] = useState(host.origin);
	const [challenge, setChallenge] = useState<LoginResponse>(),
		[emailFactor, setEmailFactor] = useState(false);
	const [busy, setBusy] = useState(false),
		[notice, setNotice] = useState(""),
		[error, setError] = useState(initialError);
	const [cooldown, setCooldown] = useState(0),
		[query, setQuery] = useState(0);
	const alive = useRef(true),
		inFlight = useRef(false);
	const passwordField = useRef<TextInput>(null);
	const [focused, setFocused] = useState("");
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
	async function run(work: () => Promise<void>) {
		if (inFlight.current) return;
		inFlight.current = true;
		setBusy(true);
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
			if (alive.current) setBusy(false);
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
		});
	const action = (label: string, onPress: () => void, disabled = false) => (
		<Pressable
			accessibilityRole="button"
			disabled={disabled || busy}
			onPress={onPress}
			style={({ pressed }) => [
				styles.link,
				{ opacity: disabled ? 0.45 : pressed ? 0.6 : 1 },
			]}
		>
			<Text style={{ fontSize: 14, color: muted, fontWeight: "500" }}>
				{label}
			</Text>
		</Pressable>
	);
	function input(
		label: string,
		props: TextInputProps,
		accessory?: React.ReactNode,
	) {
		return (
			<View style={styles.field}>
				<Text style={[styles.label, { color: ink }]}>{label}</Text>
				<View
					style={[
						styles.inputRow,
						{
							borderColor: focused === label ? muted : line,
							backgroundColor: fieldBg,
						},
					]}
				>
					<TextInput
						{...props}
						ref={
							props.secureTextEntry !== undefined ? passwordField : undefined
						}
						accessibilityLabel={label}
						autoCapitalize="none"
						autoCorrect={false}
						editable={!busy}
						onFocus={() => setFocused(label)}
						onBlur={() => setFocused("")}
						placeholderTextColor={muted}
						selectionColor={dark ? "#e1a78c" : "#a45132"}
						underlineColorAndroid="transparent"
						style={[styles.input, { color: ink }]}
					/>
					{accessory}
				</View>
			</View>
		);
	}
	const isEmailFlow = mode === "register" || mode === "reset";
	const useCode =
		!!challenge ||
		mode === "reset" ||
		(mode === "register" && options?.emailVerificationEnabled);
	const sendEmail = challenge ? emailFactor : isEmailFlow;
	const label =
		mode === "domain"
			? "保存域名"
			: challenge
				? "验证并登录"
				: mode === "register"
					? "注册"
					: mode === "reset"
						? "重设密码"
						: "登录";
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
	return (
		<SafeAreaView style={[styles.page, { backgroundColor: paper }]}>
			<KeyboardAvoidingView
				style={styles.page}
				behavior={Platform.OS === "ios" ? "padding" : undefined}
			>
				<ScrollView
					keyboardShouldPersistTaps="handled"
					contentContainerStyle={styles.scroll}
				>
					<View style={styles.form}>
						{(mode !== "login" || challenge) && (
							<Pressable
								accessibilityRole="button"
								accessibilityLabel="返回登录"
								disabled={busy}
								onPress={() => changeMode("login")}
								style={styles.back}
							>
								<ArrowLeft size={20} color={muted} />
							</Pressable>
						)}
						{mode === "login" && !challenge ? (
							<Image
								accessible
								accessibilityLabel="DEEIX Chat"
								resizeMode="contain"
								source={require("../../assets/login-logo.png")}
								style={[styles.logo, { tintColor: ink }]}
							/>
						) : (
							<Text
								accessibilityRole="header"
								style={[styles.heading, { color: ink }]}
							>
								{mode === "domain"
									? "切换域名"
									: challenge
										? "验证身份"
										: mode === "register"
											? "注册账号"
											: "找回密码"}
							</Text>
						)}
						{mode === "domain" ? (
							input("域名", {
								value: domain,
								onChangeText: setDomain,
								keyboardType: "url",
								returnKeyType: "go",
								onSubmitEditing: submit,
								selectTextOnFocus: true,
								placeholder: DEFAULT_ORIGIN,
							})
						) : (
							<>
								{!challenge &&
									primary &&
									input(
										isEmailFlow
											? "邮箱"
											: options?.emailEnabled && options?.usernameEnabled
												? "邮箱或用户名"
												: options?.emailEnabled
													? "邮箱"
													: "用户名",
										{
											value: account,
											onChangeText: setAccount,
											keyboardType: isEmailFlow ? "email-address" : "default",
											autoComplete: isEmailFlow ? "email" : "username",
											returnKeyType: "next",
											onSubmitEditing: () => passwordField.current?.focus(),
										},
									)}
								{!challenge &&
									primary &&
									input(
										mode === "reset" ? "新密码" : "密码",
										{
											value: password,
											onChangeText: setPassword,
											secureTextEntry: !revealed,
											autoComplete: isEmailFlow
												? "new-password"
												: "current-password",
											returnKeyType: "done",
											onSubmitEditing: () => {
												if (canSubmit) void submit();
											},
										},
										<Pressable
											accessibilityRole="button"
											accessibilityLabel={revealed ? "隐藏密码" : "显示密码"}
											onPress={() => setRevealed(!revealed)}
											style={styles.eye}
										>
											{revealed ? (
												<EyeOff size={18} color={muted} />
											) : (
												<Eye size={18} color={muted} />
											)}
										</Pressable>,
									)}
								{useCode &&
									input(
										challenge && !emailFactor
											? "身份验证码或恢复码"
											: "邮箱验证码",
										{
											value: code,
											onChangeText: setCode,
											autoComplete: "one-time-code",
											keyboardType:
												challenge && !emailFactor ? "default" : "number-pad",
											returnKeyType: "done",
											onSubmitEditing: () => {
												if (canSubmit) void submit();
											},
										},
										sendEmail
											? action(
													cooldown ? cooldown + " 秒" : "发送验证码",
													sendCode,
													cooldown > 0 || (!challenge && !account.trim()),
												)
											: undefined,
									)}
								{challenge?.verificationMethods?.includes("two_factor") &&
									challenge.verificationMethods.includes("email") &&
									action(emailFactor ? "使用验证器" : "使用邮箱验证", () => {
										setEmailFactor(!emailFactor);
										setCode("");
										setError("");
									})}
							</>
						)}
						{error ? (
							<Text
								accessibilityRole="alert"
								style={[
									styles.feedback,
									{ color: dark ? "#f6a08a" : "#a53d31" },
								]}
							>
								{error}
							</Text>
						) : null}
						{notice ? (
							<Text style={[styles.feedback, { color: muted }]}>{notice}</Text>
						) : null}
						{primary && (
							<Pressable
								accessibilityRole="button"
								accessibilityLabel={label}
								disabled={!canSubmit || busy}
								onPress={submit}
								style={({ pressed }) => [
									styles.primary,
									{
										backgroundColor: ink,
										opacity: !canSubmit ? 0.45 : pressed ? 0.8 : 1,
									},
								]}
							>
								{busy ? (
									<ActivityIndicator color={paper} />
								) : (
									<Text style={[styles.primaryText, { color: paper }]}>
										{label}
									</Text>
								)}
							</Pressable>
						)}
						{mode === "domain" &&
							domain !== DEFAULT_ORIGIN &&
							action("恢复默认域名", () => setDomain(DEFAULT_ORIGIN))}
						{mode === "login" && !challenge && (
							<View style={styles.secondary}>
								{options?.emailRegistrationEnabled &&
									action("注册账号", () => {
										if (options.turnstileRegistrationEnabled)
											void Linking.openURL(host.origin + "/login");
										else changeMode("register");
									})}
								{options?.passwordResetEnabled &&
									action("忘记密码", () => changeMode("reset"))}
							</View>
						)}
						{mode !== "domain" &&
							!challenge &&
							options?.providerAuthBridge?.enabled &&
							options.providers
								.filter((p) =>
									mode === "register" ? p.registrationEnabled : p.loginEnabled,
								)
								.map((provider) => (
									<Pressable
										key={provider.publicID}
										accessibilityRole="button"
										disabled={busy}
										onPress={() =>
											run(async () =>
												accept(
													await providerLogin(
														host,
														provider.slug,
														mode === "register" ? "register" : "login",
													),
												),
											)
										}
										style={[styles.provider, { borderColor: line }]}
									>
										<Text style={{ fontSize: 15, color: ink }}>
											{"使用 " +
												provider.name +
												(mode === "register" ? " 注册" : " 登录")}
										</Text>
									</Pressable>
								))}
						{error &&
							(!options || initialError) &&
							mode === "login" &&
							!challenge &&
							action("重新连接", () => {
								void run(async () => {
									await host.refresh();
									setQuery((v) => v + 1);
								});
							})}
					</View>
				</ScrollView>
				{mode !== "domain" && (
					<View style={styles.bottom}>
						{action("切换域名", () => changeMode("domain"))}
					</View>
				)}
			</KeyboardAvoidingView>
		</SafeAreaView>
	);
}

const styles = StyleSheet.create({
	page: { flex: 1 },
	scroll: {
		flexGrow: 1,
		justifyContent: "center",
		alignItems: "center",
		padding: 26,
		paddingVertical: 36,
	},
	form: { width: "100%", maxWidth: 350 },
	logo: { width: 120, height: 38, alignSelf: "center", marginBottom: 33 },
	heading: { fontSize: 23, fontWeight: "600", marginBottom: 22 },
	back: { height: 44, width: 44, justifyContent: "center", marginBottom: 10 },
	field: { marginBottom: 16 },
	label: { fontSize: 14, fontWeight: "500", marginBottom: 7 },
	inputRow: {
		borderWidth: 1,
		borderRadius: 11,
		flexDirection: "row",
		alignItems: "center",
		minHeight: 48,
	},
	input: {
		flex: 1,
		minWidth: 0,
		paddingHorizontal: 13,
		paddingVertical: 10,
		fontSize: 16,
		includeFontPadding: false,
	},
	eye: {
		width: 44,
		height: 44,
		alignItems: "center",
		justifyContent: "center",
	},
	primary: {
		minHeight: 48,
		borderRadius: 11,
		alignItems: "center",
		justifyContent: "center",
		marginTop: 5,
	},
	primaryText: { fontSize: 16, fontWeight: "600" },
	secondary: { flexDirection: "row", justifyContent: "space-between" },
	provider: {
		minHeight: 44,
		borderRadius: 10,
		borderWidth: 1,
		alignItems: "center",
		justifyContent: "center",
		marginTop: 8,
	},
	link: { minHeight: 44, justifyContent: "center", paddingHorizontal: 6 },
	bottom: { alignItems: "flex-end", paddingRight: 17, paddingBottom: 3 },
	feedback: { fontSize: 14, lineHeight: 20, marginBottom: 8 },
});
