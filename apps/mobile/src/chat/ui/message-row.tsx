import * as Clipboard from 'expo-clipboard';
import { ChevronDown, ChevronLeft, ChevronRight, Check, Copy, FileText, Image as ImageIcon, MoreHorizontal, Paperclip, RefreshCw, Square, Volume2, X } from 'lucide-react-native';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View, type ImageSourcePropType } from 'react-native';
import { pickFileAttachments, pickImageAttachments } from '../../media/attachments';
import type { ChatLocalAttachment, ChatMessage, ChatMessageAttachment } from '../runtime/types';
import { resolveHttpURL } from './chat-web-api';
import { IconButton, TextButton, type PanelAnchor } from './controls';
import { MessageMarkdown } from './message-markdown';
import { ModelMark } from './model-mark';
import type { ChatTheme } from './theme';

export type RowActions = {
  details(message: ChatMessage, anchor?: PanelAnchor): void;
  menu(message: ChatMessage, anchor?: PanelAnchor): void;
  retry(message: ChatMessage): void;
  read(message: ChatMessage): void;
  select(id: string): void;
  rich(message: ChatMessage): void;
  image(url: string, label: string, frame?: PanelAnchor): void;
  file(attachment: ChatMessageAttachment, frame?: PanelAnchor): void;
  edit(message: ChatMessage, content: string, kept: ChatMessageAttachment[], added: ChatLocalAttachment[], resend: boolean, signal: AbortSignal): Promise<boolean>;
  trace(message: ChatMessage): void;
};

const duration = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });

export function generationDuration(milliseconds: number) {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return undefined;
  return `${duration.format(milliseconds / 1000)} 秒`;
}

export function isImageAttachment(file: ChatMessageAttachment) {
  return file.fileKind === 'image' || Boolean(file.mimeType?.startsWith('image/') ?? /\.(?:avif|gif|heic|jpe?g|png|svg|webp)$/i.test(file.fileName));
}

export function attachmentSource(file: ChatMessageAttachment, origin: string, accessToken: string): ImageSourcePropType | undefined {
  if (file.fileURL && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(file.fileURL)) return { uri: file.fileURL };
  if (file.fileURL?.startsWith('file:') || file.fileURL?.startsWith('content:')) return { uri: file.fileURL };
  const url = resolveHttpURL(origin, file.fileID ? `/api/v1/files/${encodeURIComponent(file.fileID)}/content` : file.fileURL);
  if (!url) return;
  const parsed = new URL(url);
  const trusted = parsed.origin === origin && /^\/api\/v1\/(?:files\/[^/]+\/content|temporary-chat\/files\/[^/]+)$/.test(parsed.pathname);
  return trusted ? { uri: url, cache: 'reload', headers: { Authorization: `Bearer ${accessToken}` } } : { uri: url };
}

function AttachmentCard({ file, origin, accessToken, colors, onPress }: { file: ChatMessageAttachment; origin: string; accessToken: string; colors: ChatTheme; onPress: (frame?: PanelAnchor) => void }) {
  const source = isImageAttachment(file) ? attachmentSource(file, origin, accessToken) : undefined;
  const [failedURI, setFailedURI] = useState<string>();
  const imageRef = useRef<Image>(null);
  const partial = file.fileURL?.startsWith('data:') && !file.fileID;
  const uri = source && !Array.isArray(source) && typeof source !== 'number' ? source.uri : undefined;
  return source && uri && failedURI !== uri ? (
    <Pressable disabled={partial} accessibilityRole={partial ? 'image' : 'imagebutton'} accessibilityLabel={file.fileName || '查看图片'} onPress={() => {
      if (!imageRef.current) { onPress(); return; }
      imageRef.current.measureInWindow((x, y, width, height) => onPress(width > 0 && height > 0 ? { x, y, width, height } : undefined));
    }} style={[styles.attachmentImage, { backgroundColor: colors.bubble }]}>
      <Image ref={imageRef} source={source} style={styles.image} resizeMode="cover" accessibilityIgnoresInvertColors onError={() => setFailedURI(uri)} />
    </Pressable>
  ) : (
    <Pressable disabled={partial} accessibilityRole="button" accessibilityLabel={file.fileName} onPress={() => onPress()} style={({ pressed }) => [styles.attachment, { borderColor: colors.border, backgroundColor: pressed ? colors.bubble : colors.surface }]}>
      {isImageAttachment(file) ? <ImageIcon size={18} strokeWidth={1.7} color={colors.muted} /> : <FileText size={18} strokeWidth={1.7} color={colors.muted} />}
      <Text style={{ flexShrink: 1, color: colors.foreground, fontSize: 13 }} numberOfLines={2}>{file.fileName}</Text>
    </Pressable>
  );
}

export const MessageRow = memo(function MessageRow({ message, actions, colors, origin, accessToken, busy, speaking, editing, onEditEnd }: {
  message: ChatMessage; actions: RowActions; colors: ChatTheme; origin: string; accessToken: string; busy: boolean; speaking: boolean; editing: boolean; onEditEnd: () => void;
}) {
  const user = message.role === 'user';
  const actionLabel = user ? '消息' : '回复';
  const [copied, setCopied] = useState(false);
  const detailAnchor = useRef<View>(null);
  const menuAnchor = useRef<View>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const time = !user && !message.streaming ? generationDuration(message.latencyMS) : undefined;
  const onRich = useCallback(() => actions.rich(message), [actions, message]);
  const onImage = actions.image;
  const traceText = message.reasoningText || message.processTrace?.upstreamThink?.contentMarkdown;
  const mediaReply = !user && ['image', 'video'].includes(message.contentType) && message.attachmentsList.length > 0;
  const canChange = !busy && !message.streaming && Boolean(message.publicID);
  const hasTrace = Boolean(traceText || message.processTrace?.process || message.processTrace?.tools);
  const status = message.errorMessage || (message.status === 'interrupted' ? '生成已中断' : '');
  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const copy = () => void Clipboard.setStringAsync(message.content).then((success) => {
    if (!success) return;
    setCopied(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1000);
  }).catch(() => undefined);

  const show = (target: View | null, action: (message: ChatMessage, anchor?: PanelAnchor) => void) => {
    if (!target) { action(message); return; }
    target.measureInWindow((x, y, width, height) => action(message, width > 0 && height > 0 ? { x, y, width, height } : undefined));
  };

  if (editing) return <View style={[styles.row, user && styles.userRow]}><MessageEditor message={message} actions={actions} colors={colors} onEnd={onEditEnd} /></View>;

  return (
    <View style={[styles.row, user && styles.userRow]}>
      {message.attachmentsList.length > 0 && <View style={[styles.attachments, user && styles.userAttachments]}>
        {message.attachmentsList.map((file, index) => <AttachmentCard key={file.fileID || `${file.fileName}-${index}`} file={file} origin={origin} accessToken={accessToken} colors={colors} onPress={(frame) => actions.file(file, frame)} />)}
      </View>}
      {user ? Boolean(message.content) && (
        <View style={[styles.bubble, { backgroundColor: colors.bubble }]}><Text selectable style={[styles.userText, { color: colors.foreground }]}>{message.content}</Text></View>
      ) : <>
        {hasTrace && (
          <Pressable accessibilityRole="button" onPress={() => actions.trace(message)} style={styles.trace}>
            <Text style={{ color: colors.muted, fontSize: 13 }}>{message.streaming ? message.activity || '正在思考' : '思考和工具'}</Text><ChevronDown size={14} color={colors.muted} />
          </Pressable>
        )}
        {!mediaReply && <MessageMarkdown content={message.content} colors={colors} origin={origin} streaming={message.streaming} onOpenRich={onRich} onImage={onImage} />}
        {message.streaming && (!message.content || Boolean(message.activity)) && !hasTrace && (
          <View style={styles.activity}><ActivityIndicator size="small" color={colors.muted} /><Text style={{ color: colors.muted, fontSize: 13 }}>{message.activity || '正在生成'}</Text></View>
        )}
        {status && <Text selectable accessibilityRole="alert" style={{ color: colors.danger, lineHeight: 21, fontSize: 14 }}>{status}</Text>}
      </>}
      {!message.streaming && <View style={[styles.actions, user && styles.userActions]}>
        {!user && (
          <View ref={detailAnchor} collapsable={false}>
            <Pressable accessible accessibilityRole="button" accessibilityLabel={`${message.platformModelName || '模型'} · 回复详情`} hitSlop={2}
              onPress={() => show(detailAnchor.current, actions.details)} style={({ pressed }) => [styles.model, { backgroundColor: pressed ? colors.bubble : 'transparent' }]}>
              <ModelMark icon={message.modelIcon} origin={origin} color={colors.muted} size={17} />
            </Pressable>
          </View>
        )}
        <IconButton colors={colors} icon={copied ? Check : Copy} label={copied ? '已复制' : `复制${actionLabel}`} size={36} iconSize={16} disabled={!message.content} onPress={copy} />
        {!user && !mediaReply && <IconButton colors={colors} icon={speaking ? Square : Volume2} label={speaking ? '停止朗读' : '朗读回复'} size={36} iconSize={17} disabled={!message.content} onPress={() => actions.read(message)} />}
        <IconButton colors={colors} icon={RefreshCw} label={user ? '重新发送' : '重新生成'} size={36} iconSize={16} disabled={!canChange} onPress={() => actions.retry(message)} />
        <View ref={menuAnchor} collapsable={false}>
          <IconButton colors={colors} icon={MoreHorizontal} label={`更多${actionLabel}操作`} size={36} iconSize={18} onPress={() => show(menuAnchor.current, actions.menu)} />
        </View>
        {time && <Text accessibilityLabel={`生成用时 ${time}`} numberOfLines={1} style={[styles.time, { color: colors.subtle }]}>{time}</Text>}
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
      if (await actions.edit(message, value.trim(), kept, added, resend, controller.signal)) onEnd();
    } catch (reason) { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '未能保存消息'); }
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
      <View style={[styles.editActions, styles.editFooter]}>
        {pending && <ActivityIndicator style={{ marginLeft: 8 }} color={colors.muted} />}
        <TextButton colors={colors} label="取消" disabled={pending} onPress={onEnd} />
        {user && <TextButton colors={colors} label="修改并重发" disabled={invalid || pending} onPress={() => void commit(true)} />}
        <TextButton colors={colors} label="保存" primary disabled={invalid || pending} onPress={() => void commit(false)} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { gap: 5, marginBottom: 13, alignSelf: 'stretch' }, userRow: { alignItems: 'flex-end', marginBottom: 14 },
  bubble: { maxWidth: '86%', borderTopLeftRadius: 16, borderTopRightRadius: 16, borderBottomLeftRadius: 16, borderBottomRightRadius: 4, paddingVertical: 9, paddingHorizontal: 13 },
  userText: { fontSize: 15, lineHeight: 23 },
  actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', marginLeft: -7, minHeight: 36 }, userActions: { justifyContent: 'flex-end', marginLeft: 0, marginRight: -7, alignSelf: 'stretch' },
  model: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8 }, time: { fontSize: 11, fontVariant: ['tabular-nums'] },
  versions: { flexDirection: 'row', alignItems: 'center', marginLeft: 3 },
  attachments: { alignSelf: 'stretch', alignItems: 'flex-start', gap: 7 }, userAttachments: { alignItems: 'flex-end' },
  attachmentImage: { width: '71%', maxWidth: 458, maxHeight: 330, aspectRatio: 1.59, borderRadius: 13, overflow: 'hidden' }, image: { width: '100%', height: '100%' },
  attachment: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 9, minHeight: 45, alignSelf: 'flex-start', maxWidth: '84%', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 8 },
  trace: { minHeight: 37, alignSelf: 'flex-start', flexDirection: 'row', gap: 4, alignItems: 'center' }, activity: { flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 30 },
  editor: { alignSelf: 'stretch', borderRadius: 11, borderWidth: StyleSheet.hairlineWidth, padding: 6, gap: 3 },
  editInput: { minHeight: 52, maxHeight: 240, padding: 8, fontSize: 16, lineHeight: 25, textAlignVertical: 'top' },
  editActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' }, editFooter: { justifyContent: 'flex-end' },
  editAttachments: { flexDirection: 'row', alignItems: 'center', gap: 5 }, editAttachment: { flexDirection: 'row', alignItems: 'center', borderRadius: 7, paddingLeft: 8, gap: 2 },
});
