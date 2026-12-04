import * as Clipboard from 'expo-clipboard';
import { ChevronLeft, ChevronRight, Check, Copy, FileText, Image as ImageIcon, MoreHorizontal, Paperclip, RefreshCw, Sparkles, Square, Volume2, X } from 'lucide-react-native';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { pickFileAttachments, pickImageAttachments } from '../../media/attachments';
import type { MobileSession } from '../../session/types';
import type { ChatLocalAttachment, ChatMessage, ChatMessageAttachment } from '../runtime/types';
import { currentEditValue } from '../runtime/chat-api';
import { messageUpstreamDebug, type UpstreamDebug } from '../runtime/upstream-debug';
import { IconButton, TextButton, type PanelAnchor } from './controls';
import { inlinePictureURI, isImageAttachment } from './message-attachment-source';
import { MessageImageThumbnail } from './message-image-thumbnail';
import { MessageMarkdown } from './message-markdown';
import { MessageTrace, ReplyProcessDisclosure } from './message-trace';
import { completedReplyProcess, hasInlineTrace, hasSystemTrace } from './message-trace-model';
import type { ChatRuntime } from '../runtime/use-chat-runtime';
import { MessageTime } from './message-time';
import { MessageUserBubble } from './message-user-bubble';
import type { ChatDisplay } from '../../settings/display';
import type { ChatTheme } from './theme';

export { isImageAttachment } from './message-attachment-source';

export type RowActions = {
  details(message: ChatMessage, anchor: React.RefObject<View | null>): void;
  menu(message: ChatMessage, anchor: React.RefObject<View | null>): void;
  retry(message: ChatMessage): void;
  read(message: ChatMessage): void;
  select(id: string): void;
  rich(message: ChatMessage): void;
  image(url: string, label: string, frame?: PanelAnchor): void;
  file(attachment: ChatMessageAttachment, frame?: PanelAnchor, message?: ChatMessage): void;
  edit(message: ChatMessage, content: string, kept: ChatMessageAttachment[], added: ChatLocalAttachment[], resend: boolean, signal: AbortSignal, expectedContent: string): Promise<boolean>;
  getMessageTrace: ChatRuntime['getMessageTrace'];
  getToolCallDetail: ChatRuntime['getToolCallDetail'];
  debug(details: UpstreamDebug, requestID?: string): void;
};

const duration = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function generationDuration(milliseconds: number) {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return undefined;
  return `${duration.format(milliseconds / 1000)} 秒`;
}

function AttachmentCard({ file, session, colors, previewEnabled, large, onPress }: {
  file: ChatMessageAttachment; session: MobileSession; colors: ChatTheme; previewEnabled: boolean; large: boolean; onPress: (frame?: PanelAnchor) => void;
}) {
  if (isImageAttachment(file)) {
    const canOpen = Boolean(file.fileID || file.fileURL && !inlinePictureURI.test(file.fileURL));
    return <MessageImageThumbnail attachment={file} label={file.fileName} session={session} colors={colors} enabled={previewEnabled}
      style={large ? styles.generatedImage : styles.attachmentImage} fit={large ? 'contain' : 'cover'} onPress={canOpen ? onPress : undefined} />;
  }
  return <Pressable accessibilityRole="button" accessibilityLabel={file.fileName} onPress={() => onPress()}
    style={({ pressed }) => [styles.attachment, { borderColor: colors.border, backgroundColor: pressed ? colors.bubble : colors.surface }]}>
    <FileText size={18} strokeWidth={1.7} color={colors.muted} />
    <Text style={{ flexShrink: 1, color: colors.foreground, fontSize: 13 }} numberOfLines={2}>{file.fileName}</Text>
  </Pressable>;
}

export const MessageRow = memo(function MessageRow({ message, actions, colors, session, previewEnabled, busy, speaking, editing, onEditEnd, display, temporary }: {
  message: ChatMessage; actions: RowActions; colors: ChatTheme; session: MobileSession; previewEnabled: boolean; busy: boolean; speaking: boolean; editing: boolean; onEditEnd: () => void; display: ChatDisplay; temporary: boolean;
}) {
  const user = message.role === 'user';
  const actionLabel = user ? '消息' : '回复';
  const [copied, setCopied] = useState(false);
  const detailAnchor = useRef<View>(null);
  const menuAnchor = useRef<View>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasDetails = display.showModel || display.showTokens || display.showLatency || (display.showCost && Boolean(message.billingCost));
  const onRich = useCallback(() => actions.rich(message), [actions, message]);
  const onImage = actions.image;
  const onFile = useCallback((file: ChatMessageAttachment, frame?: PanelAnchor) => actions.file(file, frame, message), [actions, message]);
  const mediaReply = !user && ['image', 'video'].includes(message.contentType) && message.attachmentsList.length > 0;
  const canChange = !busy && !message.streaming && Boolean(message.publicID);
  const process = useMemo(() => completedReplyProcess(message), [message]);
  const hasTrace = Boolean(process) || hasInlineTrace(message.processTrace, message.reasoningText, display.showTrace);
  const status = message.errorMessage || (message.status === 'interrupted' ? '生成已中断' : '');
  const debug = messageUpstreamDebug(message);
  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const copy = () => void Clipboard.setStringAsync(message.content).then((success) => {
    if (!success) return;
    setCopied(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1000);
  }).catch(() => undefined);

  if (editing) return <View style={[styles.row, user && styles.userRow]}><MessageEditor message={message} actions={actions} colors={colors} onEnd={onEditEnd} /></View>;

  const attachments = message.attachmentsList.length > 0 && <View style={[styles.attachments, user && styles.userAttachments]}>
    {message.attachmentsList.map((file, index) => <AttachmentCard key={file.fileID || `${file.fileName}-${index}`} file={file} session={session} colors={colors}
      previewEnabled={previewEnabled} large={mediaReply} onPress={(frame) => onFile(file, frame)} />)}
  </View>;
  const traceProps = { message, colors, display, temporary, loaders: actions, onImage, assetAccess: { session, previewEnabled } };
  const trace = hasTrace && !user && <MessageTrace {...traceProps} scope={process ? 'agent' : 'all'} lastProcessSeq={process?.lastProcessSeq} />;
  return (
    <View style={[styles.row, user && styles.userRow]}>
      {!process && attachments}
      {user ? Boolean(message.content.trim()) && (
        <MessageUserBubble content={message.content} colors={colors} session={session} display={display} previewEnabled={previewEnabled}
          onOpenRich={onRich} onImage={onImage} onFile={onFile} attachments={message.attachmentsList} />
      ) : <>
        {process && display.showTrace && hasSystemTrace(message.processTrace) && <MessageTrace {...traceProps} scope="system" />}
        {process ? <ReplyProcessDisclosure key={message.publicID} message={message} colors={colors}>{trace}</ReplyProcessDisclosure> : trace}
        {process && attachments}
        {!mediaReply && <MessageMarkdown content={process?.finalText ?? message.content} colors={colors} origin={session.origin} session={session} previewEnabled={previewEnabled}
          streaming={message.streaming} plain={!display.markdown} fontDelta={display.fontDelta} fontFamily={display.fontFamily}
          fontWeight={display.fontWeight} onOpenRich={onRich} onImage={onImage} onFile={onFile} attachments={message.attachmentsList} />}
        {message.streaming && (!message.content || Boolean(message.activity)) && !hasTrace && (
          <View style={styles.activity}><ActivityIndicator size="small" color={colors.muted} /><Text style={{ color: colors.muted, fontSize: 13 }}>{message.activity || '正在生成'}</Text></View>
        )}
        {status && <Text selectable accessibilityRole="alert" style={{ color: colors.danger, lineHeight: 21, fontSize: 14 }}>{status}</Text>}
        {message.errorRequestID ? <Text selectable style={{ color: colors.muted, fontSize: 12 }}>错误 ID · {message.errorRequestID}</Text> : null}
        {debug && <View style={styles.trace}><TextButton colors={colors} label="查看上游请求详情" onPress={() => actions.debug(debug, message.errorRequestID)} /></View>}
      </>}
      {message.streaming && !user && !mediaReply && Boolean(message.content) && (
        <View style={styles.actions}>
          <IconButton colors={colors} icon={speaking ? Square : Volume2} label={speaking ? '停止朗读' : '朗读回复'} size={36} iconSize={17} onPress={() => actions.read(message)} />
        </View>
      )}
      {!message.streaming && <View style={[styles.actions, user && styles.userActions]}>
        {!user && hasDetails && (
          <View ref={detailAnchor} collapsable={false}>
            <Pressable accessible accessibilityRole="button" accessibilityLabel="回复详情" hitSlop={2}
              onPress={() => actions.details(message, detailAnchor)} style={({ pressed }) => [styles.model, { backgroundColor: pressed ? colors.bubble : 'transparent' }]}>
              <Sparkles size={16} color={colors.muted} strokeWidth={1.65} />
            </Pressable>
          </View>
        )}
        <IconButton colors={colors} icon={copied ? Check : Copy} label={copied ? '已复制' : `复制${actionLabel}`} size={36} iconSize={16} disabled={!message.content} onPress={copy} />
        {!user && !mediaReply && <IconButton colors={colors} icon={speaking ? Square : Volume2} label={speaking ? '停止朗读' : '朗读回复'} size={36} iconSize={17} disabled={!message.content} onPress={() => actions.read(message)} />}
        <IconButton colors={colors} icon={RefreshCw} label={user ? '重新发送' : '重新生成'} size={36} iconSize={16} disabled={!canChange} onPress={() => actions.retry(message)} />
        <View ref={menuAnchor} collapsable={false}>
          <IconButton colors={colors} icon={MoreHorizontal} label={`更多${actionLabel}操作`} size={36} iconSize={18} onPress={() => actions.menu(message, menuAnchor)} />
        </View>
        <MessageTime createdAt={message.createdAt} colors={colors} />
        {message.versionIDs.length > 1 && (
          <View style={styles.versions}>
            <IconButton colors={colors} icon={ChevronLeft} label="上一分支" size={30} iconSize={14} disabled={busy || message.versionIndex < 1} onPress={() => actions.select(message.versionIDs[message.versionIndex - 1])} />
            <Text accessibilityLabel={`分支 ${message.versionIndex + 1}，共 ${message.versionIDs.length}`} style={[styles.time, { color: colors.muted }]}>{message.versionIndex + 1}/{message.versionIDs.length}</Text>
            <IconButton colors={colors} icon={ChevronRight} label="下一分支" size={30} iconSize={14} disabled={busy || message.versionIndex + 1 >= message.versionIDs.length} onPress={() => actions.select(message.versionIDs[message.versionIndex + 1])} />
          </View>
        )}
      </View>}
    </View>
  );
});

function MessageEditor({ message, actions, colors, onEnd }: { message: ChatMessage; actions: RowActions; colors: ChatTheme; onEnd: () => void }) {
  const user = message.role === 'user';
  const [value, setValue] = useState(message.content);
  const [expectedContent] = useState(message.content);
  const [currentContent, setCurrentContent] = useState<string>();
  const [kept, setKept] = useState(message.attachmentsList);
  const [added, setAdded] = useState<ChatLocalAttachment[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => { active.current?.abort(); }, []);
  const add = async (source: 'image' | 'file') => {
    try {
      const picked = await (source === 'image' ? pickImageAttachments() : pickFileAttachments());
      setAdded((old) => [...old, ...picked.filter((item) => !old.some((previous) => previous.uri === item.uri))]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : '无法添加附件'); }
  };
  const commit = async (resend: boolean) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError('');
    try {
      if (await actions.edit(message, value.trim(), kept, added, resend, controller.signal, currentContent ?? expectedContent)) onEnd();
    } catch (reason) {
      if (controller.signal.aborted) return;
      const current = currentEditValue(reason, 'content');
      if (current !== undefined) setCurrentContent(current);
      else setError(reason instanceof Error ? reason.message : '未能保存消息');
    }
    finally { active.current = null; if (!controller.signal.aborted) setPending(false); }
  };
  const invalid = !value.trim() && !kept.length && !added.length;
  return (
    <View style={[styles.editor, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <TextInput autoFocus multiline value={value} onChangeText={setValue} editable={!pending} accessibilityLabel={user ? '编辑消息' : '编辑回复'}
        style={[styles.editInput, { color: colors.foreground }]} />
      {user && <>
        {(kept.length > 0 || added.length > 0) && <ScrollView horizontal keyboardShouldPersistTaps="handled" nestedScrollEnabled showsHorizontalScrollIndicator={false}>
          <View style={styles.editAttachments}>{[...kept.map((item, index) => ({ name: item.fileName, remove: () => setKept((old) => old.filter((_, i) => index !== i)) })), ...added.map((item, index) => ({ name: item.name, remove: () => setAdded((old) => old.filter((_, i) => index !== i)) }))].map(({ name, remove }, index) => (
            <View key={`${name}-${index}`} style={[styles.editAttachment, { backgroundColor: colors.bubble }]}>
              <Text numberOfLines={1} style={{ color: colors.foreground, maxWidth: 120, fontSize: 12 }}>{name}</Text>
              <IconButton icon={X} colors={colors} label={`移除 ${name}`} disabled={pending} size={32} iconSize={14} onPress={remove} />
            </View>
          ))}</View>
        </ScrollView>}
        <View style={styles.editActions}>
          <IconButton icon={ImageIcon} colors={colors} label="添加相册附件" disabled={pending} size={36} iconSize={16} onPress={() => void add('image')} />
          <IconButton icon={Paperclip} colors={colors} label="添加文件" disabled={pending} size={36} iconSize={16} onPress={() => void add('file')} />
        </View>
      </>}
      {error && <Text accessibilityRole="alert" style={{ color: colors.danger, paddingHorizontal: 8 }}>{error}</Text>}
      {currentContent !== undefined && <View style={styles.conflict}>
        <Text accessibilityRole="alert" style={{ color: colors.danger }}>消息已在其他客户端更新。你的草稿已保留。</Text>
        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={styles.conflictContent}>
          <Text selectable style={{ color: colors.foreground }}>{currentContent || '（正文为空）'}</Text>
        </ScrollView>
      </View>}
      <View style={[styles.editActions, styles.editFooter]}>
        {pending && <ActivityIndicator style={{ marginLeft: 8 }} color={colors.muted} />}
        <TextButton colors={colors} label={currentContent === undefined ? '取消' : '保留当前正文'} disabled={pending} onPress={onEnd} />
        {user && <TextButton colors={colors} label="修改并重发" disabled={invalid || pending} onPress={() => void commit(true)} />}
        <TextButton colors={colors} label={currentContent === undefined ? '保存' : '保存我的正文'} primary disabled={invalid || pending} onPress={() => void commit(false)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { gap: 5, marginBottom: 13, alignSelf: 'stretch' }, userRow: { alignItems: 'flex-end', gap: 8, marginBottom: 14 },
  actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', marginLeft: -7, minHeight: 36 }, userActions: { justifyContent: 'flex-end', marginLeft: 0, marginRight: -7, alignSelf: 'stretch' },
  model: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8 }, time: { fontSize: 11, fontVariant: ['tabular-nums'] },
  versions: { flexDirection: 'row', alignItems: 'center', marginLeft: 3 },
  attachments: { alignSelf: 'stretch', flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 7 }, userAttachments: { justifyContent: 'flex-end' },
  attachmentImage: { width: 112, height: 112, maxWidth: '100%' },
  generatedImage: { width: '100%', maxWidth: 380, aspectRatio: 1.59 },
  attachment: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 9, minHeight: 45, width: 224, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 8 },
  trace: { minHeight: 37, alignSelf: 'flex-start', flexDirection: 'row', gap: 4, alignItems: 'center' }, activity: { flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 30 },
  editor: { alignSelf: 'stretch', borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, padding: 6, gap: 3 },
  editInput: { minHeight: 52, maxHeight: 240, padding: 8, fontSize: 16, lineHeight: 25, textAlignVertical: 'top' },
  conflict: { paddingHorizontal: 8, gap: 4 }, conflictContent: { maxHeight: 120 },
  editActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }, editFooter: { justifyContent: 'flex-end' },
  editAttachments: { flexDirection: 'row', alignItems: 'center', gap: 5 }, editAttachment: { flexDirection: 'row', alignItems: 'center', borderRadius: 7, paddingLeft: 8, gap: 2 },
});
