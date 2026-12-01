import React, {
	useCallback,
	useEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import {
	ActivityIndicator,
	Alert,
	Platform,
	StatusBar,
	StyleSheet,
	useColorScheme,
	View,
} from "react-native";
import {
	SafeAreaProvider,
	initialWindowMetrics,
} from "react-native-safe-area-context";
import { ChatScreen } from "./src/chat/ui/chat-screen";
import { LoginScreen } from "./src/session/LoginScreen";
import {
	DEFAULT_ORIGIN,
	loadOrigin,
	saveOrigin,
	SessionHost,
} from "./src/session/host";
import { WorkspaceScreen } from "./src/workspace/WorkspaceScreen";
import {
	clearMobileSessionCache,
	clearOtherMobileSessionCaches,
} from "./src/workspace/session-cache";
import { MobileThemeProvider, useMobileTheme } from "./src/theme/mobile-theme";
import { AndroidSystemBars } from "./src/system/android-system-bars";
import type { AuthUserResponse } from "@deeix/api-contract";

function needsSetup(user: AuthUserResponse) {
	return (
		user.mustResetPassword ||
		user.initialSecurityRequired ||
		user.initialUsernameRequired
	);
}

function Spinner() {
	const dark = useColorScheme() === "dark";
	return (
		<View
			style={[
				styles.loading,
				{ backgroundColor: dark ? "#242420" : "#faf9f6" },
			]}
		>
			<ActivityIndicator
				accessibilityLabel="正在连接"
				color={dark ? "#d4cec1" : "#6c6659"}
			/>
		</View>
	);
}

function AuthenticatedApp({ host }: { host: SessionHost }) {
	const sessionID = host.sessionID;
	useEffect(() => {
		clearOtherMobileSessionCaches(sessionID);
		return () => clearMobileSessionCache(sessionID);
	}, [sessionID]);
	const [workspace, setWorkspace] = useState<string | null>(() =>
		needsSetup(host.user) ? "/chat" : null,
	);
	const [conversation, setConversation] = useState<string>();
	const openWorkspace = useCallback((path: string) => {
		setConversation(undefined);
		setWorkspace(path);
	}, []);
	const leaveWorkspace = useCallback(
		async (id?: string) => {
			if (needsSetup(host.user)) {
				try {
					if (needsSetup(await host.reloadUser())) {
						Alert.alert("完成账号设置", "完成当前设置即可开始对话");
						return;
					}
				} catch {
					Alert.alert("暂时无法读取账号信息", "请检查网络后重试");
					return;
				}
			}
			setConversation(id);
			setWorkspace(null);
		},
		[host],
	);
	const openConversation = useCallback(
		(id: string) => {
			void leaveWorkspace(id);
		},
		[leaveWorkspace],
	);
	const signOut = useCallback(() => {
		void host
			.logout()
			.catch(() => Alert.alert("退出登录", "无法清除设备中的会话，请重试"));
	}, [host]);
	const close = useCallback(() => {
		void leaveWorkspace();
	}, [leaveWorkspace]);
	return (
		<View style={styles.full}>
			<View
				style={workspace ? styles.inactive : styles.full}
				importantForAccessibility={workspace ? "no-hide-descendants" : "auto"}
			>
				<ChatScreen
					session={host}
						active={workspace === null}
					initialConversationId={conversation}
					onWorkspace={openWorkspace}
					onLogout={signOut}
				/>
			</View>
			{workspace !== null && (
				<WorkspaceScreen
					origin={host.origin}
					path={workspace}
					accessToken={host.accessToken}
					sessionID={host.sessionID}
					onRefresh={host.refresh}
					onClose={close}
					onSignOut={signOut}
					onOpenConversation={openConversation}
				/>
			)}
		</View>
	);
}

function ApplicationWindow({ children }: { children: React.ReactNode }) {
	const { dark, colors } = useMobileTheme();
	const [keyboardInset, setKeyboardInset] = useState(0);
	return (
		<View
			collapsable={false}
			style={[styles.full, { backgroundColor: colors.background }]}
		>
			{Platform.OS === "ios" && (
				<StatusBar barStyle={dark ? "light-content" : "dark-content"} />
			)}
			<AndroidSystemBars dark={dark} onKeyboardInset={setKeyboardInset} />
			<View style={[styles.full, { marginBottom: keyboardInset }]}>
				{children}
			</View>
		</View>
	);
}

function Server({
	origin,
	changeOrigin,
}: {
	origin: string;
	changeOrigin: (next: string) => Promise<void>;
}) {
	const host = useMemo(() => new SessionHost(origin), [origin]);
	const [restoring, setRestoring] = useState(true);
	const [error, setError] = useState("");
	useSyncExternalStore(host.subscribe, host.snapshot, host.snapshot);
	useEffect(() => {
		let current = true;
		host
			.refresh()
			.catch(() => {
				if (current) setError("暂时无法恢复会话，请检查网络后重试");
			})
			.finally(() => {
				if (current) setRestoring(false);
			});
		return () => {
			current = false;
		};
	}, [host]);
	return (
		<MobileThemeProvider session={host.accessToken ? host : null}>
			<ApplicationWindow>
				{restoring ? (
					<Spinner />
				) : host.accessToken ? (
					<AuthenticatedApp key={host.sessionID} host={host} />
				) : (
					<LoginScreen
						host={host}
						onOrigin={changeOrigin}
						initialError={error}
					/>
				)}
			</ApplicationWindow>
		</MobileThemeProvider>
	);
}

export default function App() {
	const [origin, setOrigin] = useState<string>();
	useEffect(() => {
		let current = true;
		loadOrigin()
			.catch(() => DEFAULT_ORIGIN)
			.then((next) => {
				if (current) setOrigin(next);
			});
		return () => {
			current = false;
		};
	}, []);
	const changeOrigin = useCallback(async (next: string) => {
		await saveOrigin(next);
		setOrigin(next);
	}, []);
	return (
		<SafeAreaProvider initialMetrics={initialWindowMetrics}>
			{origin ? (
				<Server key={origin} origin={origin} changeOrigin={changeOrigin} />
			) : (
				<Spinner />
			)}
		</SafeAreaProvider>
	);
}

const styles = StyleSheet.create({
	full: { flex: 1 },
	inactive: { display: "none" },
	loading: { flex: 1, alignItems: "center", justifyContent: "center" },
});
