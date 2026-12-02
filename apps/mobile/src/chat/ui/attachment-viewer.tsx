import { File } from 'expo-file-system';
import { shareAsync } from 'expo-sharing';
import { Share2, X } from 'lucide-react-native';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileSession } from '../../session/types';
import { AndroidSystemBars } from '../../system/android-system-bars';
import type { ChatMessageAttachment } from '../runtime/types';
import { cacheResponse, clearCacheFile } from './cache-file';
import { resolveHttpURL } from './chat-web-api';
import { IconButton, TextButton } from './controls';
import { useChatTheme, type ChatTheme } from './theme';

export function AttachmentViewer({ attachment, session, colors, onClose, onWorkspace, contentPath, renderContent }: {
  attachment: ChatMessageAttachment; session: MobileSession; colors: ChatTheme; onClose: () => void;
  onWorkspace?: (path: string) => void; contentPath?: string;
  renderContent?: (controls: { share: () => void; sharing: boolean }) => ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { dark } = useChatTheme();
  const name = attachment.fileName;
  const fileURL = attachment.fileURL;
  const local = fileURL?.startsWith('file:') || fileURL?.startsWith('content:') ? fileURL : undefined;
  const filePath = contentPath ?? (attachment.fileID ? `/api/v1/files/${encodeURIComponent(attachment.fileID)}/content` : undefined);
  const workspacePath = attachment.fileID ? `/files?file=${encodeURIComponent(attachment.fileID)}` : undefined;
  const plainText = /^(?:text\/|application\/(?:json|xml))/i.test(attachment.mimeType ?? '') || /\.(?:txt|log|md|csv|tsv|json|xml|css|py|js|ts|yaml|yml)$/i.test(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [text, setText] = useState<string>();
  const pending = useRef<AbortController | undefined>(undefined);
  const downloaded = useRef<File | undefined>(undefined);
  const request = session.request;

  useEffect(() => () => {
    pending.current?.abort();
    clearCacheFile(downloaded.current);
  }, []);

  async function fetchFile(signal: AbortSignal) {
    if (local) return new File(local);
    if (downloaded.current?.exists) return downloaded.current;
    const media = resolveHttpURL(session.origin, fileURL);
    const parsed = media ? new URL(media) : undefined;
    const internal = parsed && parsed.origin === new URL(session.origin).origin && parsed.pathname.startsWith('/api/v1/');
    const response = filePath ? await request(filePath, { signal }) : internal ? await request(`${parsed.pathname}${parsed.search}`, { signal }) : media ? await fetch(media, { signal }) : null;
    if (!response) throw new Error('此附件无法下载');
    const file = await cacheResponse(response, name, signal);
    downloaded.current = file;
    return file;
  }

  async function run(kind: 'preview' | 'share') {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      const file = await fetchFile(controller.signal);
      if (kind === 'share') await shareAsync(file.uri, { mimeType: attachment.mimeType, dialogTitle: name });
      else if ((file.size ?? 0) > 2 * 1024 * 1024) throw new Error('文件较大，请保存到设备后查看。');
      else setText(await file.text());
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '无法读取附件'); }
    finally { pending.current = undefined; if (!controller.signal.aborted) setBusy(false); }
  }

  return <Modal onRequestClose={onClose} animationType="fade" statusBarTranslucent navigationBarTranslucent>
    <View style={[styles.screen, { backgroundColor: colors.background, paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
      <AndroidSystemBars dark={dark} backgroundColor={colors.background} />
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Text selectable numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 16, fontWeight: '600' }}>{name}</Text>
        <IconButton colors={colors} icon={Share2} label="分享或保存文件" disabled={busy} onPress={() => void run('share')} />
        <IconButton colors={colors} icon={X} label="关闭" onPress={onClose} />
      </View>
      {renderContent ? <View style={styles.screen}>
        {error && <Text selectable accessibilityRole="alert" style={{ color: colors.danger, margin: 10 }}>{error}</Text>}
        {renderContent({ share: () => { void run('share'); }, sharing: busy })}
      </View> : text !== undefined ? (
        <ScrollView contentContainerStyle={{ padding: 16 }}><Text selectable style={{ color: colors.foreground, fontFamily: 'monospace', fontSize: 13, lineHeight: 21 }}>{text}</Text></ScrollView>
      ) : <View style={styles.center}>
        {busy && <ActivityIndicator color={colors.muted} />}
        {error && <Text selectable accessibilityRole="alert" style={{ color: colors.danger, margin: 10 }}>{error}</Text>}
        {plainText && <TextButton colors={colors} label="查看文本" disabled={busy} onPress={() => void run('preview')} />}
        {workspacePath && onWorkspace && <TextButton colors={colors} label="文件详情" primary onPress={() => onWorkspace(workspacePath)} />}
      </View>}
    </View>
  </Modal>;
}

const styles = StyleSheet.create({ screen: { flex: 1 }, center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center' }, header: { minHeight: 50, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 3 } });
