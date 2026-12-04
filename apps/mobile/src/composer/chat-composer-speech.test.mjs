import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { act, createElement, createRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import * as React from 'react';
import { makeDocument } from '../test/host-document.mjs';

const noop = () => {};
const noListener = () => ({ remove: noop });
const hostProps = new WeakMap();
let fixture;

function recognitionAttempt(duration, signal, snapshot, fail, endInput) {
  const result = Promise.withResolvers();
  const attempt = { duration, signal, snapshot, fail, endInput, resolve: result.resolve, finishes: 0,
    finish() { attempt.finishes++; return result.promise; }, dispose: noop };
  fixture.captures.push(attempt);
  return attempt;
}

function host(name) {
  return function NativeHost({ ref, children, ...props }) {
    const node = useRef(null);
    const latest = useRef(props);
    latest.current = props;
    const controller = fixture;
    useImperativeHandle(ref, () => {
      const element = node.current;
      if (name === 'FlatList') {
        return { getNativeScrollRef: () => ({ getInnerViewRef: () => controller.scrollContent }) };
      }
      if (name !== 'TextInput') return element;
      return {
        isFocused: () => controller.focused === element,
        focus() {
          if (controller.focused === element) return;
          controller.focused = element;
          controller.focusSoftInput.push(latest.current.showSoftInputOnFocus);
          if (latest.current.showSoftInputOnFocus !== false) controller.keyboardVisible = true;
          latest.current.onFocus?.();
        },
        blur() {
          if (controller.focused !== element) return;
          controller.focused = null;
          controller.keyboardVisible = false;
          latest.current.onBlur?.();
        },
      };
    }, [controller]);
    useLayoutEffect(() => {
      hostProps.set(node.current, { name, ...props });
    });
    return createElement('deeix-host', { ref: node }, children);
  };
}

function hosts(...names) {
  return Object.fromEntries(names.map((name) => [name, host(name)]));
}

class AnimatedValue {
  setValue() {}
  interpolate() { return 0.5; }
}

const icons = 'ArrowUp AudioLines BookOpen CirclePlus Files FileText Images Maximize2 Minimize2 Paperclip Square Sparkles Type Wrench X Brain Check ChevronLeft ChevronRight CircleDollarSign Cpu FileSearch Globe ImageIcon Link2 TicketSlash List Mic Minus Pin Plus Search SlidersHorizontal Terminal Video Volume2 Pencil Clapperboard GitFork HatGlasses PanelLeft Repeat2 Trash2 WandSparkles'.split(' ');
const mocks = {
  'expo-crypto': { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
  react: React,
  'react/jsx-runtime': { Fragment, jsx, jsxs },
  'react-native': {
    ...hosts('ActivityIndicator', 'FlatList', 'Image', 'KeyboardAvoidingView', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View'),
    AccessibilityInfo: { isReduceMotionEnabled: async () => true, addEventListener: noListener },
    Alert: { alert: assert.fail },
    Animated: { Value: AnimatedValue, View: host('Animated.View'), timing: () => ({ start: noop }) },
    AppState: { currentState: 'active', addEventListener: noListener },
    BackHandler: {
      addEventListener(event, listener) {
        assert.equal(event, 'hardwareBackPress');
        const { backListeners } = fixture;
        backListeners.add(listener);
        return { remove: () => backListeners.delete(listener) };
      },
    },
    Easing: {}, Platform: { OS: 'android', select: ({ android, default: fallback }) => android ?? fallback },
    StyleSheet: { create: (styles) => styles, absoluteFill: {}, hairlineWidth: 1 },
    Keyboard: {
      isVisible: () => fixture.keyboardVisible,
      dismiss() {
        fixture.dismissals++;
        fixture.keyboardVisible = false;
        fixture.keyboardListeners.forEach((handler) => handler());
      },
      addListener(event, listener) {
        assert.equal(event, 'keyboardDidHide');
        const { keyboardListeners } = fixture;
        keyboardListeners.add(listener);
        return { remove: () => keyboardListeners.delete(listener) };
      },
    },
    useWindowDimensions: () => ({ width: 390, height: 760, fontScale: 1 }),
  },
  'react-native-svg': { ...hosts('Circle', 'Path', 'Defs', 'LinearGradient', 'RadialGradient', 'Rect', 'Stop', 'SvgUri'), default: host('Svg') },
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }) },
  'lucide-react-native': hosts(...icons),
  'expo-audio': { requestRecordingPermissionsAsync: async () => ({ granted: true }), useAudioStream: () => ({ stream: microphone }) },
  'expo': { requireOptionalNativeModule: () => ({ open: noop, close: noop }) },
  'expo-file-system': { File: class {}, FileMode: {}, Paths: {} },
  './attachments': { deleteCapture: noop },
  'expo-secure-store': { getItemAsync: async () => null, setItemAsync: async () => {} },
  '../media': hosts('CameraComposer', 'pickFileAttachments', 'pickImageAttachments'),
  '../media/attachments': { deleteCapture: noop },
  '../pictures/prepare-attachment': { disposePreparedAttachments: noop },
  '../question-answers/question-context': { cameraFollowUpContext: assert.fail },
  '../question-answers/solve-questions': { solveCameraQuestions: assert.fail },
  '../theme/mobile-switch': hosts('SwitchIndicator'),
  './command-menu': hosts('CommandMenu'),
  './composer-api': { composerAttachmentScope: () => undefined, composerRequest: async () => ({}),
    prepareComposerAttachment: assert.fail, uploadComposerAttachment: assert.fail },
  './composer-commands': { useComposerCommands: () => ({}) },
  './composer-keyboard': { ComposerKeyboardScope: host('ComposerKeyboardScope'), hasNativeComposerKeyboard: true,
    hasNativeDictationEditor: false, setNativeDictationEditorMode: assert.fail },
  './effort-slider': { ...hosts('EffortSlider'), effortTint: () => '#000' },
  './model-popover': hosts('ModelPopover'),
  './model-price': hosts('ModelPrice'),
  '../theme/mobile-theme': { useMobileTheme: () => ({ dark: fixture.dark, input: '#888', colors: themeColors }) },
  './android-direct-capture': {
    androidDirectCaptureFor(provider) {
      assert.equal(provider, 'doubao-ime');
      return async ({ duration, signal, onSnapshot, fail }) => recognitionAttempt(duration, signal, onSnapshot, fail);
    },
    releaseWarmedDirect: noop,
  },
  './speech-input-hint': { createSpeechInputHint: () => ({ remember: noop, restore: async () => false }) },
  './system-recognition': { async createSystemRecognition(duration, signal, fail, _level, snapshot, endInput) {
    return recognitionAttempt(duration, signal, snapshot, fail, endInput);
  } },
};
const microphone = { start: () => assert.ok(fixture.direct || fixture.relayProvider), stop: noop };
const themeColors = { foreground: '#111', muted: '#555', subtle: '#666', surface: '#fff',
  bubble: '#eee', border: '#ddd', accent: '#159', accentSurface: '#add', inverse: '#fff', danger: '#811' };
const defaultDraftKey = 'new-chat';
const chatScreenMocks = {
  '../../composer/composer-api': mocks['./composer-api'],
  '../../composer/model-popover': hosts('ComposerAnchorRegion', 'ModelPopover', 'ModelPopoverHost'),
  '../../pictures/PictureViewer': hosts('PictureViewer'),
  '../../session/use-mobile-capabilities': { useMobileCapabilities: () => ({}) },
  '../../settings/api': { useNativeUserSettings: () => ({ settings: {}, loaded: true, refreshIfStale: noop }) },
  '../../settings/chat-send-shortcut': { resolveChatSendShortcut: () => 'enter' },
  '../../settings/completion-notifications': { notifyChatCompletion: assert.fail, useNativeCompletionNotifications: () => ({}) },
  '../../settings/display': { resolveChatDisplay: () => ({ maxWidth: 720 }) },
  '../runtime/use-chat-runtime': { useChatRuntime: () => fixture.chatRuntime },
  '../runtime/media': { imageEditModel: assert.fail, videoExtensionModel: assert.fail },
  './chat-header': hosts('ChatHeader'),
  './chat-sidebar': hosts('ChatSidebar'),
  './anchored-menu': hosts('AnchoredMenu'),
  './conversation-actions': { ...hosts('ConversationActions'), HistoryActionsContext: React.createContext(null) },
  './conversation-screenshot': { ...hosts('LatestConversationScreenshot', 'ScreenshotMenuRows', 'ScreenshotPreview', 'ScreenshotSelectionBar'),
    maxScreenshotMessages: 10, isScreenshotMessage: () => false },
  './controls': hosts('IconButton', 'MenuRow', 'Panel', 'TextButton'),
  './message-row': { ...hosts('MessageRow'), isImageAttachment: () => false },
  './reply-details': hosts('ReplyDetails'),
  './upstream-debug-panel': hosts('UpstreamDebugPanel'),
  './rich-reader': hosts('RichReader'),
  './theme': { useChatTheme: () => ({ colors: themeColors, dark: fixture.dark }) },
  './attachment-viewer': hosts('AttachmentViewer'),
  './message-formula': { clearDisplayedFormulas: noop },
  './use-reply-audio': { useReplyAudio: () => ({}) },
  './use-chat-drawer': { useChatDrawer: () => ({ panel: { visible: false }, mainX: 0 }) },
  './use-chat-drafts': {
    newDraftKey: defaultDraftKey, conversationDraftKey: (id) => id, projectDraftKey: (id) => id,
    useChatDrafts() {
      const [entries, setEntries] = useState(() => ({ [defaultDraftKey]: { text: fixture.initialDraft } }));
      const controller = fixture;
      const setText = React.useCallback((key, text) => {
        controller.writes.push(text);
        setEntries((current) => ({ ...current, [key]: { ...current[key], text } }));
      }, [controller]);
      return { entries, setText, ready: true, preserve: true, setFiles: noop, move: noop,
        discard: noop, consume: noop, flush: noop };
    },
  },
};
Object.assign(mocks, chatScreenMocks);

globalThis.__deeixComposerSpeechMocks = mocks;
const { outputFiles: [bundle] } = await build({
  stdin: { contents: "export { ChatComposer } from './chat-composer';\nexport { ChatScreen } from '../chat/ui/chat-screen';\nexport { WindowKeyboardInsetActive } from '../system/window-keyboard';",
    resolveDir: fileURLToPath(new URL('./', import.meta.url)) },
  platform: 'node', format: 'esm', bundle: true, jsx: 'automatic', write: false, loader: { '.png': 'empty' },
  plugins: [{ name: 'composer-native-host', setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: 'mock' } : undefined);
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => {
      const binding = `globalThis.__deeixComposerSpeechMocks[${JSON.stringify(path)}]`;
      const exports = path === '../media' ? "\nexport { useVoiceComposer } from '../media/useVoiceComposer';" : '';
      return {
        contents: Object.keys(mocks[path]).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name))
          .map((name) => name === 'default' ? `export default ${binding}.default;`
          : `export const ${name} = ${binding}.${name};`).join('\n') + exports,
        resolveDir: fileURLToPath(new URL('./', import.meta.url)),
      };
    });
  } }],
});
const source = `${bundle.text}\n//# sourceURL=deeix-chat-composer-speech-test-bundle.mjs`;
const { ChatComposer, ChatScreen, WindowKeyboardInsetActive } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
delete globalThis.__deeixComposerSpeechMocks;

const origin = 'https://offline.invalid';
const model = { platformModelName: '本地测试模型' };
const fetcher = async (url, init) => {
  const path = new URL(url, origin).pathname;
  const provider = fixture.relayProvider;
  if (provider && path === '/api/v1/speech/asr/sessions') {
    assert.equal(init?.method, 'POST');
    assert.equal(JSON.parse(init.body).provider, provider);
    const id = `test-${++fixture.sessions}`;
    return Response.json({ data: { id, provider, ws_url: path + '/' + id + '/stream' } });
  }
  if (provider && path.startsWith('/api/v1/speech/asr/sessions/')) {
    assert.equal(init?.method, 'DELETE');
    return new Response(null, { status: 204 });
  }
  assert.equal(path, '/api/v1/speech/capabilities');
  if (provider) return Response.json({ data: {
    selected_input_provider: provider,
    asr: [{ id: provider, streaming: true, formats: ['opus'], android_transport: 'relay' }],
  } });
  const data = fixture.direct
    ? { selected_input_provider: 'doubao-ime', asr: [{ id: 'doubao-ime', android_transport: 'direct', max_duration_ms: 8000 }] }
    : { selected_input_provider: 'browser' };
  return { ok: true, json: async () => ({ data }) };
};

function contact(x = 0, touches = 1) {
  return { nativeEvent: { pageX: 140 + x, pageY: 620, identifier: 1, touches: Array.from({ length: touches }) } };
}

async function mount(t, { draft = '', dark = false, direct = false, relayProvider, messages, models = [model], viewport } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const document = makeDocument();
  t.mock.method(globalThis, 'fetch', () => assert.fail('The test must stay offline'));
  globalThis.window = document.defaultView;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.requestAnimationFrame = noop;
  const root = createRoot(document.body);
  const state = { dark, direct, relayProvider, sessions: 0, document, captures: [], writes: [], sends: [], dismissals: 0, focused: null, focusSoftInput: [],
    keyboardVisible: false, keyboardListeners: new Set(), backListeners: new Set(), accountKey: 'account-a', sessionID: 'session-a',
    conversationKey: 'chat-a', handle: createRef(), initialDraft: draft, scrollContent: {} };
  const session = { origin, request: fetcher, sessionID: state.sessionID, user: { publicID: state.accountKey } };
  state.chatRuntime = { messages, models, selectedModel: models[0].platformModelName,
    send: async ({ content }) => { state.sends.push(content); return true; } };
  fixture = state;
  let setDraft;
  function Parent() {
    const [value, update] = useState(draft);
    const [expanded, onExpandedChange] = useState(false);
    const speechSession = React.useMemo(() => direct
      ? { ...session, sessionID: state.sessionID, user: { publicID: state.accountKey } }
      : undefined, [state.accountKey, state.sessionID]);
    setDraft = update;
    return createElement(ChatComposer, { value, onChangeText: (next) => { state.writes.push(next); update(next); },
      onSend: async (input) => { state.sends.push(input.text); return true; }, origin, fetcher,
      models, expanded, onExpandedChange, viewport, accountKey: state.accountKey, sessionID: state.sessionID,
      conversationKey: state.conversationKey, session: speechSession, ref: state.handle });
  }
  let keyboardInsetActive = false;
  const render = () => root.render(createElement(WindowKeyboardInsetActive.Provider, { value: keyboardInsetActive },
    messages ? createElement(ChatScreen, { session, onWorkspace: noop, onLogout: noop }) : createElement(Parent)));
  t.after(async () => {
    try { await act(async () => root.unmount()); }
    finally {
      delete globalThis.window;
      delete globalThis.IS_REACT_ACT_ENVIRONMENT;
      delete globalThis.requestAnimationFrame;
    }
  });
  await act(async () => render());

  function find(predicate, parent = document.body) {
    const props = hostProps.get(parent);
    if (props && predicate(props, parent)) return { props, node: parent };
    for (const child of parent.childNodes) {
      const result = find(predicate, child);
      if (result) return result;
    }
  }
  const label = (value) => find((props) => props.accessibilityLabel === value);
  return Object.assign(state, {
    find, label,
    setKeyboardInsetActive: (active) => act(async () => { keyboardInsetActive = active; render(); }),
    input: () => find(({ name }) => name === 'TextInput'),
    surface: () => find(({ onResponderGrant }) => Boolean(onResponderGrant)),
    text: (value) => find(({ name }, node) => name === 'Text' && node.textContent === value),
    press: (value) => act(async () => {
      const button = label(value);
      assert.ok(button, `expected button ${value}`);
      assert.equal(Boolean(button.props.disabled), false);
      button.props.onPress({ stopPropagation: noop });
    }),
    nativeFocus: () => act(async () => {
      const input = state.input();
      state.focused = input.node;
      state.keyboardVisible = true;
      input.props.onFocus();
    }),
    tapEditor: () => act(async () => {
      const input = state.input();
      // The native EditText can finish a tap before JS processes its press event.
      if (input.props.showSoftInputOnFocus !== false) state.keyboardVisible = true;
      input.props.onPressIn({});
    }),
    selection: (start, end = start) => act(async () => state.input().props.onSelectionChange({ nativeEvent: { selection: { start, end } } })),
    scope: (props, nextValue) => act(async () => { Object.assign(state, props); setDraft(nextValue); render(); }),
    hold: async () => {
      const count = state.captures.length;
      await act(async () => state.surface().props.onResponderGrant(contact()));
      await act(async () => t.mock.timers.tick(250));
      assert.equal(state.captures.length, count + 1);
      return state.captures.at(-1);
    },
    move: (x) => act(async () => state.surface().props.onResponderMove(contact(x))),
    release: (x) => act(async () => state.surface().props.onResponderRelease(contact(x, 0))),
  });
}

for (const [dx, prompt, tint] of [[-64, '松手取消', '#9e3643'], [62, '松手编辑文字', '#00776a']]) {
  test(`a text hold reveals the current ${prompt} gesture when the keyboard finishes closing`, async (t) => {
    const chat = await mount(t);
    await chat.nativeFocus();
    await chat.setKeyboardInsetActive(true);
    const recording = await chat.hold();
    await chat.move(dx);
    await act(async () => recording.snapshot('键盘收起期间的预览'));
    assert.equal(chat.text('左滑取消'), undefined);
    assert.equal(chat.text('键盘收起期间的预览'), undefined);
    assert.equal(chat.find(({ id }) => id === 'voice-hold-arc'), undefined);

    await chat.setKeyboardInsetActive(false);
    assert.ok(chat.text('左滑取消'));
    assert.ok(chat.text(prompt));
    assert.ok(chat.text('键盘收起期间的预览'));
    assert.ok(chat.find(({ stopColor }) => stopColor === tint));
    assert.equal(chat.captures.length, 1);
    await chat.release(dx);
    assert.equal(recording.signal.aborted, dx < 0);
    assert.equal(recording.finishes, dx > 0 ? 1 : 0);
  });
}

test('canceling before the keyboard finishes closing never reveals the recording layer', async (t) => {
  const chat = await mount(t);
  await chat.nativeFocus();
  await chat.setKeyboardInsetActive(true);
  const recording = await chat.hold();
  await chat.move(-64);
  await chat.release(-64);
  await chat.setKeyboardInsetActive(false);
  assert.ok(recording.signal.aborted);
  assert.equal(chat.text('左滑取消'), undefined);
  assert.deepEqual(chat.sends, []);
});

test('an existing draft stays a native editor during a normal long press', async (t) => {
  const chat = await mount(t, { draft: '保留原有草稿' });
  const field = chat.input().node;
  assert.equal(chat.surface().props.pointerEvents, 'none');
  await act(async () => {
    chat.input().props.onPressIn({});
    t.mock.timers.tick(300);
  });
  assert.equal(chat.input().node, field);
  assert.equal(chat.input().props.value, '保留原有草稿');
  assert.equal(chat.captures.length, 0);
  assert.deepEqual(chat.writes, []);
  assert.ok(chat.label('本地测试模型'));
  assert.ok(chat.label('点击说话'));
});

test('a typed draft moves the attachment button out of the input and keeps the draft tools in order', async (t) => {
  const pinnedLabel = '联网搜索';
  const chat = await mount(t, { models: [{ ...model, controls: [{
    id: 'web_search', label: pinnedLabel, type: 'toggle', placement: 'toolbar', icon: 'globe', default: 'off', options: [],
  }] }] });
  const inputRow = chat.label('添加附件').node.parentNode;
  assert.ok(chat.find(({ name }) => name === 'TextInput', inputRow));
  assert.equal(chat.label('相机').node.parentNode, inputRow);
  assert.equal(chat.label('拍照答疑'), undefined);

  await chat.scope({}, '已有正文');
  const strip = chat.find(({ name, horizontal }) => name === 'ScrollView' && horizontal).node;
  const attachment = chat.label('添加附件').node;
  function toolLabels(node) {
    const props = hostProps.get(node);
    return props?.name === 'Pressable' ? [props.accessibilityLabel] : node.childNodes.flatMap(toolLabels);
  }
  assert.deepEqual(toolLabels(strip), [model.platformModelName, '点击说话', '拍照答疑', pinnedLabel]);
  assert.equal(strip.parentNode, attachment.parentNode);
  assert.equal(chat.find(({ name }) => name === 'CirclePlus', inputRow), undefined);

  await chat.press('添加附件');
  assert.equal(chat.label('关闭附件面板').props.accessibilityState.expanded, true);
  assert.ok(chat.text('相册'));
  assert.ok(chat.text('文件'));
  await chat.press('关闭附件面板');
  await chat.press('拍照答疑');
  const camera = chat.find(({ name }) => name === 'CameraComposer');
  assert.equal(camera.props.mode, 'problem');
  await act(async () => camera.props.onClose());

  await chat.press('点击说话');
  const hiddenTools = hostProps.get(strip.parentNode);
  assert.equal(hiddenTools.pointerEvents, 'none');
  assert.equal(hiddenTools.importantForAccessibility, 'no-hide-descendants');
  assert.ok(chat.label('正在倾听，点此结束'));
});

test('model rows show the Web input icons and description in canonical order', async (t) => {
  const chat = await mount(t, { models: [{ ...model,
    inputModalities: ['video', 'pdf', 'text', 'attachment', 'document', 'image', 'audio', 'attachment', 'question_search'],
  }] });
  await chat.press(model.platformModelName);
  await chat.press(`切换模型，当前为${model.platformModelName}`);
  await act(() => hostProps.get(chat.text('其他').node.parentNode).onPress());

  const row = chat.label(`${model.platformModelName}，支持输入：图片、PDF、音频、视频、文档、文件`);
  assert.ok(row);
  const badges = chat.find(({ importantForAccessibility }) => importantForAccessibility === 'no-hide-descendants', row.node);
  assert.deepEqual(badges.node.childNodes.map((node) => hostProps.get(node).name),
    ['ImageIcon', 'FileText', 'AudioLines', 'Video', 'Files', 'Paperclip']);
});

test('channel-specific file badges follow the effective inputs supplied for each model', async (t) => {
  const channel = { ...model, vendorName: '本地渠道', protocolsJSON: '["chat01"]' };
  const chat = await mount(t, { models: [
    { ...channel, platformModelName: '支持原件', inputModalities: ['attachment', 'image', 'text'] },
    { ...channel, platformModelName: '仅文本', inputModalities: ['text'] },
    { ...channel, platformModelName: '能力未知', outputModalities: ['image'] },
  ] });
  await chat.press('支持原件');
  await chat.press('切换模型，当前为支持原件');
  await act(() => hostProps.get(chat.text('本地渠道').node.parentNode).onPress());

  const attachmentRow = chat.label('支持原件，支持输入：图片、文件');
  assert.ok(chat.find(({ name }) => name === 'Paperclip', attachmentRow.node));
  for (const name of ['仅文本', '能力未知']) {
    const row = chat.label(name);
    assert.ok(row);
    assert.equal(chat.find(({ importantForAccessibility }) => importantForAccessibility === 'no-hide-descendants', row.node), undefined);
  }
});

for (const [name, viewport, lastCompact, firstExpanded] of [
  ['phone', { width: 360, height: 712 }, 66, 88],
  ['portrait tablet', { width: 800, height: 1024 }, 154, 176],
  ['landscape with keyboard', { width: 800, height: 175 }, 66, 88],
]) {
  test(`the ${name} offers expansion at its measured threshold and keeps the same focused editor`, async (t) => {
    const chat = await mount(t, { draft: '这段文字会随宽度自然折行。', viewport });
    const measure = height => act(async () => chat.input().props.onContentSizeChange({ nativeEvent: { contentSize: { width: 200, height } } }));
    await chat.nativeFocus();
    await chat.selection(2, 4);
    const field = chat.input().node;
    await measure(lastCompact);
    assert.equal(chat.label('展开输入框'), undefined);
    await measure(firstExpanded);
    await chat.press('展开输入框');
    assert.ok(chat.label('收起输入框'));
    assert.equal(chat.input().node, field);
    assert.equal(chat.focused, field);
    await chat.press('收起输入框');
    assert.equal(chat.focused, field);
    assert.equal(chat.keyboardVisible, true);
    assert.deepEqual(chat.writes, []);
    await chat.press('展开输入框');
    await chat.press('发送');
    assert.deepEqual(chat.sends, ['这段文字会随宽度自然折行。']);
    assert.equal(chat.label('收起输入框'), undefined);
  });
}

test('a stale native change cannot clear an existing draft as dictation starts', async (t) => {
  const chat = await mount(t, { draft: '保留原稿' });
  await act(async () => {
    const { props } = chat.input();
    chat.label('点击说话').props.onPress({ stopPropagation: noop });
    props.onChangeText('');
  });
  assert.equal(chat.input().props.value, '保留原稿');
  assert.deepEqual(chat.writes, []);
  const [recording] = chat.captures;
  assert.ok(recording);
  await act(async () => recording.snapshot('继续听写'));
  assert.equal(chat.input().props.value, '保留原稿\n继续听写');
});

for (const [action, dx] of [['cancel', -68], ['edit', 68]]) {
  test(`a long press on the empty editor can slide to ${action} before the JS hold timer runs`, async (t) => {
    const chat = await mount(t);
    const surface = chat.label('发消息或按住说话');
    assert.equal(surface.node, chat.surface().node);
    const event = (x, time, touches = 1) => ({
      nativeEvent: { ...contact(x, touches).nativeEvent, timestamp: time },
    });
    await act(async () => surface.props.onResponderGrant(event(0, 1000)));
    assert.equal(chat.captures.length, 0);
    // Android's move was sampled after the hold threshold; its JS timer is still queued.
    await act(async () => chat.surface().props.onResponderMove(event(dx, 1340)));
    assert.ok(chat.text(action === 'cancel' ? '松手取消' : '松手编辑文字'));
    await act(async () => t.mock.timers.tick(250));
    assert.equal(chat.captures.length, 1);
    const [recording] = chat.captures;
    await act(async () => recording.snapshot('转写预览'));
    await act(async () => chat.surface().props.onResponderRelease(event(dx, 1450, 0)));
    assert.equal(recording.signal.aborted, action === 'cancel');
    assert.equal(recording.finishes, action === 'cancel' ? 0 : 1);
    await act(async () => recording.resolve('待编辑'));
    assert.deepEqual(chat.writes, action === 'cancel' ? [] : ['待编辑']);
    assert.deepEqual(chat.sends, []);
  });
}

test('holding an empty draft shows the live preview and releases to exactly one send', async (t) => {
  const chat = await mount(t);
  const recording = await chat.hold();
  assert.ok(chat.text('松手发送'));
  assert.ok(chat.find(({ stopColor }) => stopColor === '#1665cb'));
  await act(async () => recording.snapshot('实时预览'));
  assert.ok(chat.text('实时预览'));
  assert.equal(chat.input().props.value, '');
  await chat.release(0);
  await chat.release(0);
  assert.ok(chat.text('实时预览'));
  assert.equal(recording.finishes, 1);
  await act(async () => recording.resolve('定稿发送'));
  assert.deepEqual(chat.sends, ['定稿发送']);
  assert.deepEqual(chat.writes, []);
  assert.equal(chat.text('实时预览'), undefined);
});

test('a left swipe cancels direct recognition without affecting the next hold-to-send', async (t) => {
  const chat = await mount(t, { dark: true, direct: true, messages: [] });
  const recording = await chat.hold();
  await act(async () => recording.snapshot('已取消的预览'));
  assert.ok(chat.find(({ stopColor }) => stopColor === '#76baff'));
  await chat.move(-64);
  assert.ok(chat.text('松手取消'));
  assert.ok(chat.find(({ stopColor }) => stopColor === '#ff9d9c'));
  await chat.release(-64);
  assert.equal(recording.signal.aborted, true);
  assert.equal(recording.finishes, 0);
  const next = await chat.hold();
  await act(async () => {
    recording.snapshot('过期预览');
    recording.fail(new Error('旧连接中断'), '过期片段');
    recording.resolve('过期结果');
  });
  assert.deepEqual(chat.sends, []);
  assert.deepEqual(chat.writes, []);
  assert.equal(chat.text('过期预览'), undefined);
  assert.equal(chat.text('过期片段'), undefined);
  await chat.release(0);
  await act(async () => next.resolve('新录音定稿'));
  assert.deepEqual(chat.sends, ['新录音定稿']);
  assert.deepEqual(chat.writes, []);
});

test('a right swipe inserts the final text, focuses typing and leaves sending to the user', async (t) => {
  const chat = await mount(t);
  const recording = await chat.hold();
  await chat.move(62);
  assert.ok(chat.text('松手编辑文字'));
  assert.ok(chat.find(({ stopColor }) => stopColor === '#00776a'));
  await chat.release(62);
  await act(async () => recording.resolve('待编辑'));
  assert.deepEqual(chat.writes, ['待编辑']);
  assert.deepEqual(chat.sends, []);
  assert.equal(chat.focused, chat.input().node);
  assert.equal(chat.keyboardVisible, true);
  assert.deepEqual(chat.input().props.selection, { start: 3, end: 3 });
});

for (const finishing of [false, true]) {
  test(`a withdrawn interim never reappears after an error (finishing: ${finishing})`, async (t) => {
    const chat = await mount(t, { draft: '原来的文字' });
    await chat.press('点击说话');
    const [recording] = chat.captures;
    await act(async () => recording.snapshot('临时猜测'));
    assert.equal(chat.input().props.value, '原来的文字\n临时猜测');
    if (finishing) await act(async () => chat.handle.current.stopDictation());
    await act(async () => recording.snapshot(''));
    assert.equal(chat.input().props.value, '原来的文字');
    await act(async () => recording.fail(new Error('识别中断')));
    assert.equal(chat.input().props.value, '原来的文字');
    assert.deepEqual(chat.writes, finishing ? ['原来的文字\n临时猜测', '原来的文字'] : []);
    assert.deepEqual(chat.sends, []);
  });
}

test('a retraction and failure in the same native event batch keep the old draft', async (t) => {
  const chat = await mount(t, { draft: '原稿' });
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('临时词'));
  await act(async () => { recording.snapshot(''); recording.fail(new Error('中断')); });
  assert.equal(chat.input().props.value, '原稿');
  assert.deepEqual(chat.writes, []);
});

for (const endedBy of ['duration limit', 'recognizer']) {
  test(`dictation finishes into the draft once when stopped by the ${endedBy}`, async (t) => {
    const chat = await mount(t, { draft: '上段' });
    await chat.press('点击说话');
    const [recording] = chat.captures;
    await act(async () => recording.snapshot('这段'));
    await act(async () => endedBy === 'duration limit' ? t.mock.timers.tick(recording.duration + 1) : recording.endInput());
    assert.equal(recording.finishes, 1);
    assert.equal(chat.label('发送').props.disabled, false);
    assert.deepEqual(chat.writes, ['上段\n这段']);
    await act(async () => { chat.handle.current.stopDictation(); recording.resolve('这段定稿'); });
    assert.equal(recording.finishes, 1);
    assert.deepEqual(chat.writes, ['上段\n这段', '上段\n这段定稿']);
    assert.deepEqual(chat.sends, []);
  });
}

test('hold at the recording limit still waits for the user to release or cancel', async (t) => {
  const chat = await mount(t);
  const recording = await chat.hold();
  await act(async () => t.mock.timers.tick(recording.duration + 1));
  assert.equal(recording.finishes, 0);
  assert.ok(chat.text('已到录音时限，松手发送'));
  await chat.move(-75);
  assert.ok(chat.text('已到录音时限，松手取消'));
  await chat.release(-75);
  assert.deepEqual(chat.writes, []);
  assert.deepEqual(chat.sends, []);
});

for (const interruption of ['recognition error', 'empty final result']) {
  test(`a hold keeps available words for editing after ${interruption}`, async (t) => {
    const chat = await mount(t);
    const recording = await chat.hold();
    await act(async () => recording.snapshot('可编辑的临时转写'));
    if (interruption === 'recognition error') {
      await act(async () => recording.fail(new Error('模拟识别中断')));
      await chat.release(0);
    } else {
      await chat.release(0);
      await act(async () => recording.resolve(''));
    }
    assert.equal(chat.input().props.value, '可编辑的临时转写');
    assert.deepEqual(chat.writes, ['可编辑的临时转写']);
    assert.deepEqual(chat.sends, []);
  });
}

for (const [scenario, released, partial] of [
  ['while holding saves the available words', false, '已保留的片段'],
  ['after release saves the available words', true, '已保留的片段'],
  ['without recoverable words leaves the draft empty', true, ''],
]) {
  test(`direct interruption ${scenario}`, async (t) => {
    const chat = await mount(t, { direct: true, messages: [] });
    const recording = await chat.hold();
    await act(async () => recording.snapshot('录音中的临时预览'));
    if (released) await chat.release(0);
    const finishCount = released ? 1 : 0;
    assert.equal(recording.finishes, finishCount);

    await act(async () => recording.fail(new Error('语音连接已中断'), partial));
    assert.equal(recording.signal.aborted, true);
    assert.equal(chat.text('录音中的临时预览'), undefined);
    if (partial) assert.ok(chat.label('点击说话'));
    assert.equal(chat.input().props.value, partial);
    if (!released) await chat.release(0);
    await act(async () => recording.resolve('迟到的定稿'));
    assert.equal(recording.finishes, finishCount);
    assert.deepEqual(chat.writes, partial ? [partial] : []);
    assert.deepEqual(chat.sends, []);
  });
}

test('direct dictation can resume at the caret after an interruption saves the selected replacement', async (t) => {
  const chat = await mount(t, { draft: '甲旧词乙', direct: true, messages: [] });
  await chat.nativeFocus();
  await chat.selection(1, 3);
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('临时预览'));
  await act(async () => recording.fail(new Error('语音连接已中断'), '保留🙂'));
  assert.equal(chat.input().props.value, '甲保留🙂乙');
  assert.deepEqual(chat.input().props.selection, { start: 5, end: 5 });
  assert.deepEqual(chat.writes, ['甲保留🙂乙']);

  await chat.press('点击说话');
  assert.equal(chat.captures.length, 2);
  const next = chat.captures[1];
  await act(async () => next.snapshot('续写'));
  assert.equal(chat.input().props.value, '甲保留🙂续写乙');
  await chat.press('正在倾听，点此结束');
  await act(async () => next.resolve('续写完成'));
  assert.equal(chat.input().props.value, '甲保留🙂续写完成乙');
  assert.deepEqual(chat.input().props.selection, { start: 9, end: 9 });
  assert.deepEqual(chat.writes, ['甲保留🙂乙', '甲保留🙂续写乙', '甲保留🙂续写完成乙']);
  assert.deepEqual(chat.sends, []);
});

for (const open of [false, true]) {
  test(`dictation reuses the input and ${open ? 'keeps' : 'does not open'} the keyboard`, async (t) => {
    const chat = await mount(t, { draft: '甲旧词乙' });
    const field = chat.input().node;
    if (open) await chat.nativeFocus();
    await chat.selection(1, 3);
    await chat.press('点击说话');
    const [recording] = chat.captures;
    assert.ok(recording);
    assert.equal(chat.focused, field);
    assert.deepEqual(chat.focusSoftInput, open ? [] : [false]);
    assert.equal(chat.keyboardVisible, open);
    assert.equal(chat.dismissals, 0);
    await act(async () => recording.snapshot('新🙂'));
    assert.equal(chat.input().node, field);
    assert.equal(chat.input().props.value, '甲新🙂乙');
    assert.deepEqual(chat.input().props.selection, { start: 4, end: 4 });
    assert.equal(chat.input().props.cursorColor, '#1665cb');
    assert.equal(chat.input().props.selectionColor, chat.input().props.cursorColor);
    assert.equal(chat.input().props.selectionHandleColor, chat.input().props.cursorColor);
    assert.deepEqual(chat.writes, []);
    if (open) await chat.press('正在倾听，点此结束');
    else await act(async () => {
      assert.equal(chat.handle.current.stopDictation(), true);
      assert.equal(chat.handle.current.stopDictation(), true);
    });
    assert.equal(chat.input().node, field);
    assert.equal(chat.input().props.value, '甲新🙂乙');
    assert.equal(chat.keyboardVisible, open);
    assert.deepEqual(chat.writes, ['甲新🙂乙']);
    await act(async () => recording.resolve('修正后'));
    assert.equal(recording.finishes, 1);
    assert.equal(chat.input().node, field);
    assert.equal(chat.input().props.value, '甲修正后乙');
    assert.deepEqual(chat.input().props.selection, { start: 4, end: 4 });
    assert.deepEqual(chat.writes, ['甲新🙂乙', '甲修正后乙']);
    assert.deepEqual(chat.sends, []);
    assert.equal(chat.keyboardVisible, open);
  });
}

for (const messages of [[], [{ publicID: 'existing', role: 'assistant' }]]) {
  test(`a blank timeline tap stops dictation in ${messages.length ? 'a conversation with messages' : 'a new conversation'}`, async (t) => {
    const chat = await mount(t, { draft: '保留原稿', messages });
    await chat.nativeFocus();
    assert.equal(chat.find(({ onTouchStart, onTouchEnd }) => Boolean(onTouchStart && onTouchEnd)), undefined);
    await chat.press('点击说话');
    const [recording] = chat.captures;
    const surface = chat.find(({ onTouchStart, onTouchEnd }) => Boolean(onTouchStart && onTouchEnd));
    assert.ok(surface, 'dictation enables the timeline touch handlers');
    if (messages.length) assert.equal(surface.props.keyboardShouldPersistTaps, 'always');
    const target = messages.length ? chat.scrollContent : surface.node;
    const touch = (x, touches, timestamp, touched = target) => ({
      target: touched, currentTarget: surface.node, nativeEvent: { ...contact(x, touches).nativeEvent, timestamp },
    });
    await act(async () => {
      surface.props.onTouchStart(touch(0, 1, 100, {}));
      surface.props.onTouchEnd(touch(0, 0, 200, {}));
      surface.props.onTouchStart(touch(0, 1, 300));
      surface.props.onTouchMove(touch(20, 1, 320));
      surface.props.onTouchEnd(touch(20, 0, 400));
    });
    assert.equal(recording.finishes, 0);
    await act(async () => recording.snapshot('空白处停止后的预览'));
    await act(async () => {
      surface.props.onTouchStart(touch(0, 1, 500));
      surface.props.onTouchEnd(touch(2, 0, 600));
    });
    assert.equal(recording.finishes, 1);
    assert.deepEqual(chat.writes, ['保留原稿\n空白处停止后的预览']);
    assert.equal(chat.find(({ onTouchStart, onTouchEnd }) => Boolean(onTouchStart && onTouchEnd)), undefined);
    await act(async () => recording.resolve('空白处停止后的定稿'));
    assert.deepEqual(chat.writes, ['保留原稿\n空白处停止后的预览', '保留原稿\n空白处停止后的定稿']);
    assert.equal(chat.keyboardVisible, true);
  });
}

test('stopping without any transcript keeps the existing draft untouched', async (t) => {
  const chat = await mount(t, { draft: '原稿' });
  await chat.press('点击说话');
  assert.equal(chat.input().props.value, '原稿');
  await chat.press('正在倾听，点此结束');
  await act(async () => chat.captures[0].resolve(''));
  assert.equal(chat.input().props.value, '原稿');
  assert.deepEqual(chat.writes, []);
  assert.deepEqual(chat.sends, []);
});

test('a final result can fill a stopped dictation with no interim words', async (t) => {
  const chat = await mount(t, { draft: '原稿' });
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await chat.press('正在倾听，点此结束');
  assert.equal(chat.input().props.value, '原稿');
  assert.deepEqual(chat.writes, []);
  await act(async () => recording.resolve('直接收到定稿'));
  assert.deepEqual(chat.writes, ['原稿\n直接收到定稿']);
  assert.deepEqual(chat.sends, []);
});

test('stopped dictation marks pending work and shows its first late preview before the final', async (t) => {
  const chat = await mount(t, { draft: '原稿' });
  await chat.nativeFocus();
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await chat.press('正在倾听，点此结束');
  assert.equal(chat.input().props.value, '原稿');
  assert.equal(chat.input().props.editable, true);
  assert.equal(chat.label('点击说话').props.disabled, false);
  assert.equal(chat.label('发送').props.disabled, false);
  await act(async () => recording.snapshot('尾句先到'));
  assert.equal(chat.input().props.value, '原稿\n尾句先到');
  assert.equal(chat.text('正在补全听写…').props.accessibilityLiveRegion, 'polite');
  assert.equal(chat.focused, chat.input().node);
  await act(async () => recording.resolve('尾句先到'));
  assert.deepEqual(chat.writes, ['原稿\n尾句先到']);
  assert.equal(chat.text('正在补全听写…')?.props.accessibilityLiveRegion, undefined);
  assert.deepEqual(chat.sends, []);
});

test('late dictation previews revise their range without moving a selection outside it', async (t) => {
  const chat = await mount(t, { draft: '甲旧词乙丁', direct: true });
  await chat.nativeFocus();
  await chat.selection(1, 3);
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('初步'));
  await chat.press('正在倾听，点此结束');
  await chat.tapEditor();
  await chat.selection(4, 5);
  await act(async () => recording.snapshot('完整句子'));
  assert.equal(chat.input().props.value, '甲完整句子乙丁');
  assert.deepEqual(chat.input().props.selection, { start: 6, end: 7 });
  await act(async () => recording.snapshot('完整句子'));
  await act(async () => recording.resolve('改正'));
  assert.deepEqual(chat.writes, ['甲初步乙丁', '甲完整句子乙丁', '甲改正乙丁']);
  assert.deepEqual(chat.input().props.selection, { start: 4, end: 5 });
  assert.equal(chat.keyboardVisible, true);
});

test('dictation can keep the last recoverable words when stop and a preview arrive together', async (t) => {
  const chat = await mount(t, { draft: '原稿', direct: true });
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => {
    chat.handle.current.stopDictation();
    recording.snapshot('停麦时收到的词');
  });
  assert.equal(chat.input().props.value, '原稿\n停麦时收到的词');
  await act(async () => recording.fail(new Error('识别中断'), '可保留的词'));
  assert.deepEqual(chat.writes, ['原稿\n停麦时收到的词', '原稿\n可保留的词']);
  assert.equal(chat.text('正在补全听写…'), undefined);
  assert.ok(chat.text('识别中断'));
});

test('manual editing takes ownership before a pending final result arrives', async (t) => {
  const chat = await mount(t, { draft: '原稿' });
  await chat.nativeFocus();
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('初步文字'));
  assert.equal(chat.input().props.value, '原稿\n初步文字');
  await chat.press('正在倾听，点此结束');
  assert.deepEqual(chat.writes, ['原稿\n初步文字']);
  assert.equal(chat.focused, chat.input().node);
  assert.equal(chat.keyboardVisible, true);
  await act(async () => chat.input().props.onChangeText('用户修改后的草稿'));
  assert.equal(recording.signal.aborted, true);
  await act(async () => { recording.snapshot('迟到预览'); recording.resolve('迟到定稿'); });
  assert.equal(chat.input().props.value, '用户修改后的草稿');
  assert.deepEqual(chat.writes, ['原稿\n初步文字', '用户修改后的草稿']);
  assert.deepEqual(chat.sends, []);
});

test('Android Back discards the active preview and restores its original selection for the next dictation', async (t) => {
  const chat = await mount(t, { draft: '甲旧词乙', direct: true });
  await chat.selection(1, 3);
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('临时预览'));
  assert.deepEqual(chat.input().props.selection, { start: 5, end: 5 });
  await act(async () => assert.equal([...chat.backListeners].reverse().some((handle) => handle()), true));
  assert.equal(recording.signal.aborted, true);
  assert.equal(recording.finishes, 0);
  assert.equal(chat.input().props.value, '甲旧词乙');
  assert.deepEqual(chat.input().props.selection, { start: 1, end: 3 });
  assert.deepEqual(chat.writes, []);
  await chat.press('点击说话');
  await act(async () => {
    recording.snapshot('过期片段');
    recording.resolve('过期定稿');
    chat.captures[1].snapshot('新词');
  });
  assert.equal(chat.input().props.value, '甲新词乙');
});

test('a stale native change cannot clear a draft in the same batch as stopping dictation', async (t) => {
  const chat = await mount(t, { draft: '保留原稿' });
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('新增语音'));
  await act(async () => {
    const { props } = chat.input();
    chat.handle.current.stopDictation();
    props.onChangeText('');
  });
  assert.equal(chat.input().props.value, '保留原稿\n新增语音');
  assert.deepEqual(chat.writes, ['保留原稿\n新增语音']);
  assert.equal(recording.signal.aborted, false);
  await act(async () => recording.resolve('新增语音定稿'));
  assert.equal(chat.input().props.value, '保留原稿\n新增语音定稿');
});

test('typing in the same batch as an editor tap can use the accepted handoff', async (t) => {
  const chat = await mount(t, { draft: '原稿' });
  await chat.nativeFocus();
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('预览'));
  await act(async () => {
    const { props } = chat.input();
    props.onPressIn({});
    props.onChangeText('原稿\n预览和手动输入');
  });
  assert.equal(recording.signal.aborted, true);
  assert.equal(chat.input().props.value, '原稿\n预览和手动输入');
  assert.equal(chat.keyboardVisible, true);
  assert.deepEqual(chat.writes, ['原稿\n预览', '原稿\n预览和手动输入']);
});

test('the final result only replaces its dictation range and keeps the moved selection', async (t) => {
  const chat = await mount(t, { draft: '甲旧词乙丁' });
  await chat.nativeFocus();
  await chat.selection(1, 3);
  await chat.press('点击说话');
  const [recording] = chat.captures;
  const changeFromBeforePreview = chat.input().props.onChangeText;
  await act(async () => recording.snapshot('新🙂'));
  await act(async () => chat.input().props.onChangeText('甲新🙂乙丁'));
  assert.equal(recording.signal.aborted, false);
  assert.deepEqual(chat.writes, []);
  await chat.press('正在倾听，点此结束');
  assert.deepEqual(chat.writes, ['甲新🙂乙丁']);
  await act(async () => {
    changeFromBeforePreview('甲新🙂乙丁');
    chat.input().props.onChangeText('甲新🙂乙丁');
  });
  assert.equal(recording.signal.aborted, false);
  await chat.tapEditor();
  await chat.selection(5, 6);
  await act(async () => recording.resolve('定稿'));
  assert.deepEqual(chat.writes, ['甲新🙂乙丁', '甲定稿乙丁']);
  assert.equal(chat.input().props.value, '甲定稿乙丁');
  assert.deepEqual(chat.input().props.selection, { start: 4, end: 5 });
  assert.equal(chat.keyboardVisible, true);
});

test('starting another dictation retains the first draft and drops its late final result', async (t) => {
  const chat = await mount(t, { draft: '原稿', direct: true });
  await chat.press('点击说话');
  const [previous] = chat.captures;
  await act(async () => previous.snapshot('第一段'));
  const previousChange = chat.input().props.onChangeText;
  await chat.press('正在倾听，点此结束');
  assert.deepEqual(chat.writes, ['原稿\n第一段']);
  await chat.press('点击说话');
  const next = chat.captures[1];
  assert.ok(next);
  assert.equal(previous.signal.aborted, true);
  await act(async () => {
    previousChange('');
    previous.snapshot('上一段的迟到尾句');
    previous.resolve('上一段的过期定稿');
    next.snapshot('第二段');
  });
  assert.equal(chat.input().props.value, '原稿\n第一段\n第二段');
  await chat.press('正在倾听，点此结束');
  await act(async () => next.resolve('第二段定稿'));
  assert.deepEqual(chat.writes, ['原稿\n第一段', '原稿\n第一段\n第二段', '原稿\n第一段\n第二段定稿']);
  assert.deepEqual(chat.sends, []);
});

test('the send button can send the visible draft while its final result is pending', async (t) => {
  const chat = await mount(t, { draft: '原稿' });
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('可以发送'));
  await chat.press('正在倾听，点此结束');
  await chat.press('发送');
  assert.equal(recording.signal.aborted, true);
  await act(async () => { recording.snapshot('迟到的尾句'); recording.resolve('过期的定稿'); });
  assert.equal(chat.input().props.value, '');
  assert.deepEqual(chat.sends, ['原稿\n可以发送']);
  assert.deepEqual(chat.writes, ['原稿\n可以发送', '']);
});

test('keyboard send immediately submits the visible draft after tapping the waveform to stop', async (t) => {
  const chat = await mount(t, { draft: '原稿' });
  await chat.nativeFocus();
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('现在发送'));
  await chat.press('正在倾听，点此结束');
  await act(async () => chat.find(({ onKeyboardSubmit }) => Boolean(onKeyboardSubmit)).props.onKeyboardSubmit({
    nativeEvent: { text: chat.input().props.value },
  }));
  assert.deepEqual(chat.sends, ['原稿\n现在发送']);
  await act(async () => recording.resolve('迟到定稿'));
  assert.equal(chat.input().props.value, '');
});

test('the native keyboard submit stops dictation and a later submit sends the committed draft', async (t) => {
  const chat = await mount(t, { draft: '原稿' });
  await chat.nativeFocus();
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('初稿'));
  const submit = () => act(async () => chat.find(({ onKeyboardSubmit }) => Boolean(onKeyboardSubmit)).props.onKeyboardSubmit({
    nativeEvent: { text: chat.input().props.value },
  }));
  await submit();
  await submit();
  assert.equal(recording.finishes, 1);
  assert.deepEqual(chat.sends, []);
  await act(async () => recording.resolve('定稿'));
  assert.deepEqual(chat.writes, ['原稿\n初稿', '原稿\n定稿']);
  assert.deepEqual(chat.sends, []);
  await submit();
  assert.deepEqual(chat.sends, ['原稿\n定稿']);
});

test('tapping the editor keeps its visible words and cancels dictation', async (t) => {
  const chat = await mount(t, { draft: '甲乙' });
  await chat.nativeFocus();
  await chat.selection(1);
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('临时'));
  await act(async () => chat.input().props.onPressIn({}));
  assert.equal(recording.signal.aborted, true);
  await act(async () => { recording.snapshot('迟到预览'); recording.resolve('迟到定稿'); });
  assert.equal(chat.input().props.value, '甲临时乙');
  assert.deepEqual(chat.writes, ['甲临时乙']);
  assert.equal(chat.keyboardVisible, true);
});

test('the first tap on a silently focused editor opens the keyboard and keeps the visible preview', async (t) => {
  const chat = await mount(t, { draft: '甲乙' });
  await chat.selection(1);
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('临时'));
  assert.equal(chat.keyboardVisible, false);
  await chat.tapEditor();
  assert.equal(chat.keyboardVisible, true);
  assert.equal(chat.focused, chat.input().node);
  assert.equal(recording.signal.aborted, true);
  assert.deepEqual(chat.writes, ['甲临时乙']);
});

test('dictation keeps the Android keyboard hidden when the editor still has focus after IME dismissal', async (t) => {
  const chat = await mount(t, { draft: '甲乙' });
  await chat.nativeFocus();
  chat.keyboardVisible = false;
  await chat.selection(1);
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('临时'));
  assert.equal(chat.focused, chat.input().node);
  assert.equal(chat.input().props.showSoftInputOnFocus, false);
  assert.equal(chat.keyboardVisible, false);
  assert.deepEqual(chat.focusSoftInput, []);
  await chat.tapEditor();
  assert.equal(chat.keyboardVisible, true);
  assert.equal(chat.focused, chat.input().node);
  assert.deepEqual(chat.writes, ['甲临时乙']);
});

test('tapping back into a draft before any preview leaves its text and selection alone', async (t) => {
  const chat = await mount(t, { draft: '甲乙丙' });
  await chat.nativeFocus();
  await chat.selection(1, 2);
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => chat.input().props.onPressIn({}));
  assert.equal(recording.signal.aborted, true);
  assert.deepEqual(chat.writes, []);
  await chat.press('点击说话');
  await act(async () => chat.captures[1].snapshot('新词'));
  assert.equal(chat.input().props.value, '甲新词丙');
});

test('an externally replaced draft cancels dictation within the same conversation', async (t) => {
  const chat = await mount(t, { draft: '旧草稿' });
  await chat.press('点击说话');
  const [recording] = chat.captures;
  await act(async () => recording.snapshot('旧草稿预览'));
  await chat.press('正在倾听，点此结束');
  await chat.scope({}, '已替换的新草稿');
  assert.equal(recording.signal.aborted, true);
  await act(async () => recording.resolve('旧草稿定稿'));
  assert.equal(chat.input().props.value, '已替换的新草稿');
  assert.deepEqual(chat.writes, ['旧草稿\n旧草稿预览']);
  assert.deepEqual(chat.sends, []);
});

for (const scope of [{ accountKey: 'account-b' }, { sessionID: 'session-b' }, { conversationKey: 'chat-b' }]) {
  test(`switching ${Object.keys(scope)[0]} drops late direct recognition even if the new draft matches`, async (t) => {
    const chat = await mount(t, { draft: '相同草稿', direct: true });
    await chat.press('点击说话');
    const [recording] = chat.captures;
    await act(async () => recording.snapshot('旧会话预览'));
    await chat.press('正在倾听，点此结束');
    await chat.scope(scope, '相同草稿');
    assert.equal(recording.signal.aborted, true);
    await act(async () => {
      recording.fail(new Error('旧连接中断'), '迟到片段');
      recording.resolve('旧会话定稿');
      recording.snapshot('迟到预览');
    });
    assert.equal(chat.input().props.value, '相同草稿');
    assert.deepEqual(chat.writes, ['相同草稿\n旧会话预览']);
    assert.deepEqual(chat.sends, []);
  });
}

test('a tap and native caret move in the same event turn set the next dictation position', async (t) => {
  const chat = await mount(t, { draft: '甲乙' });
  await chat.nativeFocus();
  await chat.selection(1);
  await chat.press('点击说话');
  await act(async () => chat.captures[0].snapshot('临时'));
  await act(async () => {
    const { props } = chat.input();
    props.onPressIn({});
    props.onSelectionChange({ nativeEvent: { selection: { start: 0, end: 0 } } });
    props.onSelectionChange({ nativeEvent: { selection: props.selection } });
  });
  assert.deepEqual(chat.writes, ['甲临时乙']);
  await chat.press('点击说话');
  await act(async () => chat.captures[1].snapshot('下一段'));
  assert.equal(chat.input().props.value, '下一段甲临时乙');
});

async function checkRelayDictationRetry(t, relayProvider) {
  const sockets = [];
  class LocalSocket {
    static OPEN = 1;
    readyState = LocalSocket.OPEN;
    constructor() { sockets.push(this); }
    close() { this.readyState = 3; }
    send() {}
    receive(event) { this.onmessage({ data: JSON.stringify(event) }); }
  }
  const original = globalThis.WebSocket;
  globalThis.WebSocket = LocalSocket;
  t.after(() => { globalThis.WebSocket = original; });
  const chat = await mount(t, { draft: '我是', relayProvider });
  await chat.nativeFocus();
  await chat.selection(1);
  await chat.press('点击说话');
  await act(async () => sockets[0].receive({ session_id: 'test-1', sequence: 1, type: 'ready' }));
  await act(async () => sockets[0].receive({ session_id: 'test-1', type: 'error', code: 'speech.backpressure' }));
  assert.equal(chat.input().props.value, '我是');
  assert.deepEqual(chat.writes, []);
  assert.ok(chat.text('语音服务暂时跟不上录音，请重试'));
  await chat.press('点击说话');
  await act(async () => sockets[1].receive({ session_id: 'test-2', sequence: 1, type: 'ready' }));
  await act(async () => sockets[1].receive({ session_id: 'test-2', sequence: 2, type: 'transcript', text: '也' }));
  assert.equal(chat.input().props.value, '我也是');
  assert.deepEqual(chat.sends, []);
}

for (const provider of ['doubao-ime', 'wetype']) {
  test(`${provider} relay backpressure during tap dictation preserves the draft and insertion point on retry`,
    t => checkRelayDictationRetry(t, provider));
}
