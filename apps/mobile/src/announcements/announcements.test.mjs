import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';

const native = `
  import { useLayoutEffect } from 'react';
  export const node = (name, leaf = false) => (props) => {
    useLayoutEffect(() => {
      const item = { name, props };
      const { mounted } = globalThis.announcementNative;
      mounted.add(item);
      return () => mounted.delete(item);
    });
    return leaf ? null : props.children;
  };
  export const View = node('View'), Text = node('Text', true), Pressable = node('Pressable');
  export const ScrollView = node('ScrollView'), Modal = node('Modal'), ActivityIndicator = node('ActivityIndicator', true);
  export const StyleSheet = { create: (styles) => styles, hairlineWidth: 1 };
  export const Platform = { OS: 'android' };
  export const ToastAndroid = { SHORT: 0, show: (message) => globalThis.announcementNative.toasts.push(message) };
  export const Alert = { alert: () => { throw new Error('Expected an Android toast'); } };
  export const AppState = {
    get currentState() { return globalThis.announcementNative.state; },
    addEventListener(_, listener) {
      globalThis.announcementNative.listeners.add(listener);
      return { remove: () => globalThis.announcementNative.listeners.delete(listener) };
    },
  };
`;
const stubs = {
  'react-native': native,
  'react-native-safe-area-context': `import { View } from 'react-native'; export const SafeAreaView = View;`,
  'lucide-react-native': 'export const ArrowLeft = () => null, ChevronRight = () => null, Check = () => null, X = () => null;',
  '../chat/ui/controls': `import { node } from 'react-native'; export const IconButton = node('Button', true), TextButton = IconButton;`,
  './controls': `import { node } from 'react-native'; export const MenuRow = node('MenuRow', true);`,
  './anchored-menu': `export const AnchoredMenu = ({ children }) => children;`,
  '../chat/ui/message-markdown': `import { node } from 'react-native'; export const MessageMarkdown = node('Markdown', true);`,
  '../chat/ui/rich-reader': `import { node } from 'react-native'; export const RichReader = node('RichReader', true);`,
  '../pictures/PictureViewer': `import { node } from 'react-native'; export const PictureViewer = node('PictureViewer', true);`,
  '../system/android-system-bars': 'export const AndroidSystemBars = () => null;',
  '../theme/mobile-theme': `export const useMobileTheme = () => ({ dark: false, colors: { danger: 'red', accent: 'orange' } });`,
  '../session/use-mobile-capabilities': `export const useMobileCapabilities = () => ({ announcements: true });`,
  '../session/host': `export async function readData(response) {
    if (!response.ok) throw new Error('Request failed');
    return (await response.json()).data;
  }`,
  './host': `export { readData } from '../session/host';`,
};

const { outputFiles } = await build({
  stdin: {
    contents: `export * from './announcement-host'; export * from '../chat/ui/account-menu';`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
  },
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  plugins: [{
    name: 'native-announcements-fixture',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(stubs, path) ? { path, namespace: 'native' } : null);
      builder.onLoad({ filter: /.*/, namespace: 'native' }, ({ path }) => ({ contents: stubs[path] }));
    },
  }],
});
const module = { exports: {} };
new Function('require', 'module', outputFiles[0].text)(createRequire(import.meta.url), module);
const { AccountMenu, AnnouncementHost, useOpenAnnouncements } = module.exports;

const listPath = '/api/v1/announcements';
const manualPath = `${listPath}?include_dismissed=true`;
const updatedAt = '2026-11-20T12:00:00.000Z';
const news = (id, title, fields = {}) => ({ id, title, updatedAt, contentMarkdown: `**${title}正文**`, type: 'normal', ...fields });
const regular = news(1, '版本更新');
const critical = news(2, '系统维护', { type: 'critical' });
const latest = news(3, '网络提醒', { type: 'warning', updatedAt: '2026-12-01T12:00:00.000Z' });
const stateWrite = (item, action = 'close') => ({ path: `${listPath}/${item.id}/${action}`, updatedAt: item.updatedAt });

async function mount(t, items = [], { initialSecurityRequired = false, handleWrite } = {}) {
  const document = Object.assign(new EventTarget(), { nodeType: 9, documentElement: {}, activeElement: null });
  const container = Object.assign(new EventTarget(), { nodeType: 1, tagName: 'DIV', ownerDocument: document });
  globalThis.window = { document, HTMLIFrameElement: class {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const fixture = { mounted: new Set(), listeners: new Set(), toasts: [], state: 'active', items };
  globalThis.announcementNative = fixture;
  const requests = [], writes = [];
  const dismissed = new Set(), closed = new Set();
  const session = {
    sessionID: 'test-session', origin: 'https://fixture.invalid', user: { locale: 'zh-CN', initialSecurityRequired },
    async request(path, init) {
      requests.push(path);
      if (path === listPath || path === manualPath) return Response.json({ data: fixture.items
        .filter((item) => path === manualPath || !dismissed.has(item.id))
        .map((item) => closed.has(item.id) ? { ...item, closedAt: updatedAt } : item) });
      const [, id, action] = path.match(/\/(\d+)\/(close|dismiss-today)$/);
      writes.push({ path, ...JSON.parse(init.body) });
      if (await handleWrite?.(Number(id), action) === false) return Response.json({}, { status: 500 });
      (action === 'close' ? closed : dismissed).add(Number(id));
      return Response.json({ data: { saved: true } });
    },
  };
  const root = createRoot(container);
  let showMenu, openAnnouncements;
  function Main() {
    const [open, setOpen] = useState(false);
    showMenu = () => setOpen(true);
    openAnnouncements = useOpenAnnouncements();
    return open ? createElement(AccountMenu, {
      session, capabilities: { announcements: true }, anchor: { current: null }, colors: {}, onClose: () => setOpen(false),
    }) : null;
  }
  t.after(async () => {
    await act(() => root.unmount());
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.announcementNative;
  });
  await act(() => root.render(createElement(AnnouncementHost, { session }, createElement(Main))));
  const all = (name) => [...fixture.mounted].filter((entry) => entry.name === name).map((entry) => entry.props);
  const labeled = (name, label) => all(name).find((props) => props.label === label);
  const rows = () => all('Pressable').filter(({ accessibilityRole }) => accessibilityRole === 'button');
  const rowTitle = (props) => props.children[1].props.children[0].props.children;
  return {
    fixture, requests, writes, all,
    rows: () => rows().map(rowTitle),
    unread: () => rows().filter(({ accessibilityHint }) => accessibilityHint === '未读').map(rowTitle),
    text: () => all('Text').map(({ children }) => children),
    button: (label) => labeled('Button', label),
    press: (label) => act(() => labeled('Button', label).onPress()),
    select: (title) => act(() => rows().find((props) => rowTitle(props) === title).onPress()),
    sort: (label) => act(() => all('Pressable').find((props) => props.accessibilityRole === 'tab' && props.children.props.children === label).onPress()),
    back: () => act(() => all('Modal')[0].onRequestClose()),
    showMenu: () => act(showMenu),
    openAnnouncements: () => act(openAnnouncements),
    manualEntry: () => labeled('MenuRow', '公告'),
    changeState: (state) => act(() => {
      fixture.state = state;
      fixture.listeners.forEach((listener) => listener(state));
    }),
  };
}

test('auto shows a list, reading one opens Markdown and Android back returns to the list before closing', async (t) => {
  const view = await mount(t, [regular, critical, { ...latest, closedAt: updatedAt }]);
  assert.deepEqual(view.rows(), [regular.title, critical.title]);
  assert.deepEqual(view.unread(), view.rows());
  assert.ok(view.text().includes('紧急'));
  assert.ok(view.text().includes('2026/11/20'));
  assert.equal(view.all('Markdown').length, 0);
  await view.select(regular.title);
  assert.deepEqual(view.rows(), []);
  assert.equal(view.all('Markdown')[0].content, regular.contentMarkdown);
  assert.deepEqual(view.writes, [stateWrite(regular)]);
  await view.back();
  assert.deepEqual(view.unread(), [critical.title]);
  await view.back();
  assert.equal(view.all('Modal').length, 0);
  assert.deepEqual(view.writes, [stateWrite(regular), stateWrite(critical, 'dismiss-today')]);
  await view.showMenu();
  assert.equal(view.manualEntry().tail, undefined);
});

test('a single unread announcement opens directly, marks itself read and closes on Android back', async (t) => {
  const view = await mount(t, [regular]);
  assert.deepEqual(view.rows(), []);
  assert.equal(view.all('Markdown')[0].content, regular.contentMarkdown);
  assert.equal(view.button('返回公告列表'), undefined);
  assert.deepEqual(view.writes, [stateWrite(regular)]);
  await view.back();
  assert.equal(view.all('Modal').length, 0);
  assert.deepEqual(view.writes, [stateWrite(regular)]);
});

test('the account menu loads dismissed and read entries, keeps the Web sort modes and closes without saving', async (t) => {
  const view = await mount(t, [regular, latest, critical, news(4, '已读公告', { closedAt: updatedAt })]);
  await view.press('关闭');
  const dismissed = [regular, latest, critical].map((item) => stateWrite(item, 'dismiss-today'));
  await view.showMenu();
  await act(() => view.manualEntry().onPress());
  assert.equal(view.requests.at(-1), manualPath);
  assert.deepEqual(view.rows(), [regular.title, latest.title, critical.title, '已读公告']);
  await view.sort('类型');
  assert.deepEqual(view.rows(), [critical.title, latest.title, regular.title, '已读公告']);
  await view.sort('时间');
  assert.deepEqual(view.rows(), [latest.title, critical.title, regular.title, '已读公告']);
  await view.select('已读公告');
  await view.press('返回公告列表');
  assert.deepEqual(view.rows(), [latest.title, critical.title, regular.title, '已读公告']);
  await view.press('关闭');
  assert.equal(view.all('Modal').length, 0);
  assert.deepEqual(view.writes, dismissed);
});

test('mark all as read only submits unread versions and keeps the list open', async (t) => {
  const view = await mount(t, [regular, critical, { ...latest, closedAt: updatedAt }]);
  await view.press('全部已读');
  assert.deepEqual(view.writes, [stateWrite(regular), stateWrite(critical)]);
  assert.deepEqual(view.rows(), [regular.title, critical.title]);
  assert.deepEqual(view.unread(), []);
  assert.equal(view.button('全部已读'), undefined);
  await view.press('关闭');
  assert.equal(view.writes.length, 2);
});

test('returning to the foreground fetches fresh unread announcements and saving does not block closure', async (t) => {
  const read = Promise.withResolvers(), dismiss = Promise.withResolvers();
  const view = await mount(t, [], { handleWrite: (_, action) => action === 'dismiss-today' ? dismiss.promise : read.promise });
  assert.equal(view.all('Modal').length, 0);
  view.fixture.items = [regular, critical, latest];
  await view.changeState('background');
  await view.changeState('active');
  assert.deepEqual(view.requests, [listPath, listPath]);
  await view.select(regular.title);
  await view.press('关闭');
  assert.equal(view.all('Modal').length, 0);
  assert.deepEqual(view.writes, [stateWrite(regular), stateWrite(critical, 'dismiss-today'), stateWrite(latest, 'dismiss-today')]);
  await act(() => { read.resolve(true); dismiss.resolve(false); });
  assert.deepEqual(view.fixture.toasts, ['公告状态保存失败']);
  await view.showMenu();
  assert.equal(view.manualEntry().tail.props.accessibilityLabel, '有未读公告');
});

test('initial security setup blocks automatic and manual announcement requests', async (t) => {
  const view = await mount(t, [regular], { initialSecurityRequired: true });
  await view.changeState('background');
  await view.changeState('active');
  await view.openAnnouncements();
  assert.deepEqual(view.requests, []);
  assert.equal(view.all('Modal').length, 0);
});
