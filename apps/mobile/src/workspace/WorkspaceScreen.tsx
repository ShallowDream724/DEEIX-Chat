import { randomUUID } from "expo-crypto";
import { ArrowLeft, MessageSquare, X } from "lucide-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, BackHandler, Linking, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { ShouldStartLoadRequest, WebViewNavigation } from "react-native-webview/lib/WebViewTypes";
import { IconButton, TextButton } from "../chat/ui/controls";
import { useChatTheme } from "../chat/ui/theme";
import { readWorkspaceMessage, workspaceReply, workspaceScript } from "./workspaceBridge";
import { WorkspaceDownload } from "./workspaceDownload";
import { buildWorkspaceURL, httpOrigin, workspaceRouteDetails } from "./workspaceRoutes";

type Credentials = { accessToken: string; sessionID: string };

export type WorkspaceScreenProps = Credentials & {
  origin: string;
  path: string;
  onRefresh: (rejectedAccessToken?: string) => Promise<Credentials | null>;
  onClose: () => void;
  onOpenConversation: (id: string) => void;
  onSignOut: () => void;
};

const originWhitelist = ["*"];
const sessionWaitMs = 25_000;

function openExternal(url: string): void {
  if (!httpOrigin(url) && !/^(?:mailto|tel):[^\u0000-\u0020]+$/i.test(url)) return;
  void Linking.openURL(url).catch(() => Alert.alert("无法打开链接"));
}

export function WorkspaceScreen(props: WorkspaceScreenProps) {
  const { colors } = useChatTheme();
  const origin = httpOrigin(props.origin);
  const initialURL = buildWorkspaceURL(props.origin, props.path);
  const [attempt, setAttempt] = useState(0);
  if (!origin || !initialURL) {
    return (
      <SafeAreaView style={[styles.center, { backgroundColor: colors.background }]}>
        <Text style={{ color: colors.foreground }}>无法打开工作区地址</Text>
        <TextButton colors={colors} label="返回" onPress={props.onClose} />
      </SafeAreaView>
    );
  }
  return (
    <WorkspacePage
      {...props}
      key={JSON.stringify([initialURL, props.sessionID, attempt])}
      origin={origin}
      initialURL={initialURL}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  );
}

function WorkspacePage({
  origin, initialURL, accessToken, sessionID, onRefresh, onClose, onOpenConversation, onSignOut, onRetry,
}: WorkspaceScreenProps & { initialURL: string; onRetry: () => void }) {
  const { colors, updatePreferences } = useChatTheme();
  const webView = useRef<WebView>(null);
  const [channel] = useState(randomUUID);
  const [canGoBack, setCanGoBack] = useState(false);
  const [activeURL, setActiveURL] = useState(initialURL);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(true);
  const page = useRef<string | null>(null);
  const lastDelivery = useRef<{ page: string; accessToken: string } | null>(null);
  const authorization = useRef<{ url: string; expiresAt: number; started: boolean; external: boolean } | null>(null);
  const activeDownload = useRef<WorkspaceDownload | null>(null);
  const source = useMemo(() => ({ uri: initialURL }), [initialURL]);
  const script = useMemo(() => workspaceScript(origin, channel, sessionID), [origin, channel, sessionID]);
  const activeOrigin = httpOrigin(activeURL);
  const { title, conversationID } = activeOrigin && activeOrigin !== origin
    ? { title: activeOrigin, conversationID: null }
    : workspaceRouteDetails(activeOrigin ? activeURL : initialURL);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeDownload.current?.discard();
    };
  }, []);

  useEffect(() => {
    if (ready || error) return;
    const timeout = setTimeout(() => setError("工作区连接超时，请重试。"), sessionWaitMs);
    return () => clearTimeout(timeout);
  }, [ready, error]);

  function goBack(): void {
    if (canGoBack && webView.current) webView.current.goBack();
    else onClose();
  }

  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      goBack();
      return true;
    });
    return () => listener.remove();
  }, [canGoBack, onClose]);

  function navigate(request: ShouldStartLoadRequest): boolean {
    const { url } = request;
    const targetOrigin = httpOrigin(url);
    if (request.isTopFrame === false) {
      return targetOrigin !== null || url === "about:blank" || /^(?:data|blob):/.test(url);
    }
    const flow = authorization.current;
    if (flow && Date.now() <= flow.expiresAt && targetOrigin?.startsWith("https://")) {
      if (url === flow.url || (flow.started && targetOrigin !== origin)) {
        flow.started = true;
        flow.external ||= targetOrigin !== origin;
        return true;
      }
    }
    if (targetOrigin === origin) {
      if (flow?.external) authorization.current = null;
      return true;
    }
    openExternal(url);
    return false;
  }

  function updateNavigation(event: WebViewNavigation): void {
    setCanGoBack(event.canGoBack);
    if (httpOrigin(event.url) !== origin) page.current = null;
    setActiveURL(event.url);
  }

  function openWindow(url: string): void {
    if (httpOrigin(url) === origin) {
      webView.current?.injectJavaScript(`if (location.origin === ${JSON.stringify(origin)}) location.assign(${JSON.stringify(url)}); true;`);
    } else {
      openExternal(url);
    }
  }

  async function receive({ nativeEvent }: WebViewMessageEvent): Promise<void> {
    if (httpOrigin(nativeEvent.url) !== origin) return;
    const message = readWorkspaceMessage(nativeEvent.data, channel);
    if (!message || !mounted.current) return;
    if (message.type === "visit") {
      if (httpOrigin(message.href) !== origin) return;
      if (page.current !== message.page) {
        activeDownload.current?.discard();
        activeDownload.current = null;
        page.current = message.page;
      }
      setActiveURL(message.href);
      return;
    }
    if (message.page !== page.current) return;
    if (message.type === "theme") {
      updatePreferences({ mode: message.theme, preset: message.preset });
      return;
    }
    if (message.type === "sign-out") {
      onSignOut();
      return;
    }

    const { id } = message;
    const isCurrent = () => mounted.current && page.current === message.page;
    const reply = (result: object) => {
      if (isCurrent()) webView.current?.injectJavaScript(workspaceReply(origin, channel, message.page, id, result));
    };

    if (message.type === "session") {
      const previous = lastDelivery.current;
      try {
        const credentials = previous?.page !== message.page && accessToken
          ? { accessToken, sessionID }
          : await onRefresh(previous?.page === message.page ? previous.accessToken : undefined);
        if (!isCurrent()) return;
        if (credentials?.accessToken && credentials.sessionID === sessionID) {
          lastDelivery.current = { page: message.page, accessToken: credentials.accessToken };
          reply({ status: 200, data: { accessToken: credentials.accessToken, sessionID: credentials.sessionID } });
          setError("");
          setReady(true);
        } else {
          reply({ status: 401 });
          setError("登录已失效，请返回后重新登录。");
        }
      } catch {
        if (!isCurrent()) return;
        reply({ status: 503 });
        setError("暂时无法连接服务，请重试。");
      }
      return;
    }
    if (message.type === "authorize") {
      const allowed = httpOrigin(message.url)?.startsWith("https://") === true;
      if (allowed) {
        authorization.current = { url: new URL(message.url).href, expiresAt: Date.now() + 10 * 60_000, started: false, external: false };
      }
      reply({ ok: allowed });
      return;
    }

    function failDownload(message: string): void {
      activeDownload.current?.discard();
      activeDownload.current = null;
      reply({ ok: false });
      Alert.alert("无法下载文件", message);
    }

    try {
      switch (message.type) {
        case "download-start":
          activeDownload.current?.discard();
          activeDownload.current = new WorkspaceDownload(sessionID, message.name, message.mimeType, message.size);
          reply({ ok: true });
          break;
        case "download-chunk":
          if (!activeDownload.current) throw new Error("请重新下载文件。");
          activeDownload.current.write(message.offset, message.data);
          reply({ ok: true });
          break;
        case "download-end": {
          const download = activeDownload.current;
          if (!download) throw new Error("请重新下载文件。");
          activeDownload.current = null;
          reply({ ok: true });
          try {
            await download.share();
          } catch (error) {
            download.discard();
            if (isCurrent()) Alert.alert("无法打开文件", error instanceof Error ? error.message : undefined);
          }
          break;
        }
        case "download-failed":
          failDownload("请稍后重试。");
          break;
      }
    } catch (error) {
      failDownload(error instanceof Error ? error.message : "请稍后重试。");
    }
  }

  const pageFailed = () => setError("无法加载工作区，请重试。");

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: colors.background }]}>
      <View style={[styles.toolbar, { borderBottomColor: colors.border }]}>
        <IconButton colors={colors} icon={ArrowLeft} label="返回" onPress={goBack} />
        <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header" numberOfLines={1}>
          {title}
        </Text>
        {conversationID && (
          <IconButton
            colors={colors}
            icon={MessageSquare}
            label="在原生聊天中打开此对话"
            onPress={() => onOpenConversation(conversationID)}
          />
        )}
        {canGoBack && <IconButton colors={colors} icon={X} label="关闭工作区" onPress={onClose} />}
      </View>
      <View style={styles.screen}>
        <WebView
          ref={webView}
          source={source}
          style={[styles.screen, { backgroundColor: colors.surface }]}
          originWhitelist={originWhitelist}
          onShouldStartLoadWithRequest={navigate}
          injectedJavaScriptBeforeContentLoaded={script}
          injectedJavaScriptBeforeContentLoadedForMainFrameOnly
          injectedJavaScript={script}
          injectedJavaScriptForMainFrameOnly
          onMessage={(event) => void receive(event)}
          onNavigationStateChange={updateNavigation}
          onOpenWindow={(event) => openWindow(event.nativeEvent.targetUrl)}
          onError={pageFailed}
          onRenderProcessGone={pageFailed}
          onContentProcessDidTerminate={pageFailed}
          onFileDownload={(event) => openExternal(event.nativeEvent.downloadUrl)}
          cacheEnabled={false}
          saveFormDataDisabled
          sharedCookiesEnabled={false}
          thirdPartyCookiesEnabled={false}
          allowFileAccess={false}
          allowUniversalAccessFromFileURLs={false}
          mixedContentMode="never"
          setSupportMultipleWindows
        />
        {(!ready || error) && (
          <View style={[styles.center, styles.cover, { backgroundColor: colors.background }]}>
            {error ? (
              <>
                <Text accessibilityRole="alert" style={[styles.error, { color: colors.foreground }]}>{error}</Text>
                <TextButton colors={colors} label="重试" onPress={onRetry} />
              </>
            ) : <ActivityIndicator accessibilityLabel="正在打开工作区" color={colors.accent} />}
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  toolbar: {
    alignItems: "center",
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    minHeight: 48,
    paddingHorizontal: 4,
  },
  title: { flex: 1, fontSize: 15, fontWeight: "600" },
  center: { alignItems: "center", flex: 1, gap: 12, justifyContent: "center", paddingHorizontal: 24 },
  cover: { ...StyleSheet.absoluteFill },
  error: { textAlign: "center" },
});
