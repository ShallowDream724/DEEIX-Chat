import React, {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import {
	ActivityIndicator,
	Alert,
	BackHandler,
	Linking,
	Platform,
	StatusBar,
	StyleSheet,
	View,
} from "react-native";
import {
	SafeAreaProvider,
	initialWindowMetrics,
} from "react-native-safe-area-context";
import { ChatScreen } from "./src/chat/ui/chat-screen";
import { WindowKeyboardInsetActive } from "./src/system/window-keyboard";
import { AnnouncementHost } from "./src/announcements/announcement-host";
import { LoginScreen } from "./src/session/LoginScreen";
import { needsOnboarding, OnboardingScreen } from "./src/session/OnboardingScreen";
import {
	DEFAULT_ORIGIN,
	loadOrigin,
	saveOrigin,
	SessionHost,
} from "./src/session/host";
import { NativeResourceScreen } from "./src/workspace/NativeResourceScreen";
import { NativeWorkspaceScreen } from "./src/workspace/workspace-sections";
import { resolveNativeWorkspaceRoute, type NativeSectionRoute, type NativeWorkspaceRoute } from "./src/workspace/workspaceRoutes";
import {
	clearMobileSessionCache,
	clearOtherMobileSessionCaches,
} from "./src/workspace/session-cache";
import { MobileThemeProvider, useMobileTheme } from "./src/theme/mobile-theme";
import { AndroidSystemBars } from "./src/system/android-system-bars";
import { checkoutReturnAttempt, loadCheckoutAttempt } from "./src/settings/mobile-checkout";
import type { ConversationProjectResponse } from "@deeix/api-contract";

function Spinner() {
	const { colors } = useMobileTheme();
	return (
		<View style={styles.loading}>
			<ActivityIndicator
				accessibilityLabel="正在连接"
				color={colors.muted}
			/>
		</View>
	);
}

type ChatTarget =
	| { kind: "conversation"; id: string; project?: ConversationProjectResponse }
	| { kind: "project"; project: ConversationProjectResponse };

function AuthenticatedApp({ host }: { host: SessionHost }) {
	const sessionID = host.sessionID;
	useEffect(() => {
		clearOtherMobileSessionCaches(sessionID);
		return () => clearMobileSessionCache(sessionID);
	}, [sessionID]);
	const [workspace, setWorkspace] = useState<NativeWorkspaceRoute | null>(null);
	const currentWorkspace = useRef(workspace);
	currentWorkspace.current = workspace;
	useEffect(() => {
		const listener = BackHandler.addEventListener("hardwareBackPress", () => {
			if (!currentWorkspace.current) return false;
			setWorkspace(null);
			return true;
		});
		return () => listener.remove();
	}, []);
	const [chatTarget, setChatTarget] = useState<ChatTarget>();
	useEffect(() => {
		let disposed = false;
		const restoreCheckout = async (url: string | null) => {
			const attempt = url && checkoutReturnAttempt(url);
			if (!attempt) return;
			const saved = await loadCheckoutAttempt(host);
			if (disposed || host.sessionID !== sessionID || saved?.id !== attempt) return;
				setWorkspace({ area: "settings", section: "subscription" });
		};
		void Linking.getInitialURL().then(restoreCheckout).catch(() => {});
		const listener = Linking.addEventListener("url", ({ url }) => void restoreCheckout(url).catch(() => {}));
		return () => {
			disposed = true;
			listener.remove();
		};
	}, [host, sessionID]);
	const openWorkspace = useCallback((path: string) => {
		const route = resolveNativeWorkspaceRoute(path);
		if (!route) return;
		setChatTarget(undefined);
		setWorkspace(route);
	}, []);
	const openSection = useCallback((route: NativeSectionRoute) => {
		setWorkspace(route);
	}, []);
	const back = useCallback(() => {
		setWorkspace(null);
	}, []);
	const openConversation = useCallback((id: string, project?: ConversationProjectResponse) => {
		setChatTarget({ kind: "conversation", id, project });
		setWorkspace(null);
	}, []);
	const openProjectChat = useCallback((project: ConversationProjectResponse) => {
		setChatTarget({ kind: "project", project: { ...project } });
		setWorkspace(null);
	}, []);
	const signOut = useCallback(() => {
		void host
			.logout()
			.catch(() => Alert.alert("退出登录", "无法清除设备中的会话，请重试"));
	}, [host]);
	if (needsOnboarding(host.user)) return <OnboardingScreen session={host} onSignOut={signOut} />;
	const panel = workspace && ("section" in workspace
		? <NativeWorkspaceScreen route={workspace} session={host} onSection={openSection} />
		: <NativeResourceScreen route={workspace} session={host} onBack={back}
			onConversation={openConversation} onNewConversation={openProjectChat} />);
	return <AnnouncementHost session={host}>
		<ChatScreen session={host} active={!workspace} workspacePanel={panel} onReturnToChat={back}
			initialConversationId={chatTarget?.kind === "conversation" ? chatTarget.id : undefined}
			initialConversationProject={chatTarget?.kind === "conversation" ? chatTarget.project : undefined}
			initialProject={chatTarget?.kind === "project" ? chatTarget.project : undefined}
			onWorkspace={openWorkspace} onLogout={signOut} />
	</AnnouncementHost>;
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
			<AndroidSystemBars
				dark={dark}
				backgroundColor={colors.background}
				onKeyboardInset={setKeyboardInset}
			/>
			<View style={[styles.full, { marginBottom: keyboardInset }]}>
				<WindowKeyboardInsetActive.Provider value={keyboardInset > 0}>
					{children}
				</WindowKeyboardInsetActive.Provider>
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
				<ApplicationWindow>
					<Spinner />
				</ApplicationWindow>
			)}
		</SafeAreaProvider>
	);
}

const styles = StyleSheet.create({
	full: { flex: 1 },
	loading: { flex: 1, alignItems: "center", justifyContent: "center" },
});
