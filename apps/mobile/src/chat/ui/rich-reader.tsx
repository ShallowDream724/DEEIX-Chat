import { File, Paths } from 'expo-file-system';
import { ExternalLink, X } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { AndroidSystemBars } from '../../system/android-system-bars';
import { IconButton } from './controls';
import { readerDocument, type ReaderAssets } from './rich-reader-document';
import type { ChatTheme } from './theme';

const readerAssets = () => require('./rich-reader.generated.js') as ReaderAssets;

export function RichReader({ content, colors, dark, onClose, onOpenWeb }: { content: string; colors: ChatTheme; dark: boolean; onClose: () => void; onOpenWeb?: () => void }) {
  const insets = useSafeAreaInsets();
  const document = useMemo(() => readerDocument(content, dark, colors, readerAssets()), [content, dark, colors]);
  const [uri, setURI] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const file = new File(Paths.cache, `deeix-reader-${Date.now()}-${Math.floor(Math.random() * 10_000)}.html`);
    try {
      file.write(document);
      setURI(file.uri);
      setFailed(false);
    } catch { setFailed(true); }
    return () => { try { if (file.exists) file.delete(); } catch { /* cache is reclaimed by the operating system */ } };
  }, [document]);

  return (
    <Modal animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={[styles.screen, { backgroundColor: colors.background, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <AndroidSystemBars dark={dark} />
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <Text accessibilityRole="header" style={{ flex: 1, color: colors.foreground, fontSize: 16, fontWeight: '600' }}>完整内容</Text>
          {onOpenWeb && <IconButton icon={ExternalLink} colors={colors} label="在网页版对话中打开" onPress={onOpenWeb} />}
          <IconButton icon={X} colors={colors} label="关闭" onPress={onClose} />
        </View>
        {failed ? <Text accessibilityRole="alert" style={{ color: colors.danger, padding: 18 }}>无法打开内容</Text> : uri ? (
          <WebView key={uri} source={{ uri }} allowFileAccess allowingReadAccessToURL={uri} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
            originWhitelist={['*']} javaScriptEnabled domStorageEnabled={false} mixedContentMode="never" incognito setSupportMultipleWindows={false}
            onShouldStartLoadWithRequest={(event) => event.url === uri || event.url === 'about:blank' || event.url === 'about:srcdoc'}
            onError={() => setFailed(true)} style={{ backgroundColor: colors.background }} />
        ) : <ActivityIndicator style={{ marginTop: 20 }} color={colors.muted} />}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  header: { minHeight: 48, paddingLeft: 16, paddingRight: 4, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center' },
});
