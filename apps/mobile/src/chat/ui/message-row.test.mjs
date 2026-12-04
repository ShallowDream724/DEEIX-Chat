import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const nativeStubs = {
  'react-native': `
    import { createElement } from 'react';
    export const StyleSheet = { create: (styles) => styles, hairlineWidth: 1 };
    export const useWindowDimensions = () => ({ width: 390, scale: 1, fontScale: 1 });
    export const View = ({ children }) => createElement('div', null, children);
    export const Text = ({ children, style }) => {
      const weight = Object.assign({}, ...[style].flat(3)).fontWeight;
      return createElement(Number(weight) >= 600 ? 'strong' : 'span', null, children);
    };
    export const Pressable = ({ children }) => createElement('button', null,
      typeof children === 'function' ? children({ pressed: false }) : children);
    export const ScrollView = View, ActivityIndicator = () => null, TextInput = () => null, Image = () => null;
    export const Animated = { Value: class {}, multiply: () => 0, View }, Easing = {};
    export const Linking = {}, Platform = { OS: 'android' }, I18nManager = { isRTL: false };
  `,
  'react-native-svg': 'export default () => null; export const Defs = null, LinearGradient = null, Rect = null, Stop = null;',
  'lucide-react-native': [
    'ChevronDown', 'ChevronLeft', 'ChevronRight', 'ChevronUp', 'Check', 'Copy', 'ExternalLink', 'FileCode2',
    'FileText', 'Image', 'MoreHorizontal', 'Paperclip', 'RefreshCw', 'Sparkles', 'Square', 'Volume2', 'X',
    'Code2', 'Globe', 'Search', 'Terminal', 'Wrench',
  ].map((name) => `export const ${name} = () => null;`).join('\n'),
  'expo-clipboard': 'export const setStringAsync = async () => true;',
  '../../media/attachments': 'export const pickFileAttachments = () => [], pickImageAttachments = () => [];',
  '../runtime/chat-api': 'export const currentEditValue = () => undefined;',
  './controls': 'export const IconButton = () => null, TextButton = () => null;',
  './chat-web-api': 'export const resolveHttpURL = (origin, path) => new URL(path, origin).href;',
  './message-formula': `import { createElement } from 'react';
    export const MessageFormula = ({ source, inline }) => createElement('math', { display: inline ? 'inline' : 'block' }, source);`,
  './message-image-thumbnail': 'export const MessageImageThumbnail = () => null;',
  './message-time': 'export const MessageTime = () => null;',
  './message-tool-trace-content': 'export const ToolTraceContent = () => null;',
};

const { outputFiles } = await build({
  stdin: {
    contents: "export { MessageRow } from './message-row'; export { TimelineTraceExpansionContext } from './timeline-anchor';",
    resolveDir: fileURLToPath(new URL('./', import.meta.url)),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime'],
  plugins: [{
    name: 'react-native-hosts',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(nativeStubs, path) ? { path, namespace: 'native' } : null);
      builder.onLoad({ filter: /.*/, namespace: 'native' }, ({ path }) => ({ contents: nativeStubs[path] }));
    },
  }],
});
const module = { exports: {} };
new Function('require', 'module', outputFiles[0].text)(createRequire(import.meta.url), module);
const { MessageRow, TimelineTraceExpansionContext } = module.exports;

function renderRow(role, markdown, content = '**重点**', attachmentsList = [], overrides = {}, expandedMessages) {
  const row = createElement(MessageRow, {
    message: { publicID: 'saved', role, content, attachmentsList, versionIDs: [], status: 'success', ...overrides },
    actions: { getMessageTrace: () => assert.fail('a historical render should not fetch trace details') },
    colors: {},
    session: { origin: 'https://example.com' },
    display: { fontDelta: 0, markdown },
  });
  return renderToStaticMarkup(createElement(TimelineTraceExpansionContext.Provider, { value: expandedMessages }, row));
}

test('saved user messages always render Markdown while saved replies follow the Markdown setting', () => {
  assert.match(renderRow('user', false), /<strong>重点<\/strong>/);
  assert.match(renderRow('assistant', false), /\*\*重点\*\*/);
  assert.match(renderRow('assistant', true), /<strong>重点<\/strong>/);
});

test('a single Enter separates two user paragraphs', () => {
  const content = '第一行\n第二行';
  const rendered = renderRow('user', true, content);
  assert.match(rendered, /<span>第一行<\/span>/);
  assert.match(rendered, /<span>第二行<\/span>/);
  assert.match(renderRow('assistant', true, content), /<span>第一行 第二行<\/span>/);
});

test('both saved roles render a table, inline TeX and a display equation in the message itself', () => {
  const content = '| 量 | 公式 |\n| --- | --- |\n| 面积 | $a^2$ |\n\n$$\nA = a^2\n$$';
  for (const role of ['user', 'assistant']) {
    const rendered = renderRow(role, true, content);
    assert.match(rendered, /面积/);
    assert.match(rendered, /<math display="inline">a\^2<\/math>/);
    assert.match(rendered, /<math display="block">\s*A = a\^2\s*<\/math>/);
    assert.doesNotMatch(rendered, /\| ---|查看完整内容/);
  }
});

test('literal HTML code and supported HTML tables do not open the rich reader', () => {
  const content = '`<table>`\n\n<table><tr><td>3 &le; 5</td></tr></table>';
  const rendered = renderRow('assistant', true, content);
  assert.match(rendered, /&lt;table&gt;/);
  assert.match(rendered, /3 ≤ 5/);
  assert.doesNotMatch(rendered, /查看完整内容/);
  assert.match(renderRow('assistant', true, '<table><tr><td colspan="2">合计</td></tr></table>'), /查看完整内容/);
});

test('user attachments remain visible when the message has no prose', () => {
  const render = renderRow('user', false, ' ', [{ fileID: 'report', fileName: '报告.pdf' }]);
  assert.match(render, /<button><span>报告\.pdf<\/span><\/button>/);
  assert.doesNotMatch(render, /<span> <\/span>/);
});

test('a completed reply keeps its final Markdown and generated files visible without mounting its history', () => {
  const file = { fileID: 'report', fileName: '报告.pdf' };
  const event = { eventID: 'think', seq: 2, eventType: 'think', contentMarkdown: '内层推理',
    startedAt: '2026-01-01T12:00:00Z', endedAt: '2026-01-01T12:00:42Z' };
  const html = renderRow('assistant', true, '**最终答复**', [file], { latencyMS: 56_000, processTrace: { events: [event] } });
  assert.match(html, /用时 42s.*报告\.pdf.*<strong>最终答复<\/strong>/);
  assert.doesNotMatch(html, /已思考|内层推理/);
  assert.match(renderRow('assistant', true, '答复', [], { reasoningText: '推理' }), /处理过程/);
  assert.doesNotMatch(renderRow('assistant', true, '答复'), /用时|处理过程/);
  for (const overrides of [{ streaming: true }, { status: 'interrupted' }, { status: 'error' }, {}]) {
    const open = renderRow('assistant', true, '', [], { reasoningText: '内层推理', latencyMS: 42_000, ...overrides });
    assert.match(open, /已思考|正在思考/);
    assert.doesNotMatch(open, /用时/);
  }
});

test('recycled history rows restore only their own expanded process and render saved commentary in order', () => {
  const event = (seq, eventType, contentMarkdown, tool) => ({
    seq, eventType, eventID: String(seq), contentMarkdown,
    payloadJSON: tool && JSON.stringify({ tool_calls: [{ name: tool, tool_call_id: String(seq), status: 'completed' }] }),
  });
  const props = { processTrace: { events: [
    event(1, 'assistant_text', '我先搜索'), event(2, 'tool', '', 'web_search'),
    event(3, 'assistant_text', '接下来读原文'), event(4, 'tool', '', 'web_read'),
  ] } };
  const expanded = new Set(['saved']);
  const restored = renderRow('assistant', true, '最终答案', [], props, expanded);
  assert.match(restored, /我先搜索.*已搜索.*接下来读原文.*已读取网页.*最终答案/);
  const neighbour = renderRow('assistant', true, '另一条答案', [], { ...props, publicID: 'other' }, expanded);
  assert.match(neighbour, /处理过程.*另一条答案/);
  assert.doesNotMatch(neighbour, /我先搜索|已读取网页/);
});
