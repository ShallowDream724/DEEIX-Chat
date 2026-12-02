import { Clapperboard, GitFork, HatGlasses, Pencil, Repeat2, Trash2, WandSparkles, X } from 'lucide-react-native';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, BackHandler, FlatList, Keyboard, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChatComposer, type ChatComposerHandle } from '../../composer/chat-composer';
import { ComposerAnchorRegion, ModelPopoverHost } from '../../composer/model-popover';
import { composerAttachmentScope, prepareComposerAttachment, uploadComposerAttachment } from '../../composer/composer-api';
import type { ComposerSavedFile, ComposerSendInput } from '../../composer/composer-contract';
import { PictureViewer, type PictureSource } from '../../pictures/PictureViewer';
import type { MobileSession } from '../../session/types';
import { useMobileCapabilities } from '../../session/use-mobile-capabilities';
import { useNativeUserSettings } from '../../settings/api';
import { notifyChatCompletion, useNativeCompletionNotifications } from '../../settings/completion-notifications';
import { resolveChatDisplay } from '../../settings/display';
import { useChatRuntime, type ChatRuntime } from '../runtime/use-chat-runtime';
import type { ChatLocalAttachment, ChatMessage, ChatMessageAttachment, ChatSendInput } from '../runtime/types';
import { imageEditModel, videoExtensionModel } from '../runtime/media';
import type { UpstreamDebug } from '../runtime/upstream-debug';
import { ChatHeader } from './chat-header';
import { ChatSidebar } from './chat-sidebar';
import { AnchoredMenu } from './anchored-menu';
import { ConversationActions } from './conversation-actions';
import { ConversationScreenshot, ScreenshotMenuRows, type ScreenshotMode } from './conversation-screenshot';
import { IconButton, MenuRow, Panel, TextButton, type PanelAnchor } from './controls';
import { isImageAttachment, MessageRow, type RowActions } from './message-row';
import { ReplyDetails } from './reply-details';
import { UpstreamDebugPanel } from './upstream-debug-panel';
import { RichReader } from './rich-reader';
import { useChatTheme, type ChatTheme } from './theme';
import { AttachmentViewer } from './attachment-viewer';
import { clearDisplayedFormulas } from './message-formula';
import { useReplyAudio } from './use-reply-audio';
import { conversationDraftKey, newDraftKey, projectDraftKey, useChatDrafts } from './use-chat-drafts';

export type ChatScreenProps = {
  session: MobileSession; onWorkspace: (path: string) => void; onLogout: () => void; active?: boolean;
  initialConversationId?: string; initialConversationProject?: ConversationProjectResponse; initialProject?: ConversationProjectResponse;
};
type Popup = { kind: 'menu'; message: ChatMessage; anchor?: PanelAnchor } | { kind: 'details'; message: ChatMessage; anchor: React.RefObject<View | null> } | { kind: 'reader'; content: string }
  | { kind: 'file'; attachment: ChatMessageAttachment } | { kind: 'picture'; source: PictureSource; generated?: { file: ChatMessageAttachment; model: string } }
  | { kind: 'debug'; details: UpstreamDebug; requestID?: string }
  | { kind: 'conversation-menu'; stage: 'menu' | 'transfer'; getAnchor: () => View | null }
  | { kind: 'screenshot'; mode: ScreenshotMode };
const temporaryNotice = '此对话不会出现在你的历史记录中，离开对话后数据将被清除。';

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
type RowEnvironment = Pick<React.ComponentProps<typeof MessageRow>, 'actions' | 'colors' | 'origin' | 'accessToken' | 'onEditEnd' | 'display' | 'temporary'>;

const LiveReply = memo(function LiveReply({ stream, environment }: { stream: StreamRegion; environment: RowEnvironment }) {
  const message = useSyncExternalStore(stream.subscribe, stream.read);
  if (!message) return null;
  return <View style={[styles.messageWidth, { maxWidth: environment.display.maxWidth }]}><MessageRow message={message} {...environment} busy speaking={false} editing={false} /></View>;
});

const ChatTimeline = memo(function ChatTimeline({ active, messages, stream, environment, hasEarlier, loadingEarlier, loadEarlier, loading, busy, speakingID, editID, list }: {
  active: boolean;
  messages: ChatMessage[]; stream: StreamRegion; environment: RowEnvironment;
  hasEarlier: boolean; loadingEarlier: boolean; loadEarlier: () => void; loading: boolean; busy: boolean; speakingID?: string; editID?: string;
  list: React.RefObject<FlatList<ChatMessage> | null>;
}) {
  const reverse = useMemo(() => messages.slice().reverse(), [messages]);
  const live = useMemo(() => <LiveReply stream={stream} environment={environment} />, [stream, environment]);
  const { colors } = environment;
  const render = useCallback(({ item }: { item: ChatMessage }) => (
    <View style={[styles.messageWidth, { maxWidth: environment.display.maxWidth }]}><MessageRow message={item} {...environment} busy={busy} speaking={item.publicID === speakingID} editing={item.publicID === editID} /></View>
  ), [environment, busy, speakingID, editID]);
  const load = useCallback(() => { if (active && hasEarlier && !loadingEarlier) loadEarlier(); }, [active, hasEarlier, loadingEarlier, loadEarlier]);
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

export function ChatScreen({ session, onWorkspace, onLogout, initialConversationId, initialConversationProject, initialProject, active = true }: ChatScreenProps) {
  const { colors, dark } = useChatTheme();
  const { sharing, billingGating } = useMobileCapabilities(session);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tablet = width >= 760;
  const [sidebarPreference, setSidebar] = useState<boolean>();
  const sidebar = sidebarPreference ?? tablet;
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
  const { settings, loaded: settingsLoaded, refreshIfStale: refreshSettings } = useNativeUserSettings(session);
  const display = useMemo(() => resolveChatDisplay(session.user.appearancePreferences, settings), [session.user.appearancePreferences, settings]);
  useEffect(() => { if (active) void refreshSettings(); }, [active, refreshSettings]);
  const runtime = useChatRuntime(session, settings['chat.default_model'], active);
  const preserve = settingsLoaded ? settings['chat.preserve_conversation_drafts'] !== 'false' : undefined;
  const { entries, ready: draftsReady, preserve: preserveDrafts, setText: saveDraftText, setFiles: saveDraftFiles, move: moveDraft, discard: discardDraft, consume: consumeDraft, flush: flushDrafts } = useChatDrafts(session, active, preserve);
  const audio = useReplyAudio(session, scope, setLocalError);
  const { enabled: completionNotifications } = useNativeCompletionNotifications(session);
  const latest = useRef({ runtime, session, audio, scope });
  latest.current = { runtime, session, audio, scope };
  const { conversation, messages, streamingMessage, busy, temporary, project } = runtime;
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
  const requestedConversation = useRef(selectChat);
  requestedConversation.current = selectChat;
  const requestedProject = useRef(newChat);
  requestedProject.current = newChat;

  useEffect(() => clearDisplayedFormulas, []);
  useEffect(() => {
    if (!initialConversationId) { firstConversation.current = undefined; return; }
    if (firstConversation.current !== initialConversationId) {
      firstConversation.current = initialConversationId;
      requestedConversation.current(initialConversationId, initialConversationProject);
    }
  }, [initialConversationId, initialConversationProject]);
  useEffect(() => {
    if (initialProject) requestedProject.current(false, initialProject);
  }, [initialProject]);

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
      if (!temporary && (draftKey === newDraftKey || draftKey.startsWith('project:'))) {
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
    if (streamingMessage || !previous) return;
    const completed = messages.at(-1);
    if (completed?.role !== 'assistant' || completed.status !== 'success' || !(completed.runID === previous.runID || !completed.runID && temporary)) return;
    notifyChatCompletion(session, completed.runID || completed.publicID, completionNotifications);
    if (audio.autoRead && completed.content && !['image', 'video'].includes(completed.contentType)) audio.read(completed);
  }, [streamingMessage, messages, audio, completionNotifications, session, temporary]);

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
    file: (attachment, frame, message) => isImageAttachment(attachment)
      ? setPopup({ kind: 'picture', source: { attachment, frame },
        generated: attachment.fileID && message?.role === 'assistant' && message.status === 'success' ? { file: attachment, model: message.platformModelName } : undefined })
      : setPopup({ kind: 'file', attachment }),
    getMessageTrace: (id, signal) => latest.current.runtime.getMessageTrace(id, signal),
    getToolCallDetail: (runID, callID, signal) => latest.current.runtime.getToolCallDetail(runID, callID, signal),
    debug: (details, requestID) => setPopup({ kind: 'debug', details, requestID }),
    edit: async (message, content, kept, added, resend, signal, expectedContent) => {
      const { runtime: logic, session: activeSession, scope: initialScope } = latest.current;
      const unchanged = kept.length === message.attachmentsList.length && kept.every((file, index) => file === message.attachmentsList[index]) && added.length === 0;
      if (!resend && unchanged) return logic.editMessage(message, content, expectedContent);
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
      return logic.reviseMessage(message, { ...composerRef.current?.generationSettings(), content, fileIDs, attachments, temporaryAttachments, model: logic.selectedModel }, { resend, expectedContent });
    },
  }), [retry, stopEdit]);

  const environment = useMemo<RowEnvironment>(() => ({ actions, colors, origin: session.origin, accessToken: session.accessToken, onEditEnd: stopEdit, display, temporary }),
    [actions, colors, display, session.origin, session.accessToken, stopEdit, temporary]);
  const sidebarClose = useCallback(() => setSidebar(false), []);

  function leave(action: () => void) {
    const commit = () => {
      composerRef.current?.cancelVoice();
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

  function newChat(temp = false, nextProject?: ConversationProjectResponse) {
    if (temp === temporary && project?.publicID === nextProject?.publicID && !conversation && !messages.length && !busy) {
      if (!tablet) sidebarClose();
      return;
    }
    leave(() => {
      if (!temporary && !preserveDrafts) discardDraft(draftKey);
      activateScope(`${temp ? 'temporary' : 'draft'}-${Date.now()}`, nextProject && !temp ? projectDraftKey(nextProject.publicID) : newDraftKey);
      runtime.newConversation(temp, nextProject);
      if (!tablet) sidebarClose();
    });
  }

  const leaveTemporary = useRef(() => newChat(false));
  leaveTemporary.current = () => newChat(false);
  useEffect(() => {
    if (!active || !temporary) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => { leaveTemporary.current(); return true; });
    return () => listener.remove();
  }, [active, temporary]);

  function selectChat(id: string, nextProject?: ConversationProjectResponse) {
    if (id === conversation?.publicID) { if (!tablet) sidebarClose(); return; }
    leave(() => {
      if (!temporary && !preserveDrafts) discardDraft(draftKey);
      activateScope(scopesByConversation.current.get(id) ?? id, conversationDraftKey(id));
      void runtime.openConversation(id, nextProject);
      if (!tablet) sidebarClose();
    });
  }

  function leaveRemovedConversation(id: string, deleted: boolean) {
    composerRef.current?.cancelVoice();
    Keyboard.dismiss();
    closePopup();
    stopEdit();
    setLocalError('');
    audio.stop();
    if (!deleted && !preserveDrafts) discardDraft(conversationDraftKey(id));
    flushDrafts();
    activateScope(`draft-${Date.now()}`, newDraftKey);
  }

  function discardDeletedConversation(id: string) {
    discardDraft(conversationDraftKey(id));
    scopesByConversation.current.delete(id);
  }

  function openWorkspace(path: string) {
    composerRef.current?.cancelVoice();
    Keyboard.dismiss();
    closePopup();
    audio.stop();
    flushDrafts();
    if (!tablet) sidebarClose();
    onWorkspace(path);
  }

  const changeDraft = useCallback((value: string) => {
    if (temporary) setTemporaryDraft(value);
    else saveDraftText(scopeDraftKeys.current.get(scope) ?? newDraftKey, value);
  }, [saveDraftText, scope, temporary]);
  const changeSavedFiles = useCallback((files: ComposerSavedFile[]) => {
    if (!temporary) saveDraftFiles(scopeDraftKeys.current.get(scope) ?? newDraftKey, files);
  }, [saveDraftFiles, scope, temporary]);
  const reuseModelOptions = settings['chat.reuse_model_options'] !== 'false';
  const modelOptionsKey = `${reuseModelOptions && !temporary ? 'account' : scope}/${runtime.selectedModel}`;
  const changeOptions = useCallback((value: Record<string, unknown>) => {
    setOptions((old) => ({ ...old, [modelOptionsKey]: value }));
  }, [modelOptionsKey]);
  const send = useCallback(async (input: ComposerSendInput) => {
    const { runtime: logic, scope: submittedScope } = latest.current;
    const settings: Omit<ChatSendInput, 'content'> = { model: input.modelId || logic.selectedModel, controls: input.controls, options: input.options, selectedToolIDs: input.selectedToolIDs, skillIDs: input.skillIDs, knowledgeBaseIDs: input.knowledgeBaseIDs };
    moveToLatest();
    const accepted = await logic.send({ ...settings, content: input.text, attachments: input.attachmentDetails, fileIDs: input.fileIDs, temporaryAttachments: input.attachments });
    if (accepted && !logic.temporary && !input.keepDraft) consumeDraft(scopeDraftKeys.current.get(submittedScope) ?? newDraftKey, input.text, input.fileIDs);
    return accepted;
  }, [consumeDraft]);

  const onFork = (message: ChatMessage) => {
    composerRef.current?.cancelVoice();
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
  const canScreenshot = messages.some((item) => !item.streaming && (item.role === 'assistant' || item.role === 'user') && Boolean(item.publicID));
  const screenshot = (mode: ScreenshotMode) => setPopup({ kind: 'screenshot', mode });
  const chatTitle = temporary ? '临时对话' : conversation?.title || project?.name || '新对话';
  const error = localError || runtime.error;
  const failure = localError ? undefined : runtime.errorContext;
  const debug = failure?.debug;
  const generatedImage = popup?.kind === 'picture' ? popup.generated : undefined;
  const imageEditor = generatedImage && !temporary && !busy ? imageEditModel(runtime.models, generatedImage.model, runtime.selectedModel) : undefined;
  const reuseMedia = (file: ChatMessageAttachment, model: string, replace: boolean) => {
    if (file.fileID && !composerRef.current?.reuseMediaFile({
      fileID: file.fileID, fileName: file.fileName, mimeType: replace ? 'video/mp4' : imageMime(file), sizeBytes: file.sizeBytes,
    }, model, replace)) setLocalError('暂时无法将附件带入输入框。');
  };
  const selection = popup && (popup.kind === 'menu' || popup.kind === 'details') ? popup.message : undefined;
  let message = selection;
  if (selection?.streaming) {
    message = streamingMessage?.runID === selection.runID ? streamingMessage : messages.find((item) => item.runID && item.runID === selection.runID) ?? selection;
  }

  return <View style={[styles.root, { backgroundColor: colors.background, paddingTop: tablet ? 0 : insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.shell}>
      <ChatSidebar colors={colors} dark={dark} tablet={tablet} open={sidebar} active={active} session={session} currentID={conversation?.publicID} conversations={runtime.conversations}
        historyLoading={runtime.historyLoading} hasMore={runtime.hasMoreConversations} actions={runtime} onLoadMore={() => void runtime.loadMoreConversations()}
        onOpen={() => setSidebar(true)} onClose={sidebarClose} onNew={() => newChat()} onConversation={selectChat}
        onProjectChat={(next) => newChat(false, next)}
        onCurrentRemoved={leaveRemovedConversation} onDeleted={discardDeletedConversation} onWorkspace={openWorkspace} onLogout={() => leave(onLogout)} />
      <View style={[styles.main, { paddingTop: tablet ? insets.top : 0 }]}>
        <ModelPopoverHost>
        <ChatHeader key={scope} colors={colors} title={chatTitle} tablet={tablet} temporary={temporary}
          canToggleTemporary={showToggle} readAloud={audio.autoRead}
          rename={active && conversation && !temporary ? { id: conversation.publicID, title: conversation.title, save: runtime.renameConversation, refresh: runtime.refreshConversation } : undefined}
          onSidebar={() => { Keyboard.dismiss(); setSidebar(true); }} onNew={() => newChat(false, project)}
          onConversationMenu={conversation && !temporary ? (getAnchor) => { Keyboard.dismiss(); setPopup({ kind: 'conversation-menu', stage: 'menu', getAnchor }); } : undefined}
          onShareMenu={conversation || canScreenshot ? (getAnchor) => { Keyboard.dismiss(); setPopup({ kind: 'conversation-menu', stage: 'transfer', getAnchor }); } : undefined}
          onTemporary={() => newChat(!temporary)} onReadAloud={audio.toggleAutoRead} />
        <ChatTimeline key={scope} active={active} messages={messages} stream={stream} environment={environment} hasEarlier={runtime.hasEarlier} loadingEarlier={runtime.loadingEarlier} loadEarlier={runtime.loadEarlier}
          loading={runtime.loading} busy={busy} speakingID={audio.speakingID} editID={editID} list={list} />
        {error && <View style={[styles.error, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <View style={styles.errorBody}>
            <Text selectable accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13 }}>{error}</Text>
            {failure?.requestID && <Text selectable style={{ color: colors.muted, fontSize: 11 }}>错误 ID · {failure.requestID}</Text>}
            {debug && <View style={styles.errorAction}><TextButton colors={colors} label="查看上游请求详情"
              onPress={() => actions.debug(debug, failure.requestID)} /></View>}
          </View>
          <IconButton icon={X} label="关闭错误提示" size={34} colors={colors} onPress={() => { setLocalError(''); runtime.clearError(); }} />
        </View>}
        <ComposerAnchorRegion style={[styles.composer, { backgroundColor: colors.background, paddingBottom: insets.bottom }]}>
          <StableComposer ref={composerRef} value={draft} onChangeText={changeDraft} onSend={send} disabled={runtime.loading || !draftsReady} busy={busy} onStop={runtime.stop}
            modelId={runtime.selectedModel} models={runtime.models} onModelChange={runtime.setSelectedModel} params={options[modelOptionsKey] ?? noParams} onParamsChange={changeOptions}
            origin={session.origin} fetcher={fetcher} temporary={temporary} session={session} sessionID={session.sessionID} conversationKey={scope} accountKey={`${session.origin}/${session.user.publicID}`}
            preserveDrafts={preserveDrafts}
            reuseModelOptions={reuseModelOptions} billingEnabled={billingGating}
            restoreDraftOnFailure={settings['chat.restore_draft_on_failure'] !== 'false'}
            submitWithEnter={settings['chat.send_on_enter'] === 'enter'}
            heightPreference={settings['chat.input_height']}
            voiceEnabled={active}
            savedDraftFiles={!temporary && draftsReady && preserveDrafts ? storedDraft?.files ?? emptySavedFiles : undefined}
            onSavedDraftFilesChange={changeSavedFiles} />
          {temporary && <Pressable accessibilityRole="button" accessibilityHint="查看临时对话说明"
            onPress={() => Alert.alert('临时对话', temporaryNotice, [{ text: '知道了' }])}
            style={({ pressed }) => [styles.temporaryNotice, { backgroundColor: pressed ? colors.bubble : 'transparent' }]}>
            <HatGlasses size={14} color={colors.muted} />
            <Text style={[styles.temporaryText, { color: colors.muted }]}>{temporaryNotice}</Text>
          </Pressable>}
        </ComposerAnchorRegion>
        {popup?.kind === 'details' && message && <ReplyDetails message={message} session={session} conversationID={conversation?.publicID} colors={colors} onClose={closePopup} anchor={popup.anchor} display={display}
          catalogIcon={runtime.models.find((entry) => entry.platformModelName === message.platformModelName)?.icon} />}
        </ModelPopoverHost>
      </View>
    </KeyboardAvoidingView>
    {popup?.kind === 'conversation-menu' && (conversation && !temporary
      ? <ConversationActions key={`${conversation.publicID}:${popup.stage}`} item={conversation} getAnchor={popup.getAnchor} initialStage={popup.stage}
        actions={runtime} session={session} canShare={sharing} colors={colors} dark={dark} onClose={closePopup}
        onChanged={(id, _, change) => { if (change === 'delete') discardDeletedConversation(id); }}
        onCurrentRemoved={leaveRemovedConversation} onScreenshot={canScreenshot ? screenshot : undefined}
        defaultMessageIDs={!runtime.hasEarlier ? messages.filter((item) => item.id > 0).map((item) => item.publicID) : undefined} />
      : canScreenshot ? <AnchoredMenu getAnchor={popup.getAnchor} stage="screenshot" dark={dark} colors={colors} onClose={closePopup}>
        <ScreenshotMenuRows colors={colors} onSelect={screenshot} />
      </AnchoredMenu> : null)}
    {popup?.kind === 'screenshot' && <ConversationScreenshot mode={popup.mode} title={chatTitle} session={session} messages={messages} temporary={temporary}
      colors={colors} hasEarlier={runtime.hasEarlier} loadingEarlier={runtime.loadingEarlier} onLoadEarlier={runtime.loadEarlier} onClose={closePopup} />}
    {popup?.kind === 'debug' && <UpstreamDebugPanel details={popup.details} requestID={popup.requestID} colors={colors} onClose={closePopup} />}
    {popup?.kind === 'menu' && message && <MessageMenu colors={colors} message={message} temporary={temporary} busy={busy} runtime={runtime} onClose={closePopup} anchor={popup.anchor}
      onEdit={() => { closePopup(); setEditID(message.publicID); }} onContinue={() => { closePopup(); retry(message, true); }} onFork={() => onFork(message)}
      onReuse={(file, model, replace) => {
        closePopup();
        reuseMedia(file, model, replace);
      }} />}
    {popup?.kind === 'reader' && <RichReader content={popup.content} colors={colors} dark={dark} onClose={closePopup} />}
    {popup?.kind === 'file' && <AttachmentViewer attachment={popup.attachment} session={session} colors={colors} onClose={closePopup} onWorkspace={openWorkspace} />}
    {popup?.kind === 'picture' && <PictureViewer source={popup.source} session={session} onClose={closePopup}
      onAsk={(attachment) => composerRef.current?.attachAndFocus(attachment)}
      onModelEdit={generatedImage && imageEditor ? () => reuseMedia(generatedImage.file, imageEditor.platformModelName, false) : undefined} />}
  </View>;
}

function imageMime(file: ChatMessageAttachment) {
  if (file.mimeType?.startsWith('image/')) return file.mimeType;
  const extension = file.fileName.split('.').at(-1)?.toLowerCase();
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  return extension && /^(?:apng|avif|gif|heic|heif|png|webp)$/.test(extension) ? `image/${extension}` : 'image/png';
}

function MessageMenu({ message, colors, temporary, busy, runtime, onClose, onEdit, onContinue, onFork, onReuse, anchor }: {
  message: ChatMessage; colors: ChatTheme; temporary: boolean; busy: boolean; runtime: ChatRuntime;
  onClose: () => void; onEdit: () => void; onContinue: () => void; onFork: () => void; anchor?: PanelAnchor;
  onReuse: (file: ChatMessageAttachment, model: string, replace: boolean) => void;
}) {
  const user = message.role === 'user';
  const editable = !busy && !message.streaming && Boolean(message.publicID);
  const generated = !user && !temporary && message.status === 'success';
  const editModel = generated ? imageEditModel(runtime.models, message.platformModelName, runtime.selectedModel) : undefined;
  const extensionModel = generated && message.contentType === 'video' ? videoExtensionModel(runtime.models, message.platformModelName) : undefined;
  const images = editModel ? message.attachmentsList.filter((file) => file.fileID && isImageAttachment(file)) : [];
  const videos = extensionModel ? message.attachmentsList.filter((file) => file.fileID && (file.mimeType === 'video/mp4' || /\.mp4$/i.test(file.fileName))) : [];
  return <Panel title={user ? '消息操作' : '回复操作'} colors={colors} onClose={onClose} anchor={anchor} anchorWidth={245} align={user ? 'end' : 'start'}>
    <MenuRow icon={Pencil} label={user ? '编辑消息' : '编辑回复'} colors={colors} disabled={!editable} onPress={onEdit} />
    {!user && message.status === 'interrupted' && <MenuRow icon={Repeat2} label="继续生成" colors={colors} disabled={!editable} onPress={onContinue} />}
    {editModel && images.map((file) => <MenuRow key={file.fileID} icon={WandSparkles}
      label={images.length === 1 ? '编辑图片' : `编辑图片 · ${file.fileName}`} colors={colors} disabled={!editable}
      onPress={() => onReuse(file, editModel.platformModelName, false)} />)}
    {extensionModel && videos.map((file) => <MenuRow key={file.fileID} icon={Clapperboard}
      label={videos.length === 1 ? '续接视频' : `续接视频 · ${file.fileName}`} colors={colors} disabled={!editable}
      onPress={() => onReuse(file, extensionModel.platformModelName, true)} />)}
    {!temporary && <MenuRow icon={GitFork} label="从此处新建分支" colors={colors} disabled={!editable} onPress={onFork} />}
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
  messageWidth: { width: '100%', alignSelf: 'center' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' }, loadEarlier: { alignItems: 'center', minHeight: 42, justifyContent: 'center' },
  composer: { alignSelf: 'stretch' },
  error: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, marginHorizontal: 12, paddingLeft: 8, paddingVertical: 2 },
  errorBody: { flex: 1, gap: 3 },
  errorAction: { alignSelf: 'flex-start' },
  temporaryNotice: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 9, borderRadius: 7 },
  temporaryText: { fontSize: 11, lineHeight: 17, flexShrink: 1 },
});
import type { ConversationProjectResponse } from '@deeix/api-contract';
