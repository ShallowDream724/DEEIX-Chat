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

type Workspace = { route: NativeWorkspaceRoute; fromIndex?: boolean };
type ChatTarget =
	| { kind: "conversation"; id: string; project: ConversationProjectResponse }
	| { kind: "project"; project: ConversationProjectResponse };

function AuthenticatedApp({ host }: { host: SessionHost }) {
	const sessionID = host.sessionID;
	useEffect(() => {
		clearOtherMobileSessionCaches(sessionID);
		return () => clearMobileSessionCache(sessionID);
	}, [sessionID]);
	const [workspace, setWorkspace] = useState<Workspace | null>(null);
	const [chatTarget, setChatTarget] = useState<ChatTarget>();
	useEffect(() => {
		let disposed = false;
		const restoreCheckout = async (url: string | null) => {
			const attempt = url && checkoutReturnAttempt(url);
			if (!attempt) return;
			const saved = await loadCheckoutAttempt(host);
			if (disposed || host.sessionID !== sessionID || saved?.id !== attempt) return;
			setWorkspace((current) => current?.route.area === "settings" && current.route.section === "subscription"
				? current : { route: { area: "settings", section: "subscription" } });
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
		setWorkspace({ route });
	}, []);
	const openSection = useCallback((route: NativeSectionRoute) => {
		setWorkspace({ route, fromIndex: true });
	}, []);
	const back = useCallback(() => {
		setWorkspace((current) => current?.fromIndex && "section" in current.route
			? { route: { area: current.route.area, section: null } }
			: null);
	}, []);
	const openConversation = useCallback((id: string, project: ConversationProjectResponse) => {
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
	return (
		<View style={styles.full}>
			<View
				style={workspace ? styles.inactive : styles.full}
				importantForAccessibility={workspace ? "no-hide-descendants" : "auto"}
				accessibilityElementsHidden={workspace !== null}
			>
				<ChatScreen
					session={host}
					active={workspace === null}
					initialConversationId={chatTarget?.kind === "conversation" ? chatTarget.id : undefined}
					initialConversationProject={chatTarget?.kind === "conversation" ? chatTarget.project : undefined}
					initialProject={chatTarget?.kind === "project" ? chatTarget.project : undefined}
					onWorkspace={openWorkspace}
					onLogout={signOut}
				/>
			</View>
			{workspace && "section" in workspace.route && (
				<NativeWorkspaceScreen route={workspace.route} session={host} onBack={back} onSection={openSection} />
			)}
			{workspace && !("section" in workspace.route) && (
				<NativeResourceScreen
					route={workspace.route}
					session={host}
					onBack={back}
					onConversation={openConversation}
					onNewConversation={openProjectChat}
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
			<AndroidSystemBars
				dark={dark}
				backgroundColor={colors.background}
				onKeyboardInset={setKeyboardInset}
			/>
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
				<ApplicationWindow>
					<Spinner />
				</ApplicationWindow>
			)}
		</SafeAreaProvider>
	);
}

const styles = StyleSheet.create({
	full: { flex: 1 },
	inactive: { display: "none" },
	loading: { flex: 1, alignItems: "center", justifyContent: "center" },
});
