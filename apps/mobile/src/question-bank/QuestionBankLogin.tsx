import { randomUUID } from 'expo-crypto';
import { X } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { IconButton, TextButton } from '../chat/ui/controls';
import { AndroidSystemBars } from '../system/android-system-bars';
import { useMobileTheme } from '../theme/mobile-theme';
import { questionBankLoginURL } from './binding';

// The cloud page stores its session with uni-app storage: {"type":"object","data":{token,…}}.
const tokenKey = 'archive-book_login_tokenInfo';
const messageType = 'deeix-question-bank-login';
const bootstrapURL = 'https://yun.139.com/';
const loadError = '无法打开移动云盘登录页，请检查网络后重试。';
// Modern Android bridges report only the sender origin; older ones report the page URL.
const cloudOrigin = /^https:\/\/yun\.139\.com(?:[/?#]|$)/;
const onLoginPath = "location.protocol === 'https:' && location.hostname === 'yun.139.com' && " +
  "(location.pathname === '/archive-book-h5' || location.pathname.indexOf('/archive-book-h5/') === 0)";

// A blank same-origin document drops any session an earlier login left in the WebView
// before the cloud page loads, so an expired token or another DEEIX account's cloud
// account is never handed back. Every token seen afterwards came from this sign-in.
// If storage cannot be cleared, the sheet reports failure instead of opening the page.
function freshSession(attempt: string) {
  return { baseUrl: bootstrapURL, html: `<!doctype html><meta name="viewport" content="width=device-width"><script>
try {
  localStorage.removeItem(${JSON.stringify(tokenKey)});
  if (localStorage.getItem(${JSON.stringify(tokenKey)}) !== null) throw new Error('stale');
  location.replace(${JSON.stringify(questionBankLoginURL)});
} catch (error) {
  var report = setInterval(function () {
    var bridge = window.ReactNativeWebView;
    if (!bridge || typeof bridge.postMessage !== 'function') return;
    clearInterval(report);
    bridge.postMessage(JSON.stringify({ type: ${JSON.stringify(messageType)}, attempt: ${JSON.stringify(attempt)}, failed: true }));
  }, 100);
}
</script>` };
}

// Runs only in the top frame. The attempt value never reaches the page's own scripts,
// so a message carrying it was posted by this watcher rather than by an embedded frame.
function loginWatcher(attempt: string) {
  return `(function () {
  if (!(${onLoginPath})) return;
  if (window.__deeixQuestionBankLogin) return;
  var key = ${JSON.stringify(tokenKey)};
  window.__deeixQuestionBankLogin = setInterval(function () {
    try {
      var bridge = window.ReactNativeWebView, raw = localStorage.getItem(key);
      if (!bridge || typeof bridge.postMessage !== 'function' || !raw) return;
      var stored = JSON.parse(raw);
      var info = stored && stored.data && typeof stored.data === 'object' ? stored.data : stored;
      if (!info || typeof info.token !== 'string' || !info.token) return;
      bridge.postMessage(JSON.stringify({ type: ${JSON.stringify(messageType)}, attempt: ${JSON.stringify(attempt)}, token: info.token }));
      clearInterval(window.__deeixQuestionBankLogin);
    } catch (error) { return; }
    // DEEIX keeps the only copy in secure storage; the WebView does not stay signed in.
    try { localStorage.removeItem(key); } catch (error) {}
  }, 300);
})();
true;`;
}

export function QuestionBankLogin({ onToken, onCancel }: { onToken: (token: string) => void; onCancel: () => void }) {
  const { colors, dark } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const page = useRef<WebView>(null);
  const finished = useRef(false);
  const [attempt] = useState(randomUUID);
  const [script] = useState(() => loginWatcher(attempt));
  const [source] = useState(() => freshSession(attempt));
  const [canGoBack, setCanGoBack] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [keyboardInset, setKeyboardInset] = useState(0);

  function cancel() {
    // Close before a queued message can still bind the account the user walked away from.
    finished.current = true;
    onCancel();
  }

  function receive({ nativeEvent }: WebViewMessageEvent) {
    if (finished.current || !cloudOrigin.test(nativeEvent.url)) return;
    let message: unknown;
    try { message = JSON.parse(nativeEvent.data); } catch { return; }
    const { type, token, failed: blocked, attempt: sender } = message && typeof message === 'object' ? message as Record<string, unknown> : {};
    if (type !== messageType || sender !== attempt) return;
    if (blocked === true) { setError(loadError); return; }
    if (typeof token !== 'string' || !token) return;
    finished.current = true;
    onToken(token);
  }

  function retry() {
    setCanGoBack(false);
    setReady(false);
    setError('');
    setReload((value) => value + 1);
  }

  function allowNavigation(url: string) {
    if (url === 'about:blank' || cloudOrigin.test(url)) return true;
    setError('登录页尝试离开移动云盘，已停止打开。');
    return false;
  }

  return <Modal visible animationType="slide" statusBarTranslucent navigationBarTranslucent
    onRequestClose={() => { if (canGoBack && !error) page.current?.goBack(); else cancel(); }}>
    <View style={[styles.screen, {
      backgroundColor: colors.background, paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right,
      // The reported keyboard height already excludes the navigation bar.
      paddingBottom: insets.bottom + keyboardInset,
    }]}>
      <AndroidSystemBars dark={dark} backgroundColor={colors.background} onKeyboardInset={setKeyboardInset} />
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.heading}>
          <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: colors.foreground }]}>登录移动云盘</Text>
          <Text numberOfLines={1} style={[styles.caption, { color: colors.muted }]}>验证码由移动云盘发送，登录后回到当前题目</Text>
        </View>
        <IconButton icon={X} colors={colors} label="取消登录" onPress={cancel} />
      </View>
      {error ? <View style={styles.failure}>
        <Text accessibilityRole="alert" style={[styles.caption, { color: colors.danger }]}>{error}</Text>
        <TextButton label="重试" colors={colors} primary onPress={retry} />
      </View> : <View style={styles.screen}>
        <WebView key={reload} ref={page} source={source} style={{ backgroundColor: colors.background }}
          injectedJavaScriptBeforeContentLoaded={script} injectedJavaScript={script} onMessage={receive}
          javaScriptEnabled domStorageEnabled mixedContentMode="never" setSupportMultipleWindows={false}
          javaScriptCanOpenWindowsAutomatically={false} allowFileAccess={false}
          // Handle every scheme here instead of letting RN open nonmatching URLs externally.
          originWhitelist={['*']} onShouldStartLoadWithRequest={({ url }) => allowNavigation(url)}
          onNavigationStateChange={(state) => {
            if (allowNavigation(state.url)) setCanGoBack(state.canGoBack);
            else page.current?.stopLoading();
          }}
          onLoadEnd={({ nativeEvent }) => { if (cloudOrigin.test(nativeEvent.url) && nativeEvent.url !== bootstrapURL) setReady(true); }}
          onError={() => setError(loadError)} onHttpError={() => setError(loadError)} onRenderProcessGone={() => setError(loadError)} />
        {ready ? null : <View pointerEvents="none" style={[styles.loading, { backgroundColor: colors.background }]}>
          <ActivityIndicator accessibilityLabel="正在打开移动云盘登录页" color={colors.muted} />
        </View>}
      </View>}
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { minHeight: 56, paddingLeft: 16, paddingRight: 4, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', gap: 8 },
  heading: { flex: 1, gap: 1 },
  title: { fontSize: 16, lineHeight: 22, fontWeight: '600' },
  caption: { fontSize: 13, lineHeight: 19 },
  failure: { padding: 18, gap: 12, alignItems: 'flex-start' },
  loading: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
});
