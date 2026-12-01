import { ExternalLink, GitFork, Pencil, Repeat2, Trash2, X } from 'lucide-react-native';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, BackHandler, FlatList, Keyboard, KeyboardAvoidingView, Platform, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChatComposer, type ChatComposerHandle } from '../../composer/chat-composer';
import { composerAttachmentScope, prepareComposerAttachment, uploadComposerAttachment } from '../../composer/composer-api';
import type { ComposerSavedFile, ComposerSendInput } from '../../composer/composer-contract';
import { PictureViewer, type PictureSource } from '../../pictures/PictureViewer';
import type { MobileSession } from '../../session/types';
import { useChatRuntime, type ChatRuntime } from '../runtime/use-chat-runtime';
import type { ChatLocalAttachment, ChatMessage, ChatMessageAttachment, ChatSendInput } from '../runtime/types';
import { ChatHeader } from './chat-header';
import { ChatShare } from './chat-share';
import { ChatSidebar } from './chat-sidebar';
import { IconButton, MenuRow, Panel, TextButton, type PanelAnchor } from './controls';
import { isImageAttachment, MessageRow, type RowActions } from './message-row';
import { ReplyDetails } from './reply-details';
import { RichReader } from './rich-reader';
import { useChatTheme, type ChatTheme } from './theme';
import { AttachmentViewer } from './attachment-viewer';
import { MessageTrace } from './message-trace';
import { clearDisplayedFormulas } from './message-formula';
import { useReplyAudio } from './use-reply-audio';
import { conversationDraftKey, newDraftKey, useChatDrafts } from './use-chat-drafts';

export type ChatScreenProps = { session: MobileSession; onWorkspace: (path: string) => void; onLogout: () => void; initialConversationId?: string; active?: boolean };
type Popup = { kind: 'details' | 'menu' | 'trace'; message: ChatMessage; anchor?: PanelAnchor } | { kind: 'share' } | { kind: 'reader'; content: string }
  | { kind: 'file'; attachment: ChatMessageAttachment } | { kind: 'picture'; source: PictureSource };

function createStreamRegion() {
  let current: ChatMessage | null = null;
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    publish(message: ChatMessage | null) {
      if (message === current) return;
      current = message;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

type StreamRegion = ReturnType<typeof createStreamRegion>;
type RowEnvironment = Pick<React.ComponentProps<typeof MessageRow>, 'actions' | 'colors' | 'origin' | 'accessToken' | 'onEditEnd'>;

const LiveReply = memo(function LiveReply({ stream, environment }: { stream: StreamRegion; environment: RowEnvironment }) {
  const message = useSyncExternalStore(stream.subscribe, stream.read);
  if (!message) return null;
  return <View style={styles.messageWidth}><MessageRow message={message} {...environment} busy speaking={false} editing={false} /></View>;
});

const ChatTimeline = memo(function ChatTimeline({ messages, stream, environment, hasEarlier, loadingEarlier, loadEarlier, loading, busy, speakingID, editID, list }: {
  messages: ChatMessage[]; stream: StreamRegion; environment: RowEnvironment;
  hasEarlier: boolean; loadingEarlier: boolean; loadEarlier: () => void; loading: boolean; busy: boolean; speakingID?: string; editID?: string;
  list: React.RefObject<FlatList<ChatMessage> | null>;
}) {
  const reverse = useMemo(() => messages.slice().reverse(), [messages]);
  const live = useMemo(() => <LiveReply stream={stream} environment={environment} />, [stream, environment]);
  const { colors } = environment;
  const render = useCallback(({ item }: { item: ChatMessage }) => (
    <View style={styles.messageWidth}><MessageRow message={item} {...environment} busy={busy} speaking={item.publicID === speakingID} editing={item.publicID === editID} /></View>
  ), [environment, busy, speakingID, editID]);
  const load = useCallback(() => { if (hasEarlier && !loadingEarlier) loadEarlier(); }, [hasEarlier, loadingEarlier, loadEarlier]);
  if (!messages.length && !busy) return <View style={styles.empty}>
    {loading ? <ActivityIndicator color={colors.muted} /> : <Text style={{ color: colors.muted, fontSize: 17, fontWeight: '500' }}>有什么想聊的？</Text>}
  </View>;
  return <FlatList data={reverse} ref={list} inverted renderItem={render} keyboardShouldPersistTaps="handled" style={styles.timeline}
    keyExtractor={(item) => item.publicID || String(item.id)} initialNumToRender={11} maxToRenderPerBatch={8} windowSize={7}
    contentContainerStyle={styles.timelineContent} ListHeaderComponent={live} onEndReached={load} onEndReachedThreshold={0.35}
    ListFooterComponent={hasEarlier ? <View style={styles.loadEarlier}>{loadingEarlier ? <ActivityIndicator color={colors.muted} /> : <TextButton colors={colors} label="加载更早消息" onPress={load} />}</View> : null} />;
});

const noParams: Record<string, unknown> = {};
const emptySavedFiles: readonly ComposerSavedFile[] = [];
const StableComposer = memo(ChatComposer);

export function ChatScreen({ session, onWorkspace, onLogout, initialConversationId, active = true }: ChatScreenProps) {
  const { colors, dark } = useChatTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tablet = width >= 760;
  const [sidebar, setSidebar] = useState(tablet);
  const [popup, setPopup] = useState<Popup>();
  const [editID, setEditID] = useState<string>();
  const [scope, setScope] = useState(initialConversationId || 'draft');
  const [draftKey, setDraftKey] = useState(initialConversationId ? conversationDraftKey(initialConversationId) : newDraftKey);
  const [temporaryDraft, setTemporaryDraft] = useState('');
  const scopeDraftKeys = useRef(new Map([[scope, draftKey]]));
  const [options, setOptions] = useState<Record<string, Record<string, unknown>>>({});
  const [localError, setLocalError] = useState('');
  const [stream] = useState(createStreamRegion);
  const list = useRef<FlatList<ChatMessage>>(null);
  const composerRef = useRef<ChatComposerHandle>(null);
  const runtime = useChatRuntime(session);
  const { entries, ready: draftsReady, preserve: preserveDrafts, setText: saveDraftText, setFiles: saveDraftFiles, move: moveDraft, discard: discardDraft, consume: consumeDraft, flush: flushDrafts } = useChatDrafts(session, active);
  const audio = useReplyAudio(session, scope, setLocalError);
  const latest = useRef({ runtime, session, audio, scope });
  latest.current = { runtime, session, audio, scope };
  const { conversation, messages, streamingMessage, busy, temporary, openConversation } = runtime;
  const storedDraft = entries[draftKey];
  const draft = temporary ? temporaryDraft : storedDraft?.text || '';
  const firstConversation = useRef<string | undefined>(undefined);
  const forkedFrom = useRef<string | undefined>(undefined);
  const scopesByConversation = useRef(new Map<string, string>());
  const closePopup = useCallback(() => setPopup(undefined), []);
  const stopEdit = useCallback(() => setEditID(undefined), []);
  const activateScope = useCallback((name: string, key: string) => {
    scopeDraftKeys.current.set(name, key);
    setScope(name);
    setDraftKey(key);
  }, []);

  useEffect(() => setSidebar(tablet), [tablet]);
  useEffect(() => clearDisplayedFormulas, []);
  useEffect(() => {
    if (!initialConversationId) { firstConversation.current = undefined; return; }
    if (firstConversation.current !== initialConversationId) {
      firstConversation.current = initialConversationId;
      activateScope(scopesByConversation.current.get(initialConversationId) ?? initialConversationId, conversationDraftKey(initialConversationId));
      void openConversation(initialConversationId);
    }
  }, [activateScope, initialConversationId, openConversation]);

  useLayoutEffect(() => {
    const id = conversation?.publicID;
    if (!id) return;
    const key = conversationDraftKey(id);
    if (forkedFrom.current && id !== forkedFrom.current) {
      forkedFrom.current = undefined;
      scopesByConversation.current.set(id, id);
      activateScope(id, key);
    } else {
      scopesByConversation.current.set(id, scope);
      if (!temporary && draftKey === newDraftKey) {
        scopeDraftKeys.current.set(scope, key);
        moveDraft(draftKey, key);
        setDraftKey(key);
      }
    }
  }, [activateScope, conversation?.publicID, draftKey, moveDraft, scope, temporary]);

  useLayoutEffect(() => { stream.publish(streamingMessage); }, [stream, streamingMessage]);
  const previousStream = useRef<ChatMessage | null>(null);
  useEffect(() => {
    const previous = previousStream.current;
    previousStream.current = streamingMessage;
    if (streamingMessage || !previous || !audio.autoRead) return;
    const completed = messages.at(-1);
    if (completed?.role === 'assistant' && completed.status === 'success' && completed.content && !['image', 'video'].includes(completed.contentType) && (completed.runID === previous.runID || !completed.runID && temporary)) audio.read(completed);
  }, [streamingMessage, messages, audio, temporary]);

  const fetcher = useMemo(() => ((input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, session.origin);
    if (url.origin !== new URL(session.origin).origin || !url.pathname.startsWith('/api/v1/')) return Promise.reject(new Error('请求地址无效'));
    return session.request(`${url.pathname}${url.search}`, init);
  }) as typeof fetch, [session.origin, session.request]);
  const latestFetch = useRef(fetcher);
  latestFetch.current = fetcher;

  function moveToLatest() { requestAnimationFrame(() => list.current?.scrollToOffset({ animated: false, offset: 0 })); }
  const retry = useCallback((message: ChatMessage, continuation = false) => {
    const logic = latest.current.runtime;
    if (logic.busy) return;
    moveToLatest();
    const input = { ...composerRef.current?.generationSettings(), model: logic.selectedModel || message.platformModelName };
    if (continuation) void logic.continueMessage(message, input);
    else void logic.retryMessage(message, input);
  }, []);
  const actions = useMemo<RowActions>(() => ({
    details: (message, anchor) => setPopup({ kind: 'details', message, anchor }),
    menu: (message, anchor) => { Keyboard.dismiss(); setPopup({ kind: 'menu', message, anchor }); },
    retry: (message) => retry(message),
    read: (message) => latest.current.audio.read(message),
    select: (id) => { if (id) { stopEdit(); void latest.current.runtime.selectVersion(id); } },
    rich: (message) => setPopup({ kind: 'reader', content: message.content }),
    image: (uri, name, frame) => setPopup({ kind: 'picture', source: { uri, name, frame } }),
    file: (attachment, frame) => isImageAttachment(attachment)
      ? setPopup({ kind: 'picture', source: { attachment, frame } })
      : setPopup({ kind: 'file', attachment }),
    trace: (message) => setPopup({ kind: 'trace', message }),
    edit: async (message, content, kept, added, resend, signal) => {
      const { runtime: logic, session: activeSession, scope: initialScope } = latest.current;
      const unchanged = kept.length === message.attachmentsList.length && kept.every((file, index) => file === message.attachmentsList[index]) && added.length === 0;
      if (!resend && unchanged) return logic.editMessage(message, content);
      const fileIDs = kept.flatMap((file) => file.fileID ? [file.fileID] : []);
      const attachments: ChatMessageAttachment[] = kept.slice();
      const temporaryAttachments: ChatLocalAttachment[] = [];
      const current = () => initialScope === latest.current.scope && !signal.aborted;
      const policy = { preparationScope: composerAttachmentScope(activeSession.sessionID, initialScope, logic.temporary), current, temporary: logic.temporary };
      for (const local of added) {
        if (logic.temporary) {
          const prepared = await prepareComposerAttachment(activeSession.origin, latestFetch.current, local, signal, policy);
          temporaryAttachments.push(prepared.attachment);
        } else {
          const result = await uploadComposerAttachment(activeSession.origin, latestFetch.current, local, signal, policy);
          fileIDs.push(result.fileID);
          attachments.push({ fileID: result.fileID, fileName: result.fileName || local.name, mimeType: result.mimeType || local.mimeType, sizeBytes: result.sizeBytes });
        }
        if (!current()) return false;
      }
      if (resend) moveToLatest();
      return logic.reviseMessage(message, { ...composerRef.current?.generationSettings(), content, fileIDs, attachments, temporaryAttachments, model: logic.selectedModel }, { resend });
    },
  }), [retry, stopEdit]);

  const environment = useMemo<RowEnvironment>(() => ({ actions, colors, origin: session.origin, accessToken: session.accessToken, onEditEnd: stopEdit }), [actions, colors, session.origin, session.accessToken, stopEdit]);
  const sidebarClose = useCallback(() => setSidebar(false), []);
  const onRename = (title: string) => { if (conversation) void runtime.renameConversation(conversation.publicID, title); };
  const normalPath = conversation ? `/chat?conversation_id=${encodeURIComponent(conversation.publicID)}` : undefined;

  function leave(action: () => void) {
    const commit = () => {
      Keyboard.dismiss(); closePopup(); stopEdit(); setLocalError('');
      audio.stop();
      flushDrafts();
      if (temporary) {
        clearDisplayedFormulas();
        setTemporaryDraft('');
        setOptions((old) => Object.fromEntries(Object.entries(old).filter(([key]) => !key.startsWith(`${scope}/`))));
      }
      forkedFrom.current = undefined;
      action();
    };
    if (temporary && (messages.length || busy || draft.trim() || composerRef.current?.hasPendingContent())) {
      Alert.alert('退出临时对话', '离开后，此临时对话的消息和生成内容将被清除。', [
        { text: '继续对话', style: 'cancel' }, { text: '退出临时对话', style: 'destructive', onPress: commit },
      ]);
    } else commit();
  }

  function newChat(temp = false) {
    if (temp === temporary && !conversation && !messages.length && !busy) {
      if (!tablet) sidebarClose();
      return;
    }
    leave(() => {
      if (!temporary && !preserveDrafts) discardDraft(draftKey);
      activateScope(`${temp ? 'temporary' : 'draft'}-${Date.now()}`, newDraftKey);
      runtime.newConversation(temp);
      if (!tablet) sidebarClose();
    });
  }

  const leaveTemporary = useRef(() => newChat(false));
  leaveTemporary.current = () => newChat(false);
  useEffect(() => {
    if (!temporary) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => { leaveTemporary.current(); return true; });
    return () => listener.remove();
  }, [temporary]);

  function selectChat(id: string) {
    if (id === conversation?.publicID) { if (!tablet) sidebarClose(); return; }
    leave(() => {
      if (!temporary && !preserveDrafts) discardDraft(draftKey);
      activateScope(scopesByConversation.current.get(id) ?? id, conversationDraftKey(id));
      void runtime.openConversation(id);
      if (!tablet) sidebarClose();
    });
  }

  function openWorkspace(path: string) {
    leave(() => {
      if (temporary) {
        activateScope(`draft-${Date.now()}`, newDraftKey);
        runtime.newConversation();
      }
      if (!tablet) sidebarClose();
      onWorkspace(path);
    });
  }

  const changeDraft = useCallback((value: string) => {
    if (temporary) setTemporaryDraft(value);
    else saveDraftText(scopeDraftKeys.current.get(scope) ?? newDraftKey, value);
  }, [saveDraftText, scope, temporary]);
  const changeSavedFiles = useCallback((files: ComposerSavedFile[]) => {
    if (!temporary) saveDraftFiles(scopeDraftKeys.current.get(scope) ?? newDraftKey, files);
  }, [saveDraftFiles, scope, temporary]);
  const modelOptionsKey = `${scope}/${runtime.selectedModel}`;
  const changeOptions = useCallback((value: Record<string, unknown>) => {
    setOptions((old) => ({ ...old, [modelOptionsKey]: value }));
  }, [modelOptionsKey]);
  const send = useCallback(async (input: ComposerSendInput) => {
    const { runtime: logic, scope: submittedScope } = latest.current;
    const settings: Omit<ChatSendInput, 'content'> = { model: input.modelId || logic.selectedModel, controls: input.controls, options: input.options, selectedToolIDs: input.selectedToolIDs, skillIDs: input.skillIDs, knowledgeBaseIDs: input.knowledgeBaseIDs };
    moveToLatest();
    const accepted = await logic.send({ ...settings, content: input.text, attachments: input.attachmentDetails, fileIDs: input.fileIDs, temporaryAttachments: input.attachments });
    if (accepted && !logic.temporary) consumeDraft(scopeDraftKeys.current.get(submittedScope) ?? newDraftKey, input.text, input.fileIDs);
    return accepted;
  }, [consumeDraft]);

  const onFork = (message: ChatMessage) => {
    closePopup();
    stopEdit();
    flushDrafts();
    forkedFrom.current = conversation?.publicID;
    void runtime.forkMessage(message).then((success) => {
      if (success) {
        if (!preserveDrafts) discardDraft(draftKey);
        moveToLatest();
      } else forkedFrom.current = undefined;
    });
  };
  const showToggle = !conversation && (!messages.length || temporary);
  const showShare = Boolean(conversation && (conversation.messageCount > 0 || messages.some((message) => message.id > 0)));
  const chatTitle = temporary ? '临时对话' : conversation?.title || '新对话';
  const error = localError || runtime.error;
  const selection = popup && (popup.kind === 'menu' || popup.kind === 'trace' || popup.kind === 'details') ? popup.message : undefined;
  let message = selection;
  if (selection?.streaming) {
    message = streamingMessage?.runID === selection.runID ? streamingMessage : messages.find((item) => item.runID && item.runID === selection.runID) ?? selection;
  }

  return <View style={[styles.root, { backgroundColor: colors.background, paddingTop: tablet ? 0 : insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.shell}>
      <ChatSidebar colors={colors} dark={dark} tablet={tablet} open={sidebar} session={session} currentID={conversation?.publicID} conversations={runtime.conversations}
        historyLoading={runtime.historyLoading} hasMore={runtime.hasMoreConversations} onLoadMore={() => void runtime.loadMoreConversations()}
        onOpen={() => setSidebar(true)} onClose={sidebarClose} onNew={() => newChat()} onConversation={selectChat} onStar={(id, starred) => void runtime.setConversationStar(id, starred)} onWorkspace={openWorkspace} onLogout={() => leave(onLogout)} />
      <View style={[styles.main, { paddingTop: tablet ? insets.top : 0 }]}>
        <ChatHeader key={scope} colors={colors} title={chatTitle} tablet={tablet} temporary={temporary}
          canRename={Boolean(conversation && !temporary)} canShare={showShare && !temporary} canToggleTemporary={showToggle} readAloud={audio.autoRead}
          onSidebar={() => { Keyboard.dismiss(); setSidebar(true); }} onNew={() => newChat()} onRename={onRename} onShare={() => setPopup({ kind: 'share' })}
          onTemporary={() => newChat(!temporary)} onReadAloud={audio.toggleAutoRead} />
        <ChatTimeline key={scope} messages={messages} stream={stream} environment={environment} hasEarlier={runtime.hasEarlier} loadingEarlier={runtime.loadingEarlier} loadEarlier={runtime.loadEarlier}
          loading={runtime.loading} busy={busy} speakingID={audio.speakingID} editID={editID} list={list} />
        {error && <View style={[styles.error, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Text selectable accessibilityRole="alert" style={{ flex: 1, color: colors.danger, fontSize: 13 }}>{error}</Text>
          <IconButton icon={X} label="关闭错误提示" size={34} colors={colors} onPress={() => { setLocalError(''); runtime.clearError(); }} />
        </View>}
        <View style={[styles.composer, { backgroundColor: colors.background, paddingBottom: insets.bottom }]}>
          <StableComposer ref={composerRef} value={draft} onChangeText={changeDraft} onSend={send} disabled={runtime.loading || !draftsReady} busy={busy} onStop={runtime.stop}
            modelId={runtime.selectedModel} models={runtime.models} onModelChange={runtime.setSelectedModel} params={options[modelOptionsKey] ?? noParams} onParamsChange={changeOptions}
            origin={session.origin} fetcher={fetcher} temporary={temporary} sessionID={session.sessionID} conversationKey={scope} accountKey={`${session.origin}/${session.user.publicID}`}
            preserveDrafts={preserveDrafts}
            savedDraftFiles={!temporary && draftsReady && preserveDrafts ? storedDraft?.files ?? emptySavedFiles : undefined}
            onSavedDraftFilesChange={changeSavedFiles} />
        </View>
      </View>
    </KeyboardAvoidingView>
    {popup?.kind === 'share' && conversation && !temporary && <ChatShare request={session.request} origin={session.origin} conversation={conversation} colors={colors} onClose={closePopup}
      defaultMessageIDs={!runtime.hasEarlier ? messages.filter((item) => item.id > 0).map((item) => item.publicID) : undefined} />}
    {popup?.kind === 'details' && message && <ReplyDetails message={message} session={session} conversationID={conversation?.publicID} colors={colors} onClose={closePopup} anchor={popup.anchor} />}
    {popup?.kind === 'trace' && message && <MessageTrace message={message} runtime={runtime} colors={colors} origin={session.origin} onClose={closePopup}
      onReadRich={(content) => setPopup({ kind: 'reader', content })} onImage={actions.image} />}
    {popup?.kind === 'menu' && message && <MessageMenu colors={colors} message={message} temporary={temporary} busy={busy} runtime={runtime} onClose={closePopup} anchor={popup.anchor}
      onEdit={() => { closePopup(); setEditID(message.publicID); }} onContinue={() => { closePopup(); retry(message, true); }} onFork={() => onFork(message)}
      onOpenWeb={normalPath ? () => openWorkspace(normalPath) : undefined} />}
    {popup?.kind === 'reader' && <RichReader content={popup.content} colors={colors} dark={dark} onClose={closePopup} onOpenWeb={normalPath ? () => openWorkspace(normalPath) : undefined} />}
    {popup?.kind === 'file' && <AttachmentViewer attachment={popup.attachment} session={session} colors={colors} onClose={closePopup} onWorkspace={openWorkspace} />}
    {popup?.kind === 'picture' && <PictureViewer source={popup.source} session={session} onClose={closePopup} onAsk={(attachment) => composerRef.current?.attachAndFocus(attachment)} />}
  </View>;
}

function MessageMenu({ message, colors, temporary, busy, runtime, onClose, onEdit, onContinue, onFork, onOpenWeb, anchor }: {
  message: ChatMessage; colors: ChatTheme; temporary: boolean; busy: boolean; runtime: ChatRuntime;
  onClose: () => void; onEdit: () => void; onContinue: () => void; onFork: () => void; onOpenWeb?: () => void; anchor?: PanelAnchor;
}) {
  const user = message.role === 'user';
  const editable = !busy && !message.streaming && Boolean(message.publicID);
  return <Panel title={user ? '消息操作' : '回复操作'} colors={colors} onClose={onClose} anchor={anchor} anchorWidth={245} align={user ? 'end' : 'start'}>
    <MenuRow icon={Pencil} label={user ? '编辑消息' : '编辑回复'} colors={colors} disabled={!editable} onPress={onEdit} />
    {!user && message.status === 'interrupted' && <MenuRow icon={Repeat2} label="继续生成" colors={colors} disabled={!editable} onPress={onContinue} />}
    {!temporary && <MenuRow icon={GitFork} label="从此处新建分支" colors={colors} disabled={!editable} onPress={onFork} />}
    {onOpenWeb && <MenuRow icon={ExternalLink} label="在网页版对话中打开" colors={colors} onPress={onOpenWeb} />}
    {!temporary && <MenuRow icon={Trash2} label={user ? '删除消息' : '删除回复'} colors={colors} danger disabled={!editable} onPress={() => {
      onClose();
      Alert.alert(user ? '删除消息' : '删除回复', '确定删除这条内容？', [
        { text: '取消', style: 'cancel' }, { text: '删除', style: 'destructive', onPress: () => void runtime.deleteMessage(message) },
      ]);
    }} />}
  </Panel>;
}

const styles = StyleSheet.create({
  root: { flex: 1 }, shell: { flex: 1, flexDirection: 'row', minHeight: 0 }, main: { flex: 1, minWidth: 0, minHeight: 0 },
  timeline: { flex: 1 }, timelineContent: { flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: 18, paddingVertical: 15 },
  messageWidth: { width: '100%', maxWidth: 840, alignSelf: 'center' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' }, loadEarlier: { alignItems: 'center', minHeight: 42, justifyContent: 'center' },
  composer: { alignSelf: 'stretch' },
  error: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, marginHorizontal: 12, paddingLeft: 8, paddingVertical: 2 },
});
