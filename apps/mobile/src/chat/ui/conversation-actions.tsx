import type { ConversationProjectResponse, ConversationResponse, ConversationSearchResultResponse, ConversationShareResponse } from '@deeix/api-contract';
import { Archive, ArchiveRestore, ArrowLeft, Check, ChevronRight, FileJson, Folder, PencilLine, Plus, Share2, Sparkles, Star, StarOff, Tags, Trash2, X } from 'lucide-react-native';
import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, ToastAndroid, View } from 'react-native';
import type { MobileSession } from '../../session/types';
import { useSessionProjects } from '../../session/session-data';
import { createSessionCacheFile, discardSessionCacheFile } from '../../workspace/session-cache';
import type { ChatRuntime } from '../runtime/use-chat-runtime';
import { currentEditValue } from '../runtime/chat-api';
import { AnchoredMenu } from './anchored-menu';
import { ChatShare } from './chat-share';
import { requestData } from './chat-web-api';
import { outputFileName, saveConversationFile } from './conversation-output';
import { ScreenshotMenuRows, type ScreenshotMode } from './conversation-screenshot';
import { IconButton, MenuRow, Panel, TextButton } from './controls';
import type { ChatTheme } from './theme';

export type HistoryConversation = ConversationResponse | ConversationSearchResultResponse;
export type HistoryActions = Pick<ChatRuntime, 'setConversationStar' | 'renameConversation' | 'regenerateTitle' | 'setConversationProject'
  | 'setConversationArchive' | 'updateConversationLabels' | 'deleteConversation' | 'refreshConversation' | 'exportConversation'>;
export const HistoryActionsContext = createContext<{
  actions: HistoryActions;
  onNewConversation: () => void;
  onCurrentRemoved: (id: string, deleted: boolean) => void;
  onDeleted: (id: string) => void;
  onScreenshot: (id: string, mode: ScreenshotMode, project?: ConversationProjectResponse) => void;
} | null>(null);
type Stage = 'menu' | 'project' | 'transfer' | 'rename' | 'labels' | 'delete' | 'share';
type Change = 'mutation' | 'archive' | 'delete' | 'share';

function normalizeLabel(value: string) {
  return value.trim().replace(/^#+/u, '').trim().replace(/\s+/gu, ' ');
}

export function conversationLabels(json: string): string[] {
  let values: unknown;
  try { values = JSON.parse(json); } catch { values = [json]; }
  if (!Array.isArray(values)) return [];
  return [...new Map(values.filter((value): value is string => typeof value === 'string')
    .map(normalizeLabel)
    .filter((value) => value && Array.from(value).length <= 24)
    .map((value) => [value.toLowerCase(), value])).values()].slice(0, 6);
}

async function shareExport(session: MobileSession, data: Awaited<ReturnType<HistoryActions['exportConversation']>>) {
  const title = data.conversation.title.trim() || data.conversation.publicID;
  const file = createSessionCacheFile(session.sessionID, outputFileName(title, 'json', data.exportedAt));
  try {
    file.create();
    file.write(`${JSON.stringify(data, null, 2)}\n`);
    const saved = await saveConversationFile(file, 'application/json', '保存对话 JSON');
    if (Platform.OS === 'android') discardSessionCacheFile(file);
    if (saved && Platform.OS === 'android') ToastAndroid.show('已导出对话 JSON', ToastAndroid.SHORT);
  } catch (error) {
    discardSessionCacheFile(file);
    throw error;
  }
}

export function ConversationActions({ item, getAnchor, projects, actions, canShare, initialStage = 'menu', defaultBranchIDs, onScreenshot, colors, dark, session, onClose, onChanged, onCurrentRemoved }: {
  item: HistoryConversation; getAnchor: () => View | null; projects?: ConversationProjectResponse[]; actions: HistoryActions;
  initialStage?: 'menu' | 'transfer'; defaultBranchIDs?: string[]; onScreenshot?: (mode: ScreenshotMode) => void;
  canShare: boolean; colors: ChatTheme; dark: boolean; session: MobileSession; onClose: () => void;
  onChanged: (id: string, item?: ConversationResponse, change?: Change) => void;
  onCurrentRemoved: (id: string, deleted: boolean) => void;
}) {
  const [stage, setStage] = useState<Stage>(initialStage);
  const [rename, setRename] = useState(item.title);
  const [expectedTitle, setExpectedTitle] = useState(item.title);
  const [currentTitle, setCurrentTitle] = useState<string>();
  const [labels, setLabels] = useState(() => conversationLabels(item.labelsJSON));
  const [labelInput, setLabelInput] = useState('');
  const [deleteFiles, setDeleteFiles] = useState(false);
  const [preparingDelete, setPreparingDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [latestShareActive, setLatestShareActive] = useState<boolean>();
  const available = useSessionProjects(session, stage === 'project');
  const availableProjects = available.value === undefined ? projects : available.rows.filter((entry) => entry.status === 'active');
  const pending = useRef(false);
  const onShareBusy = useCallback((working: boolean) => { pending.current = working; setBusy(working); }, []);
  const id = item.publicID;
  const name = item.title || '新对话';
  const archived = item.status === 'archived';
  const normalizedInput = normalizeLabel(labelInput);
  const validLabel = labels.length < 6 && normalizedInput && Array.from(normalizedInput).length <= 24
    && !labels.some((label) => label.toLowerCase() === normalizedInput.toLowerCase());
  const addLabel = () => {
    if (!validLabel) return;
    setLabels((current) => [...current, normalizedInput]);
    setLabelInput('');
  };
  const go = (next: Stage) => { setError(''); setStage(next); };
  const close = () => { if (!pending.current) onClose(); };

  useEffect(() => {
    if (stage !== 'delete') return;
    const controller = new AbortController();
    setPreparingDelete(true);
    void requestData<{ settings?: Record<string, string> }>(session.request, '/api/v1/user/settings', { signal: controller.signal })
      .then((response) => {
        if (!controller.signal.aborted) setDeleteFiles(response.settings?.['chat.delete_conversation_files_by_default'] === 'true');
      }, () => undefined)
      .finally(() => { if (!controller.signal.aborted) setPreparingDelete(false); });
    return () => controller.abort();
  }, [session.request, stage]);

  const shareKnown = 'shareStatus' in item;
  useEffect(() => {
    if (!canShare || shareKnown || stage !== 'transfer') return;
    const controller = new AbortController();
    const path = `/api/v1/conversations/${encodeURIComponent(id)}/share`;
    void requestData<ConversationShareResponse>(session.request, path, { signal: controller.signal }).then((share) => {
      if (!controller.signal.aborted) setLatestShareActive(share.status === 'active' && Boolean(share.shareID.trim()));
    }, () => undefined);
    return () => controller.abort();
  }, [canShare, id, session.request, shareKnown, stage]);

  const run = async (fallback: string, operation: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await operation();
      onClose();
    } catch (cause) {
      const current = currentEditValue(cause, 'title');
      if (current !== undefined) {
        setCurrentTitle(current);
        setError('会话标题已在其他客户端更新。你的草稿已保留。');
      } else {
        setError(cause instanceof Error ? cause.message : fallback);
      }
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const mutate = (fallback: string, operation: () => Promise<ConversationResponse | boolean>, change: Change = 'mutation') =>
    void run(fallback, async () => {
      const updated = await operation();
      if (!updated) throw new Error(fallback);
      onChanged(id, typeof updated === 'object' ? updated : undefined, change);
    });
  const renameConversation = () => {
    const title = rename.trim();
    if (title && (currentTitle !== undefined || title !== expectedTitle)) {
      mutate('重新命名失败，请重试。', () => actions.renameConversation(id, title, currentTitle ?? expectedTitle));
    }
    else close();
  };
  const keepCurrentTitle = () => {
    close();
    if (currentTitle !== undefined) void actions.refreshConversation(id).then((updated) => { if (updated) onChanged(id, updated, 'mutation'); });
  };
  const inlineStatus = <>
    {busy && <ActivityIndicator accessible accessibilityLabel="处理中" color={colors.muted} style={styles.progress} />}
    {error ? <Text accessibilityRole="alert" style={[styles.status, { color: colors.danger }]}>{error}</Text> : null}
  </>;
  const inputStyle = [styles.input, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.background }];

  if (stage === 'rename') return <Panel title="重新命名" colors={colors} onClose={close}>
    <TextInput autoFocus selectTextOnFocus accessibilityLabel="新的会话名称" placeholder="请输入新的会话名称" placeholderTextColor={colors.subtle}
      value={rename} onChangeText={setRename} maxLength={240} editable={!busy} returnKeyType="done" onSubmitEditing={renameConversation} style={inputStyle} />
    <MenuRow icon={Sparkles} label="自动命名" colors={colors} disabled={busy} onPress={() => mutate('自动命名失败，请重试。', () => actions.regenerateTitle(id))} />
    {inlineStatus}
    {currentTitle !== undefined && <Text selectable style={[styles.status, { color: colors.foreground }]}>当前标题：{currentTitle}</Text>}
    <View style={styles.buttons}>
      <TextButton label={currentTitle === undefined ? '取消' : '保留当前标题'} colors={colors} onPress={keepCurrentTitle} disabled={busy} />
      <TextButton label={currentTitle === undefined ? '保存' : '保存我的标题'} colors={colors} onPress={renameConversation} disabled={busy || !rename.trim()} primary />
    </View>
  </Panel>;

  if (stage === 'labels') return <Panel title="管理标签" colors={colors} onClose={close}>
    <View style={styles.labels}>
      {labels.map((label) => <Pressable accessibilityRole="button" accessibilityLabel={`移除标签 ${label}`} disabled={busy}
        onPress={() => setLabels((current) => current.filter((value) => value !== label))} key={label} style={[styles.chip, { borderColor: colors.border }]}>
        <Text style={{ color: colors.foreground }}>{label}</Text><X size={15} color={colors.muted} />
      </Pressable>)}
    </View>
    {labels.length < 6 && <View style={styles.labelEntry}>
      <TextInput accessibilityLabel="标签名称" placeholder="添加标签" placeholderTextColor={colors.subtle}
        value={labelInput} onChangeText={setLabelInput} maxLength={48} editable={!busy} returnKeyType="done" onSubmitEditing={addLabel}
        style={[inputStyle, styles.labelInput]} />
      <IconButton icon={Plus} label="添加标签" colors={colors} disabled={busy || !validLabel} onPress={addLabel} />
    </View>}
    {inlineStatus}
    <View style={styles.buttons}>
      <TextButton label="取消" colors={colors} onPress={close} disabled={busy} />
      <TextButton label="保存" colors={colors} disabled={busy || Boolean(labelInput.trim() && !validLabel)} primary
        onPress={() => mutate('保存标签失败，请重试。', () => actions.updateConversationLabels(id, validLabel ? [...labels, normalizedInput] : labels))} />
    </View>
  </Panel>;

  if (stage === 'delete') return <Panel title="删除会话" colors={colors} onClose={close}>
    <Text style={[styles.status, { color: colors.foreground }]}>确认删除「{name}」吗？此操作不可撤销。</Text>
    <Pressable accessibilityRole="checkbox" accessibilityLabel="同时删除会话中的文件" accessibilityState={{ checked: deleteFiles }}
      disabled={busy || preparingDelete} onPress={() => setDeleteFiles((current) => !current)} style={styles.checkboxRow}>
      <View style={[styles.checkbox, { borderColor: deleteFiles ? colors.foreground : colors.muted, backgroundColor: deleteFiles ? colors.foreground : 'transparent' }]}>
        {deleteFiles && <Check size={13} color={colors.inverse} />}
      </View>
      <View style={styles.checkboxText}>
        <Text style={{ color: colors.foreground }}>同时删除会话中的文件</Text>
        <Text style={[styles.description, { color: colors.muted }]}>仅删除未被其他会话引用的文件。</Text>
      </View>
    </Pressable>
    {inlineStatus}
    <View style={styles.buttons}>
      <TextButton label="取消" colors={colors} onPress={close} disabled={busy} />
      <TextButton label="删除" colors={colors} danger disabled={busy || preparingDelete}
        onPress={() => mutate('删除会话失败，请重试。', () => actions.deleteConversation(id, deleteFiles, () => onCurrentRemoved(id, true)), 'delete')} />
    </View>
  </Panel>;

  const back = (label: string) => initialStage === 'menu' && <MenuRow icon={ArrowLeft} label={label} colors={colors} disabled={busy} onPress={() => go('menu')} />;
  const more = <ChevronRight size={15} color={colors.muted} />;
  const activeShare = latestShareActive ?? (shareKnown && item.shareStatus === 'active' && Boolean(item.shareID?.trim()));
  const onBack = () => {
    if (pending.current) return;
    if (stage === 'share') go('transfer');
    else if (initialStage === 'menu' && (stage === 'project' || stage === 'transfer')) go('menu');
    else close();
  };
  return <AnchoredMenu getAnchor={getAnchor} dark={dark} colors={colors} stage={stage} onClose={close} onBack={onBack}>
    {stage === 'share' && canShare ? <>
      <MenuRow icon={ArrowLeft} label="分享此对话" colors={colors} disabled={busy} onPress={onBack} />
      <ChatShare conversation={item} request={session.request} origin={session.origin} colors={colors} defaultBranchIDs={defaultBranchIDs}
        onBusyChange={onShareBusy} onClose={close}
        onShareChange={(share) => {
          setLatestShareActive(share.status === 'active' && Boolean(share.shareID?.trim()));
          void actions.refreshConversation(id).then((updated) => { if (updated) onChanged(id, updated, 'share'); });
        }} />
    </> : stage === 'project' ? <>
      {back('移至项目')}
      {[{ publicID: '', name: '默认' }, ...(availableProjects ?? [])].map((project) => <MenuRow icon={Folder} label={project.name} colors={colors}
        key={project.publicID} disabled={busy} accessibilityState={{ selected: (item.projectID || '') === project.publicID }}
        tail={(item.projectID || '') === project.publicID ? <Check size={16} color={colors.accent} /> : undefined}
        onPress={() => {
          if ((item.projectID || '') === project.publicID) close();
          else mutate('移动会话失败，请重试。', () => actions.setConversationProject(id, project.publicID));
        }} />)}
      {!availableProjects && (available.error
        ? <TextButton label="项目加载失败，重试" colors={colors} onPress={() => void available.refresh()} />
        : <ActivityIndicator accessibilityLabel="正在加载项目" color={colors.muted} style={styles.progress} />)}
    </> : stage === 'transfer' ? <>
      {back('分享 & 导出')}
      {canShare && <MenuRow icon={Share2} label={activeShare ? '管理分享' : initialStage === 'transfer' ? '分享此对话' : '分享'}
        colors={colors} disabled={busy} onPress={() => go('share')} />}
      <MenuRow icon={FileJson} label="导出 JSON" colors={colors} disabled={busy} onPress={() => void run('导出对话失败，请重试。', async () => {
        await shareExport(session, await actions.exportConversation(id));
      })} />
      {onScreenshot && <>
        <View style={[styles.separator, { backgroundColor: colors.border }]} />
        <ScreenshotMenuRows colors={colors} disabled={busy} onSelect={onScreenshot} />
      </>}
    </> : <>
      <MenuRow icon={item.isStarred ? StarOff : Star} label={item.isStarred ? '取消星标' : '设为星标'} colors={colors} disabled={busy}
        onPress={() => mutate('更新星标失败，请重试。', () => actions.setConversationStar(id, !item.isStarred))} />
      <MenuRow icon={PencilLine} label="重新命名" colors={colors} disabled={busy} onPress={() => {
        setRename(item.title);
        setExpectedTitle(item.title);
        setCurrentTitle(undefined);
        go('rename');
      }} />
      <MenuRow icon={Tags} label="管理标签" colors={colors} disabled={busy} onPress={() => go('labels')} />
      <MenuRow icon={Folder} label="移至项目" colors={colors} disabled={busy || Boolean(availableProjects && !availableProjects.length && !item.projectID)} tail={more} onPress={() => go('project')} />
      <MenuRow icon={Share2} label="分享 & 导出" colors={colors} disabled={busy} tail={more} onPress={() => go('transfer')} />
      <MenuRow icon={archived ? ArchiveRestore : Archive} label={archived ? '取消归档' : '归档'} colors={colors} disabled={busy}
        onPress={() => mutate(archived ? '取消归档失败，请重试。' : '归档失败，请重试。', () =>
          actions.setConversationArchive(id, !archived, () => onCurrentRemoved(id, false)), 'archive')} />
      <View style={[styles.separator, { backgroundColor: colors.border }]} />
      <MenuRow icon={Trash2} label="删除" colors={colors} danger disabled={busy} onPress={() => go('delete')} />
    </>}
    {stage !== 'share' && inlineStatus}
  </AnchoredMenu>;
}

const styles = StyleSheet.create({
  separator: { height: StyleSheet.hairlineWidth, marginHorizontal: 7, marginVertical: 4 },
  progress: { paddingVertical: 7 },
  status: { marginHorizontal: 8, marginVertical: 7, fontSize: 14 },
  description: { fontSize: 12, marginTop: 3 },
  input: { marginHorizontal: 7, marginVertical: 8, paddingHorizontal: 10, minHeight: 43, borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, fontSize: 14 },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 7, gap: 5 },
  checkboxRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 8, minHeight: 50 },
  checkbox: { width: 20, height: 20, borderRadius: 4, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  checkboxText: { flex: 1 },
  labels: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 7 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 36, paddingHorizontal: 9, borderWidth: StyleSheet.hairlineWidth, borderRadius: 16 },
  labelEntry: { flexDirection: 'row', alignItems: 'center', paddingRight: 7 },
  labelInput: { flex: 1 },
});
