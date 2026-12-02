import * as Clipboard from 'expo-clipboard';
import { requireOptionalNativeModule } from 'expo';
import type { File } from 'expo-file-system';
import { Camera, Copy, Download, MousePointerClick, Share2, X } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, findNodeHandle, Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { loadPicture } from '../../pictures/picture-file';
import { PictureViewer } from '../../pictures/PictureViewer';
import type { MobileSession } from '../../session/types';
import { createSessionCacheFile, discardSessionCacheFile } from '../../workspace/session-cache';
import type { ChatMessage } from '../runtime/types';
import { outputFileName, saveConversationFile, shareConversationFile } from './conversation-output';
import { IconButton, MenuRow, Panel, TextButton } from './controls';
import { MessageMarkdown } from './message-markdown';
import { isImageAttachment } from './message-row';
import type { ChatTheme } from './theme';

export const maxScreenshotMessages = 100;
const maxEmbeddedImageBytes = 6 * 1024 * 1024;
const acceptedImages = /^image\/(?:png|jpeg|webp|gif|avif)$/i;
const clock = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
const canvasWidth = 460;
const nativeCapture = requireOptionalNativeModule<{
  captureConversationView(view: number, destination: string): Promise<{ width: number; height: number }>;
}>('DeeixImageInput');
type ScreenshotMessage = {
  user: boolean; label: string; time: string; content: string;
  attachments: { name: string; image?: { uri: string; width: number; height: number } }[];
};
export type ScreenshotMode = 'latest' | 'select';

export function ScreenshotMenuRows({ colors, disabled, onSelect }: {
  colors: ChatTheme; disabled?: boolean; onSelect: (mode: ScreenshotMode) => void;
}) {
  return <>
    <MenuRow icon={MousePointerClick} label="选择消息截图" colors={colors} disabled={disabled} onPress={() => onSelect('select')} />
    <MenuRow icon={Camera} label="最近 100 条消息截图" colors={colors} disabled={disabled} onPress={() => onSelect('latest')} />
  </>;
}

async function screenshotMessages(messages: readonly ChatMessage[], session: MobileSession, temporary: boolean, signal: AbortSignal, cached: File[]): Promise<ScreenshotMessage[]> {
  let remaining = maxEmbeddedImageBytes;
  const rendered: ScreenshotMessage[] = [];
  for (const message of messages) {
    if (signal.aborted) return [];
    const user = message.role === 'user';
    const attachments: ScreenshotMessage['attachments'] = [];
    for (const attachment of message.attachmentsList) {
      const name = attachment.fileName || '附件';
      if (remaining > 0 && isImageAttachment(attachment) && (!attachment.mimeType || acceptedImages.test(attachment.mimeType))
        && (attachment.sizeBytes ?? 0) <= remaining
        && (attachment.fileID || (user && temporary && /^(?:file|content):\/\//i.test(attachment.fileURL || '')))) {
        let retained: File | undefined;
        try {
          const loaded = await loadPicture({ attachment }, session, signal, remaining);
          if (loaded.owned) retained = loaded.file;
          if (signal.aborted) return [];
          const size = loaded.file.size;
          if (size && size <= remaining) {
            remaining -= size;
            if (acceptedImages.test(loaded.mimeType)) {
              const { width, height } = await Image.getSize(loaded.file.uri);
              if (signal.aborted) return [];
              if (retained) cached.push(retained);
              retained = undefined;
              attachments.push({ name, image: { uri: loaded.file.uri, width, height } });
              continue;
            }
          }
        } catch {
          if (signal.aborted) return [];
        } finally {
          if (retained) discardSessionCacheFile(retained);
        }
      }
      attachments.push({ name });
    }
    const time = Date.parse(message.createdAt);
    rendered.push({
      user, label: user ? '你' : message.platformModelName || '助手', time: Number.isFinite(time) ? clock.format(time) : '',
      content: message.contentType === 'image' && attachments.length ? '' : message.content || message.errorMessage, attachments,
    });
  }
  return rendered;
}

export function isScreenshotMessage(message: ChatMessage) {
  return !message.streaming && message.status !== 'pending' && (message.role === 'user' || message.role === 'assistant') && Boolean(message.publicID);
}

export function LatestConversationScreenshot({ messages, title, session, colors, temporary, hasEarlier, earlierCursor, loadingEarlier, onLoadEarlier, onClose }: {
  messages: readonly ChatMessage[]; title: string; session: MobileSession; colors: ChatTheme; temporary: boolean;
  hasEarlier: boolean; earlierCursor?: number; loadingEarlier: boolean; onLoadEarlier: () => Promise<void>; onClose: () => void;
}) {
  const [capture, setCapture] = useState<ChatMessage[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [completed, setCompleted] = useState<{ cursor: number; attempt: number }>();
  const requested = useRef<typeof completed>(undefined);
  const available = useMemo(() => messages.filter(isScreenshotMessage), [messages]);
  useEffect(() => {
    if (capture || loadingEarlier) return;
    if (!hasEarlier || earlierCursor === undefined || available.length >= maxScreenshotMessages) {
      setCapture(available.slice(-maxScreenshotMessages));
      return;
    }
    if (requested.current?.cursor === earlierCursor && requested.current.attempt === attempt) return;
    const page = { cursor: earlierCursor, attempt };
    requested.current = page;
    const finish = () => setCompleted(page);
    void onLoadEarlier().then(finish, finish);
  }, [attempt, available, capture, earlierCursor, hasEarlier, loadingEarlier, onLoadEarlier]);
  if (capture) return <ScreenshotPreview messages={capture} title={title} session={session} colors={colors} temporary={temporary}
    onClose={onClose} />;
  const loadFailed = !loadingEarlier && hasEarlier && completed?.cursor === earlierCursor && completed?.attempt === attempt;
  return <Panel title="对话截图" colors={colors} onClose={onClose}>
    {loadFailed ? <>
      <Text accessibilityRole="alert" style={[styles.notice, { color: colors.danger }]}>更早的消息加载失败。</Text>
      <TextButton label="重试" colors={colors} onPress={() => setAttempt((value) => value + 1)} />
    </> : <ActivityIndicator accessibilityLabel="正在加载消息" style={styles.activity} color={colors.muted} />}
  </Panel>;
}

export function ScreenshotSelectionBar({ selected, total, colors, onSelectAll, onClear, onCapture, onExit }: {
  selected: number; total: number; colors: ChatTheme; onSelectAll: () => void; onClear: () => void; onCapture: () => void; onExit: () => void;
}) {
  const selectable = Math.min(total, maxScreenshotMessages);
  const full = selectable > 0 && selected >= selectable;
  return <View style={[styles.selection, { backgroundColor: colors.surface, borderColor: colors.border }]}>
    <View style={styles.selectionSummary}>
      <Text style={[styles.selectionTitle, { color: colors.foreground }]}>选择消息截图</Text>
      <Text accessibilityLiveRegion="polite" style={[styles.selectionCount, { color: colors.muted }]}>{selected}/{selectable}</Text>
    </View>
    <View style={styles.selectionActions}>
      <TextButton label={full ? '清空' : total > maxScreenshotMessages ? '选择最近 100 条' : '全选'} colors={colors}
        disabled={!selectable} onPress={full ? onClear : onSelectAll} />
      <TextButton label="生成截图" colors={colors} primary disabled={!selected} onPress={onCapture} />
      <IconButton icon={X} label="退出选择" colors={colors} onPress={onExit} />
    </View>
  </View>;
}

type ScreenshotImage = { file: File; width: number; height: number };

export function ScreenshotPreview({ messages, title, session, colors, temporary, onClose, onBack }: {
  messages: ChatMessage[]; title: string; session: MobileSession; colors: ChatTheme; temporary: boolean; onClose: () => void; onBack?: () => void;
}) {
  const { width } = useWindowDimensions();
  const [prepared, setPrepared] = useState<ScreenshotMessage[]>();
  const [canvasHeight, setCanvasHeight] = useState(0);
  const [visibleImages, setVisibleImages] = useState<Set<string>>(() => new Set());
  const [image, setImage] = useState<ScreenshotImage>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [viewing, setViewing] = useState(false);
  const [working, setWorking] = useState(false);
  const captureView = useRef<View>(null);
  const screenshotFile = useRef<File | undefined>(undefined);
  const handingOff = useRef(false);
  const downloadPending = useRef(false);
  const totalImages = useMemo(() => prepared?.reduce((count, message) => count + message.attachments.filter((attachment) => attachment.image).length, 0), [prepared]);

  useEffect(() => {
    const controller = new AbortController();
    const cached: File[] = [];
    setImage(undefined);
    setError('');
    setPrepared(undefined);
    setCanvasHeight(0);
    setVisibleImages(new Set());
    if (!messages.length) setError('暂无可截图的消息。');
    else void screenshotMessages(messages, session, temporary, controller.signal, cached).then((rendered) => {
      if (!controller.signal.aborted) setPrepared(rendered);
    }, () => {
      if (!controller.signal.aborted) setError('无法准备截图，请重试。');
    });
    return () => {
      controller.abort();
      for (const attachment of cached) discardSessionCacheFile(attachment);
      if (!handingOff.current) discardSessionCacheFile(screenshotFile.current);
      handingOff.current = false;
      screenshotFile.current = undefined;
    };
  }, [attempt, messages, session, temporary]);

  useEffect(() => {
    if (image || error) return;
    const timeout = setTimeout(() => setError('截图生成超时，请重试。'), 40_000);
    return () => clearTimeout(timeout);
  }, [attempt, error, image]);

  useEffect(() => {
    if (image || error || !prepared?.length || !canvasHeight || totalImages !== visibleImages.size) return;
    let cancelled = false;
    const capture = async () => {
      let file: File | undefined;
      try {
        const view = findNodeHandle(captureView.current);
        if (!view || !nativeCapture) throw new Error('当前设备无法生成原生截图。');
        file = createSessionCacheFile(session.sessionID, outputFileName(title, 'png'));
        const size = await nativeCapture.captureConversationView(view, file.uri);
        if (cancelled) {
          discardSessionCacheFile(file);
          return;
        }
        screenshotFile.current = file;
        setImage({ file, ...size });
      } catch (reason) {
        discardSessionCacheFile(file);
        if (!cancelled) setError(reason instanceof Error ? reason.message : '无法生成截图，请重试。');
      }
    };
    const frame = requestAnimationFrame(() => void capture());
    return () => { cancelled = true; cancelAnimationFrame(frame); };
  }, [canvasHeight, error, image, prepared, session.sessionID, title, totalImages, visibleImages.size]);

  async function output(action: 'save' | 'share' | 'copy') {
    if (!image || downloadPending.current) return;
    downloadPending.current = true;
    setWorking(true);
    setNotice('');
    try {
      if (action === 'copy') {
        await Clipboard.setImageAsync(await image.file.base64());
        setNotice('截图已复制');
      } else if (action === 'save') {
        if (await saveConversationFile(image.file, 'image/png', '保存截图')) setNotice('截图已保存');
      } else {
        await shareConversationFile(image.file, 'image/png', '分享截图');
        handingOff.current = true;
      }
    } catch (error) {
      if (!(error instanceof Error && /cancel|dismiss/i.test(error.message))) setNotice('无法完成截图操作，请重试。');
    } finally {
      downloadPending.current = false;
      setWorking(false);
    }
  }
  const previewWidth = Math.min(409, width - 48);
  return <>
    <Panel title="对话截图" colors={colors} onClose={() => { if (!downloadPending.current) onClose(); }}>
      {!image && !error && <>
        <ActivityIndicator accessibilityLabel="正在生成截图" style={styles.activity} color={colors.muted} />
        {prepared && <View style={styles.renderer} pointerEvents="none" accessible={false} importantForAccessibility="no-hide-descendants">
              <View ref={captureView} collapsable={false} onLayout={({ nativeEvent }) => setCanvasHeight(Math.ceil(nativeEvent.layout.height))}
                style={[styles.capture, { backgroundColor: colors.background }]}>
                <View style={[styles.captureHeader, { borderBottomColor: colors.border }]}>
                  <Text numberOfLines={2} style={[styles.captureTitle, { color: colors.foreground }]}>{title}</Text>
                  <Text style={[styles.brand, { color: colors.muted }]}>DEEIX</Text>
                </View>
                {prepared.map((message, index) => <View key={index} style={[styles.captureRow, message.user && styles.captureUser]}>
                  <Text style={[styles.captureMeta, { color: colors.muted }]}>{[message.label, message.time].filter(Boolean).join(' · ')}</Text>
                  <View style={message.user ? [styles.captureBubble, { backgroundColor: colors.bubble }] : styles.captureReply}>
                    {message.content ? message.user
                      ? <Text style={[styles.captureText, { color: colors.foreground }]}>{message.content}</Text>
                      : <MessageMarkdown capture content={message.content} colors={colors} origin={session.origin} />
                      : null}
                    {message.attachments.map((attachment, position) => {
                      const part = `${index}-${position}`;
                      return attachment.image
                        ? <Image key={part} source={{ uri: attachment.image.uri }} resizeMode="contain" resizeMethod="resize" fadeDuration={0} onLoadEnd={() => {
                          setVisibleImages((previous) => previous.has(part) ? previous : new Set(previous).add(part));
                        }} style={{ width: 295, aspectRatio: attachment.image.width / attachment.image.height, maxHeight: 270 }} />
                        : <Text key={part} style={[styles.captureAttachment, { color: colors.muted, backgroundColor: colors.surface }]}>{attachment.name}</Text>;
                    })}
                  </View>
                </View>)}
                <View style={[styles.captureFooter, { borderTopColor: colors.border }]}><Text style={[styles.brand, { color: colors.muted }]}>DEEIX</Text></View>
              </View>
        </View>}
      </>}
      {error && <><Text accessibilityRole="alert" style={[styles.notice, { color: colors.danger }]}>{error}</Text>
        {messages.length > 0 && <TextButton label="重试" colors={colors} onPress={() => setAttempt((value) => value + 1)} />}</>}
      {image && <>
        <Pressable accessibilityRole="imagebutton" accessibilityLabel="查看完整对话截图" onPress={() => setViewing(true)}>
          <Image source={{ uri: image.file.uri }} resizeMode="contain" style={[styles.preview, { backgroundColor: colors.background,
            height: Math.max(72, Math.min(360, previewWidth * image.height / image.width)) }]} />
        </Pressable>
        <MenuRow icon={Download} label="保存图片" colors={colors} disabled={working} onPress={() => void output('save')} />
        <MenuRow icon={Copy} label="复制图片" colors={colors} disabled={working} onPress={() => void output('copy')} />
        <MenuRow icon={Share2} label="分享图片" colors={colors} disabled={working} onPress={() => void output('share')} />
      </>}
      {notice && <Text accessibilityLiveRegion="polite" style={[styles.notice, { color: colors.muted }]}>{notice}</Text>}
      {onBack && <TextButton label="返回选择消息" colors={colors} disabled={working} onPress={onBack} />}
    </Panel>
    {viewing && image && <PictureViewer source={{ uri: image.file.uri, name: image.file.name, mimeType: 'image/png' }} session={session} onClose={() => setViewing(false)} />}
  </>;
}

const styles = StyleSheet.create({
  selection: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 9, paddingVertical: 4, gap: 4 },
  selectionSummary: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, minHeight: 28 },
  selectionTitle: { fontSize: 13, fontWeight: '500' },
  selectionCount: { fontSize: 12, fontVariant: ['tabular-nums'] },
  selectionActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', marginLeft: 'auto', gap: 2 },
  activity: { padding: 12 },
  renderer: { position: 'absolute', top: 0, left: 0, width: canvasWidth, opacity: 0.01 },
  preview: { width: '100%', borderRadius: 9 },
  notice: { margin: 8, fontSize: 13 },
  capture: { width: canvasWidth, flexShrink: 0, paddingHorizontal: 23, paddingVertical: 16, gap: 14 },
  captureHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  captureFooter: { paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  captureTitle: { flex: 1, fontSize: 19, fontWeight: '600' },
  brand: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8 },
  captureRow: { width: '100%', gap: 5, alignItems: 'flex-start' },
  captureUser: { alignItems: 'flex-end' },
  captureBubble: { maxWidth: '87%', borderRadius: 13, borderBottomRightRadius: 3, paddingVertical: 7, paddingHorizontal: 10 },
  captureReply: { width: '100%' },
  captureMeta: { fontSize: 11, paddingHorizontal: 2 },
  captureText: { fontSize: 14, lineHeight: 21 },
  captureAttachment: { alignSelf: 'flex-start', fontSize: 12, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 5 },
});
