import { Check, Clapperboard, GitFork, HatGlasses, PanelLeft, Pencil, Plus, Repeat2, Trash2, WandSparkles, X } from 'lucide-react-native';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Alert, Animated, BackHandler, FlatList, Image, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { GestureResponderEvent, NativeScrollEvent, NativeSyntheticEvent, NativeTouchEvent, ScrollViewProps, ViewToken } from 'react-native';
import { ChatComposer, type ChatComposerHandle } from '../../composer/chat-composer';
import { ComposerAnchorRegion, ModelPopover, ModelPopoverHost } from '../../composer/model-popover';
import { composerAttachmentScope, prepareComposerAttachment, uploadComposerAttachment } from '../../composer/composer-api';
import type { ComposerSavedFile, ComposerSendInput } from '../../composer/composer-contract';
import { PictureViewer, type PictureSource } from '../../pictures/PictureViewer';
import type { MobileSession } from '../../session/types';
import { useMobileCapabilities } from '../../session/use-mobile-capabilities';
import { useNativeUserSettings } from '../../settings/api';
import { resolveChatSendShortcut } from '../../settings/chat-send-shortcut';
import { notifyChatCompletion, useNativeCompletionNotifications } from '../../settings/completion-notifications';
import { resolveChatDisplay } from '../../settings/display';
import { useChatRuntime, type ChatRuntime } from '../runtime/use-chat-runtime';
import type { ChatLocalAttachment, ChatMessage, ChatMessageAttachment, ChatSendInput } from '../runtime/types';
import { imageEditModel, videoExtensionModel } from '../runtime/media';
import type { UpstreamDebug } from '../runtime/upstream-debug';
import { ChatHeader } from './chat-header';
import { ChatSidebar } from './chat-sidebar';
import { AnchoredMenu } from './anchored-menu';
import { TimelinePinContext, TimelineTraceExpansionContext, captureReplyCompletionAnchor, messageKey,
  settleReplyCompletionAnchor, timelineAnchorIndex, type ReplyCompletionAnchor } from './timeline-anchor';
import { createTimelineVisibility, MessageVisibilityContext } from './timeline-visibility';
import { ConversationActions, HistoryActionsContext } from './conversation-actions';
import { isScreenshotMessage, LatestConversationScreenshot, maxScreenshotMessages, ScreenshotMenuRows, ScreenshotPreview, ScreenshotSelectionBar, type ScreenshotMode } from './conversation-screenshot';
import { IconButton, MenuRow, Panel, TextButton, type PanelAnchor } from './controls';
import { isImageAttachment, MessageRow, type RowActions } from './message-row';
import { completedReplyProcess } from './message-trace-model';
import { ReplyDetails } from './reply-details';
import { UpstreamDebugPanel } from './upstream-debug-panel';
import { RichReader } from './rich-reader';
import { useChatTheme, type ChatTheme } from './theme';
import { AttachmentViewer } from './attachment-viewer';
import { clearDisplayedFormulas } from './message-formula';
import { useReplyAudio } from './use-reply-audio';
import { conversationDraftKey, newDraftKey, projectDraftKey, useChatDrafts } from './use-chat-drafts';
import { useChatDrawer } from './use-chat-drawer';

export type ChatScreenProps = {
  session: MobileSession; onWorkspace: (path: string) => void; onLogout: () => void; active?: boolean;
  workspacePanel?: React.ReactNode; onReturnToChat?: () => void;
  initialConversationId?: string; initialConversationProject?: ConversationProjectResponse; initialProject?: ConversationProjectResponse;
};
type Popup = { kind: 'menu'; message: ChatMessage; anchor: React.RefObject<View | null> } | { kind: 'details'; message: ChatMessage; anchor: React.RefObject<View | null> } | { kind: 'reader'; content: string }
  | { kind: 'file'; attachment: ChatMessageAttachment }
  | { kind: 'picture'; source: PictureSource; scope: string; sessionID: string; generated?: { file: ChatMessageAttachment; model: string } }
  | { kind: 'debug'; details: UpstreamDebug; requestID?: string }
  | { kind: 'conversation-menu'; stage: 'menu' | 'transfer'; getAnchor: () => View | null }
  | { kind: 'screenshot-latest'; scope: string }
  | { kind: 'screenshot-preview'; scope: string; messages: ChatMessage[] };
type ScreenshotSelection = { scope: string; selected: ReadonlySet<string> };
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
type RowEnvironment = Pick<React.ComponentProps<typeof MessageRow>, 'actions' | 'colors' | 'session' | 'onEditEnd' | 'display' | 'temporary'>;
const attachmentViewability = { minimumViewTime: 100, viewAreaCoveragePercentThreshold: 1 };

function TimelineMessageResources({ visibility, id, children }: {
  visibility: ReturnType<typeof createTimelineVisibility>; id: string; children: React.ReactNode;
}) {
  const source = useMemo(() => visibility.message(id), [visibility, id]);
  return <MessageVisibilityContext.Provider value={source}>{children}</MessageVisibilityContext.Provider>;
}

const LiveReply = memo(function LiveReply({ stream, environment, active, selecting, speakingID, committedRunID, viewRef }: {
  stream: StreamRegion; environment: RowEnvironment; active: boolean; selecting: boolean; speakingID?: string;
  committedRunID?: string; viewRef: React.RefObject<View | null>;
}) {
  const message = useSyncExternalStore(stream.subscribe, stream.read);
  if (!message || (committedRunID && message.runID === committedRunID)) return null;
  return <View ref={viewRef} collapsable={false} pointerEvents={selecting ? 'none' : 'auto'} accessibilityElementsHidden={selecting}
    importantForAccessibility={selecting ? 'no-hide-descendants' : 'auto'} style={[styles.messageWidth, { maxWidth: environment.display.maxWidth }]}>
    <MessageRow message={message} {...environment} previewEnabled={active} busy speaking={(message.runID || message.publicID) === speakingID} editing={false} />
  </View>;
});

function TimelineScrollView({ anchorKey, ref, ...props }: ScrollViewProps & { anchorKey?: string | null; ref?: React.Ref<ScrollView> }) {
  const anchorIndex = timelineAnchorIndex(props.children, anchorKey);
  return <ScrollView {...props} ref={ref} removeClippedSubviews={anchorIndex === undefined ? props.removeClippedSubviews : false}
    maintainVisibleContentPosition={anchorIndex === undefined ? undefined : { minIndexForVisible: anchorIndex }} />;
}

function timelineContentView(list: FlatList<ChatMessage> | null) {
  const scroll = list?.getNativeScrollRef();
  return scroll && 'getInnerViewRef' in scroll && typeof scroll.getInnerViewRef === 'function'
    ? scroll.getInnerViewRef() as View | null : null;
}

function timelineBounds(list: FlatList<ChatMessage> | null) {
  const scroll = list?.getNativeScrollRef() as View | null | undefined;
  const viewport = scroll?.getBoundingClientRect?.();
  const content = timelineContentView(list)?.getBoundingClientRect?.();
  return viewport?.height && content?.height ? { viewport, content } : undefined;
}

const ChatTimeline = memo(function ChatTimeline({ active, messages, stream, environment, hasEarlier, loadingEarlier, loadEarlier, loading, busy, speakingID, editID, list, selected, onToggle, onBlankTap }: {
  active: boolean;
  messages: ChatMessage[]; stream: StreamRegion; environment: RowEnvironment;
  hasEarlier: boolean; loadingEarlier: boolean; loadEarlier: () => void; loading: boolean; busy: boolean; speakingID?: string; editID?: string;
  list: React.RefObject<FlatList<ChatMessage> | null>;
  selected?: ReadonlySet<string>; onToggle: (id: string) => void;
  onBlankTap?: () => void;
}) {
  const reverse = useMemo(() => messages.slice().reverse(), [messages]);
  const selecting = selected !== undefined;
  const liveView = useRef<View>(null);
  const footerView = useRef<View>(null);
  const snapshot = stream.read();
  const latest = messages.at(-1);
  const committedRunID = latest?.role === 'assistant' && latest.status !== 'pending' && !latest.streaming ? latest.runID : undefined;
  const live = useMemo(() => <LiveReply stream={stream} environment={environment} active={active} selecting={selecting}
    speakingID={speakingID} committedRunID={committedRunID} viewRef={liveView} />,
    [stream, environment, active, selecting, speakingID, committedRunID]);
  const { colors } = environment;
  const [visibility] = useState(createTimelineVisibility);
  const [expandedProcesses] = useState(() => new Set<string>());
  const viewportHeight = useRef(0);
  const [pin, setPin] = useState<{ key: string | null; count: number; reserve: number }>();
  const closing = useRef<{
    pin: NonNullable<typeof pin>; finalHeight?: number; native?: { height: number; offset: number };
  } | undefined>(undefined);
  const [handedOff, setHandedOff] = useState<string>();
  const [completion, setCompletion] = useState<ReplyCompletionAnchor>();
  const layoutPins = useRef<{ completion?: ReplyCompletionAnchor; manual: boolean }>({ manual: false });
  const timelinePadding = styles.timelineContent.paddingVertical;
  if (pin && pin.count !== reverse.length) setPin(undefined);
  if (completion && (committedRunID !== handedOff || (snapshot && snapshot.runID !== handedOff))) setCompletion(undefined);
  if (latest && committedRunID && snapshot?.runID === committedRunID && handedOff !== committedRunID) {
    setHandedOff(committedRunID);
    if (active && completedReplyProcess(latest)) {
      // Read the outgoing header before React mounts the saved cell. Including
      // both in this commit would shift the native start of the saved reply.
      const bounds = timelineBounds(list.current);
      const outgoing = liveView.current?.getBoundingClientRect?.();
      closing.current = undefined;
      setPin(undefined);
      setCompletion(bounds && outgoing ? captureReplyCompletionAnchor(bounds.viewport, bounds.content, outgoing, timelinePadding) : undefined);
    }
  }
  useLayoutEffect(() => {
    layoutPins.current = { completion, manual: Boolean(pin) };
  }, [completion, pin]);
  const settleCompletion = useCallback(() => {
    const { completion, manual } = layoutPins.current;
    if (!completion || manual) return;
    const bounds = timelineBounds(list.current);
    const footer = footerView.current?.getBoundingClientRect?.();
    if (!bounds || !footer?.width) return;
    const next = settleReplyCompletionAnchor(completion, bounds.viewport, bounds.content, footer.top,
      timelinePadding, StyleSheet.hairlineWidth);
    if (next !== completion) setCompletion(current => current === completion ? next : current);
  }, [list, timelinePadding]);
  const tapStart = useRef<NativeTouchEvent | null>(null);
  const momentumTarget = useRef<GestureResponderEvent['currentTarget'] | null>(null);
  const clearTap = () => { tapStart.current = null; };
  const withinTapSlop = (start: NativeTouchEvent, touch: NativeTouchEvent) =>
    start.identifier === touch.identifier && Math.hypot(touch.pageX - start.pageX, touch.pageY - start.pageY) <= 8;
  const blankTapHandlers = onBlankTap && {
    onTouchStart: ({ target, currentTarget, nativeEvent }: GestureResponderEvent) => {
      // Only accept the timeline surface itself. Descendants keep their own touches.
      clearTap();
      if (momentumTarget.current === currentTarget || nativeEvent.touches.length !== 1) return;
      const content = timelineContentView(list.current);
      if (target === currentTarget || (content && target === content)) {
        tapStart.current = nativeEvent;
      }
    },
    onTouchMove: ({ nativeEvent }: GestureResponderEvent) => {
      if (tapStart.current && (nativeEvent.touches.length !== 1 || !withinTapSlop(tapStart.current, nativeEvent))) clearTap();
    },
    onTouchEnd: ({ nativeEvent }: GestureResponderEvent) => {
      const start = tapStart.current;
      clearTap();
      if (start && nativeEvent.touches.length === 0 && withinTapSlop(start, nativeEvent) && nativeEvent.timestamp - start.timestamp < 500) onBlankTap();
    },
    onTouchCancel: clearTap,
  };
  const updateVisible = useCallback(({ viewableItems }: { viewableItems: ViewToken<ChatMessage>[] }) => {
    visibility.update(viewableItems.map(({ key }) => key));
  }, [visibility]);
  const render = useCallback(({ item }: { item: ChatMessage }) => {
    const row = <TimelineMessageResources visibility={visibility} id={messageKey(item)}>
      <MessageRow message={item} {...environment} previewEnabled={active}
        busy={busy} speaking={(item.runID || item.publicID) === speakingID} editing={item.publicID === editID} />
    </TimelineMessageResources>;
    const selectable = selected !== undefined && isScreenshotMessage(item);
    const checked = selected?.has(item.publicID) ?? false;
    const disabled = !selectable || selected.size >= maxScreenshotMessages && !checked;
    const summary = selectable && (item.content.trim().replace(/\s+/g, ' ') || item.attachmentsList.map((file) => file.fileName).join('、') || item.errorMessage || '').slice(0, 100);
    const label = selectable ? [item.role === 'user' ? '你的消息' : '助手回复', summary].filter(Boolean).join(' · ') : undefined;
    return <View onLayout={completion && item.runID === committedRunID ? settleCompletion : undefined}
      style={[styles.messageWidth, styles.selectionRow, { maxWidth: environment.display.maxWidth }]}>
      {selectable && <View accessible={false} style={[styles.selectionCheck, { borderColor: checked ? colors.accent : colors.muted, backgroundColor: checked ? colors.accent : 'transparent' }]}>
        {checked && <Check size={13} strokeWidth={2.1} color={colors.background} />}
      </View>}
      <View pointerEvents={selected ? 'none' : 'auto'} accessibilityElementsHidden={!!selected}
        importantForAccessibility={selected ? 'no-hide-descendants' : 'auto'} style={styles.selectionMessage}>{row}</View>
      {selectable && <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{ checked, disabled }}
        disabled={disabled} onPress={() => onToggle(item.publicID)} style={StyleSheet.absoluteFill} />}
    </View>;
  }, [active, colors, environment, busy, speakingID, editID, visibility, selected, onToggle, completion, committedRunID, settleCompletion]);
  const load = useCallback(() => { if (active && hasEarlier && !loadingEarlier) loadEarlier(); }, [active, hasEarlier, loadingEarlier, loadEarlier]);
  const releaseClosingSpace = useCallback(() => {
    const pending = closing.current;
    if (!pending?.native || pending.finalHeight === undefined) return;
    const { height, offset } = pending.native;
    const maxOffset = Math.max(0, pending.finalHeight - pending.pin.reserve - viewportHeight.current);
    if (Math.abs(height - pending.finalHeight) > StyleSheet.hairlineWidth || offset > maxOffset + StyleSheet.hairlineWidth) return;
    closing.current = undefined;
    setPin(current => current === pending.pin ? { ...current, reserve: 0 } : current);
  }, []);
  const observeClosingScroll = useCallback(({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (!closing.current) return;
    closing.current.native = { height: nativeEvent.contentSize.height, offset: nativeEvent.contentOffset.y };
    releaseClosingSpace();
  }, [releaseClosingSpace]);
  const hold = useCallback((key: string, closingHeight: number) => {
    settleCompletion();
    const liveMessage = stream.read();
    const contentView = closingHeight ? timelineContentView(list.current) : null;
    const fits = contentView && contentView.getBoundingClientRect().height <= viewportHeight.current;
    const next = { key: liveMessage && messageKey(liveMessage) === key ? null : key, count: reverse.length, reserve: fits ? 0 : closingHeight };
    closing.current = next.reserve ? { pin: next } : undefined;
    setPin(next);
    return () => {
      if (closing.current?.pin !== next || !contentView) return;
      // Fabric can finish the JS animation before Android mounts its final scroll position.
      // Keep the reserve until the native viewport fits in the final unpadded range.
      closing.current.finalHeight = contentView.getBoundingClientRect().height;
      releaseClosingSpace();
    };
  }, [reverse.length, stream, releaseClosingSpace, list, settleCompletion]);
  const release = useCallback(() => { closing.current = undefined; setPin(undefined); setCompletion(undefined); }, []);
  const reserve = pin?.reserve ?? 0;
  // Android clamps to its new scroll limit before applying MVCP. Leave room beyond the footer
  // during collapse so only MVCP moves the viewport. Preserve top alignment for short threads.
  const closingSpace = (reserve > 0 || completion) && {
    minHeight: Math.max(reserve > 0 ? viewportHeight.current + reserve : 0, completion?.minHeight ?? 0),
    paddingBottom: timelinePadding + reserve + (completion?.trailing ?? 0),
  };
  const completionSpace = completion && { justifyContent: 'flex-start' as const, paddingTop: completion.leading };
  const anchorKey = pin?.key;
  const renderScroll = useCallback((props: ScrollViewProps) => <TimelineScrollView {...props} anchorKey={anchorKey} />, [anchorKey]);
  if (!messages.length && !busy) return <View style={styles.empty} {...blankTapHandlers}>
    {loading ? <ActivityIndicator color={colors.muted} /> : <Text style={{ color: colors.muted, fontSize: 17, fontWeight: '500' }}>有什么想聊的？</Text>}
  </View>;
  return <TimelineTraceExpansionContext.Provider value={expandedProcesses}><TimelinePinContext.Provider value={hold}><FlatList data={reverse} ref={list} inverted renderItem={render} keyboardShouldPersistTaps={onBlankTap ? 'always' : 'handled'} style={styles.timeline}
    {...blankTapHandlers} onScrollBeginDrag={() => { release(); clearTap(); }}
    onScroll={reserve > 0 ? observeClosingScroll : undefined} onContentSizeChange={completion ? settleCompletion : undefined}
    onLayout={event => { viewportHeight.current = event.nativeEvent.layout.height; release(); }} renderScrollComponent={renderScroll}
    onMomentumScrollBegin={(event) => { momentumTarget.current = event.currentTarget; clearTap(); }} onMomentumScrollEnd={() => { momentumTarget.current = null; }}
    keyExtractor={messageKey} viewabilityConfig={attachmentViewability} onViewableItemsChanged={updateVisible} initialNumToRender={11} maxToRenderPerBatch={8} windowSize={7}
    contentContainerStyle={[styles.timelineContent, completionSpace, closingSpace]} ListHeaderComponent={live} onEndReached={load} onEndReachedThreshold={0.35}
    ListFooterComponent={hasEarlier
      ? <View ref={footerView} collapsable={false} style={styles.loadEarlier}>{loadingEarlier ? <ActivityIndicator color={colors.muted} /> : <TextButton colors={colors} label="加载更早消息" onPress={load} />}</View>
      : <View ref={footerView} collapsable={false} />} /></TimelinePinContext.Provider></TimelineTraceExpansionContext.Provider>;
});

const noParams: Record<string, unknown> = {};
const emptySavedFiles: readonly ComposerSavedFile[] = [];
const StableComposer = memo(ChatComposer);

export function ChatScreen({ session, onWorkspace, onLogout, initialConversationId, initialConversationProject, initialProject, active = true, workspacePanel, onReturnToChat }: ChatScreenProps) {
  const { colors, dark } = useChatTheme();
  const { sharing, billingGating } = useMobileCapabilities(session);
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const tablet = width >= 760;
  const [tabletSidebar, setTabletSidebar] = useState(true);
  const [phoneSidebar, setPhoneSidebar] = useState(false);
  const sidebar = tablet ? tabletSidebar : phoneSidebar;
  const drawerWidth = Math.max(0, Math.min(width - insets.right - 36, 316));
  const drawer = useChatDrawer(!tablet, phoneSidebar, drawerWidth);
  const drawerVisible = drawer.panel.visible;
  const [popup, setPopup] = useState<Popup>();
  const [screenshotSelection, setScreenshotSelection] = useState<ScreenshotSelection>();
  const [editID, setEditID] = useState<string>();
  const [scope, setScope] = useState(initialConversationId || 'draft');
  const [draftKey, setDraftKey] = useState(initialConversationId ? conversationDraftKey(initialConversationId) : newDraftKey);
  const [temporaryDraft, setTemporaryDraft] = useState('');
  const scopeDraftKeys = useRef(new Map([[scope, draftKey]]));
  const [options, setOptions] = useState<Record<string, Record<string, unknown>>>({});
  const [localError, setLocalError] = useState('');
  const [dictation, setDictation] = useState<{ scope: string; sessionID: string }>();
  const [expandedDraft, setExpandedDraft] = useState<string | null>(null);
  const [composerViewport, setComposerViewport] = useState<{ width: number; height: number }>();
  const expanded = active && expandedDraft === scope;
  const changeExpanded = useCallback((open: boolean) => setExpandedDraft(open ? scope : null), [scope]);
  useEffect(() => { setExpandedDraft(null); }, [scope, active, session.sessionID]);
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
  const latest = useRef({ runtime, session, audio, scope, active });
  latest.current = { runtime, session, audio, scope, active };
  const updateDictation = useCallback((listening: boolean) => {
    if (listening && (!latest.current.active || latest.current.scope !== scope || latest.current.session.sessionID !== session.sessionID)) return;
    setDictation((current) => {
      const same = current?.scope === scope && current.sessionID === session.sessionID;
      if (listening) return same ? current : { scope, sessionID: session.sessionID };
      return same ? undefined : current;
    });
  }, [scope, session.sessionID]);
  const stopDictationFromTimeline = useCallback(() => {
    if (latest.current.active && latest.current.scope === scope && latest.current.session.sessionID === session.sessionID) {
      composerRef.current?.stopDictation();
    }
  }, [scope, session.sessionID]);
  const { conversation, messages, streamingMessage, busy, temporary, project } = runtime;
  const screenshotSelected = screenshotSelection?.scope === scope ? screenshotSelection.selected : undefined;
  const selectingScreenshots = screenshotSelected !== undefined;
  const listening = dictation?.scope === scope && dictation.sessionID === session.sessionID;
  const storedDraft = entries[draftKey];
  const draft = temporary ? temporaryDraft : storedDraft?.text || '';
  const firstConversation = useRef<string | undefined>(undefined);
  const forkedFrom = useRef<string | undefined>(undefined);
  const scopesByConversation = useRef(new Map<string, string>());
  const closePopup = useCallback(() => setPopup(undefined), []);
  const stopScreenshotSelection = useCallback(() => setScreenshotSelection(undefined), []);
  const stopEdit = useCallback(() => setEditID(undefined), []);
  const activateScope = useCallback((name: string, key: string) => {
    latest.current.scope = name;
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
    if (streamingMessage?.content && active && !listening && audio.autoRead && !['image', 'video'].includes(streamingMessage.contentType)) {
      audio.read(streamingMessage, true);
    }
    if (streamingMessage || !previous) return;
    const completed = messages.at(-1);
    if (completed?.role !== 'assistant' || completed.status !== 'success' || !(completed.runID === previous.runID || !completed.runID && temporary)) return;
    notifyChatCompletion(session, completed.runID || completed.publicID, completionNotifications);
    if (active && !listening && audio.autoRead && completed.content && !['image', 'video'].includes(completed.contentType)) audio.read(completed, true);
  }, [streamingMessage, messages, audio, completionNotifications, session, temporary, active, listening]);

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
  const showPicture = useCallback((source: PictureSource, generated?: { file: ChatMessageAttachment; model: string }) => {
    const { scope, session } = latest.current;
    Keyboard.dismiss();
    setPopup({ kind: 'picture', source, scope, sessionID: session.sessionID, generated });
  }, []);
  const actions = useMemo<RowActions>(() => ({
    details: (message, anchor) => setPopup({ kind: 'details', message, anchor }),
    menu: (message, anchor) => { Keyboard.dismiss(); setPopup({ kind: 'menu', message, anchor }); },
    retry: (message) => retry(message),
    read: (message) => latest.current.audio.read(message),
    select: (id) => { if (id) { stopEdit(); void latest.current.runtime.selectVersion(id); } },
    rich: (message) => setPopup({ kind: 'reader', content: message.content }),
    image: (uri, name, frame) => showPicture({ uri, name, frame }),
    file: (attachment, frame, message) => isImageAttachment(attachment)
      ? showPicture({ attachment, frame },
        attachment.fileID && message?.role === 'assistant' && message.status === 'success' ? { file: attachment, model: message.platformModelName } : undefined)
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
  }), [retry, showPicture, stopEdit]);

  const environment = useMemo<RowEnvironment>(() => ({ actions, colors, session, onEditEnd: stopEdit, display, temporary }),
    [actions, colors, display, session, stopEdit, temporary]);
  const sidebarOpen = useCallback(() => {
    if (tablet) setTabletSidebar(true);
    else setPhoneSidebar(true);
  }, [tablet]);
  const sidebarClose = useCallback(() => {
    if (tablet) setTabletSidebar(false);
    else {
      Keyboard.dismiss();
      setPhoneSidebar(false);
    }
  }, [tablet]);

  function leave(action: () => void) {
    const commit = () => {
      composerRef.current?.cancelVoice();
      Keyboard.dismiss(); closePopup(); stopEdit(); stopScreenshotSelection(); setLocalError('');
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
      if (!active) onReturnToChat?.();
      if (!tablet) sidebarClose();
      return;
    }
    leave(() => {
      if (!temporary && !preserveDrafts) discardDraft(draftKey);
      activateScope(`${temp ? 'temporary' : 'draft'}-${Date.now()}`, nextProject && !temp ? projectDraftKey(nextProject.publicID) : newDraftKey);
      runtime.newConversation(temp, nextProject);
      if (!active) onReturnToChat?.();
      if (!tablet) sidebarClose();
    });
  }

  const leaveTemporary = useRef(() => newChat(false));
  leaveTemporary.current = () => newChat(false);
  useEffect(() => {
    if (!drawerVisible && (!active || !temporary && !selectingScreenshots)) return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      if (drawerVisible) sidebarClose();
      else if (selectingScreenshots) stopScreenshotSelection();
      else leaveTemporary.current();
      return true;
    });
    return () => listener.remove();
  }, [active, drawerVisible, sidebarClose, selectingScreenshots, stopScreenshotSelection, temporary]);

  function selectChat(id: string, nextProject?: ConversationProjectResponse, afterOpen?: (chatScope: string) => void) {
    if (id === conversation?.publicID) {
      if (!tablet) sidebarClose();
      if (!active) onReturnToChat?.();
      afterOpen?.(scope);
      return;
    }
    leave(() => {
      if (!temporary && !preserveDrafts) discardDraft(draftKey);
      const chatScope = scopesByConversation.current.get(id) ?? id;
      activateScope(chatScope, conversationDraftKey(id));
      void runtime.openConversation(id, nextProject).then((opened) => { if (opened) afterOpen?.(chatScope); });
      if (!active) onReturnToChat?.();
      if (!tablet) sidebarClose();
    });
  }

  function leaveRemovedConversation(id: string, deleted: boolean) {
    composerRef.current?.cancelVoice();
    Keyboard.dismiss();
    closePopup();
    stopEdit();
    stopScreenshotSelection();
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
    stopScreenshotSelection();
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
  const screenshotCandidates = useMemo(() => messages.filter(isScreenshotMessage), [messages]);
  const canScreenshot = screenshotCandidates.length > 0;
  const screenshotsToCapture = screenshotSelected ? screenshotCandidates.filter((item) => screenshotSelected.has(item.publicID)) : [];
  useEffect(() => {
    if (!selectingScreenshots) return;
    setScreenshotSelection((state) => {
      if (!state || state.scope !== scope) return state;
      const kept = new Set(screenshotCandidates.filter((message) => state.selected.has(message.publicID)).map((message) => message.publicID));
      return kept.size === state.selected.size ? state : { ...state, selected: kept };
    });
  }, [scope, screenshotCandidates, selectingScreenshots]);
  const screenshot = (mode: ScreenshotMode, chatScope = scope) => {
    Keyboard.dismiss();
    stopEdit();
    if (mode === 'latest') {
      stopScreenshotSelection();
      setPopup({ kind: 'screenshot-latest', scope: chatScope });
    } else {
      closePopup();
      setScreenshotSelection({ scope: chatScope, selected: new Set() });
    }
  };
  const openConversationScreenshot = (id: string, mode: ScreenshotMode, nextProject?: ConversationProjectResponse) =>
    selectChat(id, nextProject, (chatScope) => screenshot(mode, chatScope));
  const toggleScreenshot = useCallback((id: string) => {
    setScreenshotSelection((state) => {
      if (!state || state.scope !== scope) return state;
      const checked = state.selected.has(id);
      if (!checked && state.selected.size >= maxScreenshotMessages) return state;
      const selected = new Set(state.selected);
      if (checked) selected.delete(id);
      else selected.add(id);
      return { ...state, selected };
    });
  }, [scope]);
  const chatTitle = temporary ? '临时对话' : conversation?.title || project?.name || '新对话';
  const error = localError || runtime.error;
  const failure = localError ? undefined : runtime.errorContext;
  const debug = failure?.debug;
  const picture = active && popup?.kind === 'picture' && popup.scope === scope && popup.sessionID === session.sessionID ? popup : undefined;
  const pictureCurrent = () => picture && latest.current.active && picture.scope === latest.current.scope && picture.sessionID === latest.current.session.sessionID;
  const generatedImage = picture?.generated;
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

  return <View style={[styles.root, { backgroundColor: colors.background }, tablet && { paddingLeft: insets.left, paddingRight: insets.right }]}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.root}>
      <View style={[styles.shell, !tablet && styles.drawerViewport]}>
        <ChatSidebar colors={colors} dark={dark} drawer={tablet ? undefined : drawer.panel} open={sidebar} active session={session} currentID={active ? conversation?.publicID : undefined} conversations={runtime.conversations}
          historyLoading={runtime.historyLoading} hasMore={runtime.hasMoreConversations} actions={runtime} onLoadMore={() => void runtime.loadMoreConversations()}
          onOpen={sidebarOpen} onClose={sidebarClose} onNew={() => newChat()} onConversation={selectChat}
          onScreenshot={openConversationScreenshot}
          onProjectChat={(next) => newChat(false, next)}
          onCurrentRemoved={leaveRemovedConversation} onDeleted={discardDeletedConversation} onWorkspace={openWorkspace} onLogout={() => leave(onLogout)} />
        <Animated.View pointerEvents={drawerVisible ? 'none' : 'auto'} accessibilityElementsHidden={drawerVisible}
          importantForAccessibility={drawerVisible ? 'no-hide-descendants' : 'auto'}
          style={[styles.main, { paddingTop: insets.top }, expanded && { backgroundColor: colors.scrim }, !tablet && {
            paddingLeft: insets.left, paddingRight: insets.right, transform: [{ translateX: drawer.mainX }],
          }]}>
          {workspacePanel && <View style={[styles.root, { paddingBottom: insets.bottom }]}>
            {!tablet && <View style={styles.workspaceHeader}>
              <IconButton icon={PanelLeft} iconSize={18} label="打开侧边栏" colors={colors} onPress={() => { Keyboard.dismiss(); sidebarOpen(); }} />
              <Image source={require('../../../assets/login-logo.png')} accessible={false} resizeMode="contain"
                style={{ width: 64, height: 20, tintColor: colors.foreground }} />
              <IconButton icon={Plus} iconSize={17} label="新对话" colors={colors} onPress={() => newChat()} />
            </View>}
            <HistoryActionsContext.Provider value={{ actions: runtime, onNewConversation: () => newChat(), onCurrentRemoved: leaveRemovedConversation, onDeleted: discardDeletedConversation, onScreenshot: openConversationScreenshot }}>
              {workspacePanel}
            </HistoryActionsContext.Provider>
          </View>}
          <View style={active ? styles.root : styles.hiddenChat} accessibilityElementsHidden={!active} importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
            onLayout={({ nativeEvent: { layout: { width, height } } }) => {
              if (width && height) setComposerViewport(previous => previous?.width === width && previous.height === height ? previous : { width, height });
            }}>
          <ModelPopoverHost>
            <View style={expanded ? styles.hiddenChat : styles.root}>
            <ChatHeader key={`header-${scope}`} colors={colors} title={chatTitle} tablet={tablet} temporary={temporary}
              canToggleTemporary={showToggle} readAloud={audio.autoRead}
              rename={active && conversation && !temporary ? { id: conversation.publicID, title: conversation.title, save: runtime.renameConversation, refresh: runtime.refreshConversation } : undefined}
              onSidebar={() => { Keyboard.dismiss(); sidebarOpen(); }} onNew={() => newChat(false, project)}
              onConversationMenu={conversation && !temporary ? (getAnchor) => { Keyboard.dismiss(); setPopup({ kind: 'conversation-menu', stage: 'menu', getAnchor }); } : undefined}
              onShareMenu={conversation || canScreenshot ? (getAnchor) => { Keyboard.dismiss(); setPopup({ kind: 'conversation-menu', stage: 'transfer', getAnchor }); } : undefined}
              onTemporary={() => newChat(!temporary)} onReadAloud={audio.toggleAutoRead} />
            <ChatTimeline key={`timeline-${scope}`} active={active} messages={messages} stream={stream} environment={environment} hasEarlier={runtime.hasEarlier} loadingEarlier={runtime.loadingEarlier} loadEarlier={runtime.loadEarlier}
              loading={runtime.loading} busy={busy} speakingID={audio.speakingID} editID={editID} list={list} selected={screenshotSelected} onToggle={toggleScreenshot}
              onBlankTap={Platform.OS === 'android' && active && listening && !selectingScreenshots ? stopDictationFromTimeline : undefined} />
            {error && <View style={[styles.error, { backgroundColor: colors.surface, borderColor: colors.border }]}>
              <View style={styles.errorBody}>
                <Text selectable accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13 }}>{error}</Text>
                {failure?.requestID && <Text selectable style={{ color: colors.muted, fontSize: 11 }}>错误 ID · {failure.requestID}</Text>}
                {debug && <View style={styles.errorAction}><TextButton colors={colors} label="查看上游请求详情"
                  onPress={() => actions.debug(debug, failure.requestID)} /></View>}
              </View>
              <IconButton icon={X} label="关闭错误提示" size={34} colors={colors} onPress={() => { setLocalError(''); runtime.clearError(); }} />
            </View>}
            {selectingScreenshots && <View style={[styles.selectionShelf, { paddingBottom: insets.bottom + 6, maxWidth: display.maxWidth }]}>
              <ScreenshotSelectionBar colors={colors} selected={screenshotsToCapture.length} total={screenshotCandidates.length}
                onSelectAll={() => setScreenshotSelection({ scope, selected: new Set(screenshotCandidates.slice(-maxScreenshotMessages).map((item) => item.publicID)) })}
                onClear={() => setScreenshotSelection({ scope, selected: new Set() })} onExit={stopScreenshotSelection}
                onCapture={() => setPopup({ kind: 'screenshot-preview', scope, messages: screenshotsToCapture })} />
            </View>}
            </View>
            <ComposerAnchorRegion style={[styles.composer, { backgroundColor: colors.background, paddingBottom: insets.bottom },
              expanded && [styles.expandedSheet, { backgroundColor: colors.surface }], selectingScreenshots && styles.hiddenChat]}>
              <StableComposer ref={composerRef} value={draft} onChangeText={changeDraft} onSend={send} disabled={runtime.loading || !draftsReady} busy={busy} onStop={runtime.stop}
                modelId={runtime.selectedModel} models={runtime.models} onModelChange={runtime.setSelectedModel} params={options[modelOptionsKey] ?? noParams} onParamsChange={changeOptions}
                origin={session.origin} fetcher={fetcher} temporary={temporary} session={session} sessionID={session.sessionID} conversationKey={scope} accountKey={`${session.origin}/${session.user.publicID}`}
                preserveDrafts={preserveDrafts}
                reuseModelOptions={reuseModelOptions} billingEnabled={billingGating}
                restoreDraftOnFailure={settings['chat.restore_draft_on_failure'] !== 'false'}
                sendShortcut={resolveChatSendShortcut(settings['chat.send_on_enter'])}
                heightPreference={settings['chat.input_height']}
                expanded={expanded} onExpandedChange={changeExpanded} viewport={composerViewport}
                voiceEnabled={active && !selectingScreenshots}
                onDictationChange={updateDictation}
                savedDraftFiles={!temporary && draftsReady && preserveDrafts ? storedDraft?.files ?? emptySavedFiles : undefined}
                onSavedDraftFilesChange={changeSavedFiles} />
              {temporary && !expanded && <Pressable accessibilityRole="button" accessibilityHint="查看临时对话说明"
                onPress={() => Alert.alert('临时对话', temporaryNotice, [{ text: '知道了' }])}
                style={({ pressed }) => [styles.temporaryNotice, { backgroundColor: pressed ? colors.bubble : 'transparent' }]}>
                <HatGlasses size={14} color={colors.muted} />
                <Text style={[styles.temporaryText, { color: colors.muted }]}>{temporaryNotice}</Text>
              </Pressable>}
            </ComposerAnchorRegion>
            {popup?.kind === 'details' && message && <ReplyDetails message={message} session={session} conversationID={conversation?.publicID} colors={colors} onClose={closePopup} anchor={popup.anchor} display={display}
              catalogIcon={runtime.models.find((entry) => entry.platformModelName === message.platformModelName)?.icon} />}
            {popup?.kind === 'menu' && message && <MessageMenu colors={colors} message={message} temporary={temporary} busy={busy} runtime={runtime} onClose={closePopup} anchor={popup.anchor}
              onEdit={() => { closePopup(); setEditID(message.publicID); }} onContinue={() => { closePopup(); retry(message, true); }} onFork={() => onFork(message)}
              onReuse={(file, model, replace) => { closePopup(); reuseMedia(file, model, replace); }} />}
          </ModelPopoverHost>
          </View>
        </Animated.View>
        {drawerVisible && <Animated.View style={[StyleSheet.absoluteFill, styles.drawerScrim, { backgroundColor: colors.scrim, opacity: drawer.progress }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={sidebarClose} accessible={false} importantForAccessibility="no" />
        </Animated.View>}
      </View>
    </KeyboardAvoidingView>
    {popup?.kind === 'conversation-menu' && (conversation && !temporary
      ? <ConversationActions key={`${conversation.publicID}:${popup.stage}`} item={conversation} getAnchor={popup.getAnchor} initialStage={popup.stage}
        actions={runtime} session={session} canShare={sharing} colors={colors} dark={dark} onClose={closePopup}
        onChanged={(id, _, change) => { if (change === 'delete') discardDeletedConversation(id); }}
        onCurrentRemoved={leaveRemovedConversation} onScreenshot={canScreenshot ? screenshot : undefined}
        defaultBranchIDs={messages.filter((item) => item.id > 0 && item.status !== 'pending' && item.publicID.trim()).map((item) => item.publicID.trim())} />
      : canScreenshot ? <AnchoredMenu getAnchor={popup.getAnchor} stage="screenshot" dark={dark} colors={colors} onClose={closePopup}>
        <ScreenshotMenuRows colors={colors} onSelect={screenshot} />
      </AnchoredMenu> : null)}
    {active && popup?.kind === 'screenshot-latest' && popup.scope === scope && <LatestConversationScreenshot title={chatTitle} session={session} messages={messages} temporary={temporary}
      colors={colors} hasEarlier={runtime.hasEarlier} earlierCursor={runtime.earlierCursor} loadingEarlier={runtime.loadingEarlier} onLoadEarlier={runtime.loadEarlier} onClose={closePopup} />}
    {active && popup?.kind === 'screenshot-preview' && popup.scope === scope && <ScreenshotPreview title={chatTitle} session={session}
      messages={popup.messages} temporary={temporary} colors={colors} onBack={closePopup} onClose={() => { closePopup(); stopScreenshotSelection(); }} />}
    {popup?.kind === 'debug' && <UpstreamDebugPanel details={popup.details} requestID={popup.requestID} colors={colors} onClose={closePopup} />}
    {popup?.kind === 'reader' && <RichReader content={popup.content} colors={colors} dark={dark} onClose={closePopup} />}
    {popup?.kind === 'file' && <AttachmentViewer attachment={popup.attachment} session={session} colors={colors} onClose={closePopup} onWorkspace={openWorkspace} />}
    {picture && <PictureViewer source={picture.source} session={session} onClose={() => setPopup((current) => current === picture ? undefined : current)}
      followUp={{
        temporary, busy, disabled: runtime.loading || !draftsReady,
        onSend: (input, current) => composerRef.current?.sendPictureFollowUp(input, picture.scope, () => Boolean(pictureCurrent() && current())) ?? Promise.resolve(false),
        onDraft: (input) => pictureCurrent() ? composerRef.current?.draftPictureFollowUp(input, picture.scope) : undefined,
      }}
      onModelEdit={generatedImage && imageEditor ? () => { if (pictureCurrent()) reuseMedia(generatedImage.file, imageEditor.platformModelName, false); } : undefined} />}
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
  onClose: () => void; onEdit: () => void; onContinue: () => void; onFork: () => void; anchor: React.RefObject<View | null>;
  onReuse: (file: ChatMessageAttachment, model: string, replace: boolean) => void;
}) {
  const user = message.role === 'user';
  const editable = !busy && !message.streaming && Boolean(message.publicID);
  const generated = !user && !temporary && message.status === 'success';
  const editModel = generated ? imageEditModel(runtime.models, message.platformModelName, runtime.selectedModel) : undefined;
  const extensionModel = generated && message.contentType === 'video' ? videoExtensionModel(runtime.models, message.platformModelName) : undefined;
  const images = editModel ? message.attachmentsList.filter((file) => file.fileID && isImageAttachment(file)) : [];
  const videos = extensionModel ? message.attachmentsList.filter((file) => file.fileID && (file.mimeType === 'video/mp4' || /\.mp4$/i.test(file.fileName))) : [];
  return <ModelPopover anchor={anchor} width={192} close={onClose} closeLabel="关闭消息菜单" preferredHeight={4 + 42 * (1 + Number(!temporary) * 2 + images.length + videos.length + Number(!user && message.status === 'interrupted'))}
    align={user ? 'end' : 'start'} style={[styles.messageMenu, { backgroundColor: colors.surface, borderColor: colors.border }]}>
    <ScrollView bounces={false} showsVerticalScrollIndicator={false} contentContainerStyle={styles.menuRows}>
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
    </ScrollView>
  </ModelPopover>;
}

const styles = StyleSheet.create({
  hiddenChat: { display: 'none' },
  workspaceHeader: { height: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 4 },
  messageMenu: { position: 'absolute', borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, elevation: 4, boxShadow: '0 3px 12px #211b1320' },
  menuRows: { padding: 4 },
  root: { flex: 1 }, shell: { flex: 1, flexDirection: 'row', minHeight: 0 }, main: { flex: 1, minWidth: 0, minHeight: 0 },
  drawerViewport: { overflow: 'hidden' }, drawerScrim: { zIndex: 1 },
  timeline: { flex: 1 }, timelineContent: { flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: 18, paddingVertical: 15 },
  messageWidth: { width: '100%', alignSelf: 'center' },
  selectionRow: { flexDirection: 'row', alignItems: 'flex-start' },
  selectionCheck: { width: 20, height: 20, marginTop: 7, marginRight: 9, borderRadius: 5, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  selectionMessage: { flex: 1, minWidth: 0 },
  selectionShelf: { width: '100%', alignSelf: 'center', paddingHorizontal: 12, paddingTop: 6 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' }, loadEarlier: { alignItems: 'center', minHeight: 42, justifyContent: 'center' },
  composer: { alignSelf: 'stretch' },
  expandedSheet: { flex: 1, borderTopLeftRadius: 18, borderTopRightRadius: 18, overflow: 'hidden' },
  error: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, marginHorizontal: 12, paddingLeft: 8, paddingVertical: 2 },
  errorBody: { flex: 1, gap: 3 },
  errorAction: { alignSelf: 'flex-start' },
  temporaryNotice: { alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 9, borderRadius: 7 },
  temporaryText: { fontSize: 11, lineHeight: 17, flexShrink: 1 },
});
import type { ConversationProjectResponse } from '@deeix/api-contract';
