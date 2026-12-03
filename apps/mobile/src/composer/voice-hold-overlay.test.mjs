import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const element = (type, props) => ({ type, props });
const mocks = {
  react: {
    useEffect: (effect) => effect(),
    useRef: (current) => ({ current }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  },
  'react/jsx-runtime': { jsx: element, jsxs: element },
  'react-native': {
    Text: 'Text',
    View: 'View',
    StyleSheet: { create: (styles) => styles },
    Animated: { View: 'Animated.View', Value: class {} },
    AccessibilityInfo: { isReduceMotionEnabled: async () => true, addEventListener: () => ({ remove() {} }) },
    Easing: {},
  },
  'react-native-svg': { default: 'Svg', Defs: 'Defs', LinearGradient: 'LinearGradient', RadialGradient: 'RadialGradient', Rect: 'Rect', Stop: 'Stop' },
  'lucide-react-native': { X: 'X', Pencil: 'Pencil' },
};

globalThis.__deeixVoiceHoldMocks = mocks;
const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('./voice-hold-overlay.tsx', import.meta.url))],
  format: 'esm', platform: 'node', jsx: 'automatic', bundle: true, write: false,
  plugins: [{
    name: 'mock-voice-hold-ui',
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: 'voice-hold-mock' } : undefined);
      builder.onLoad({ filter: /.*/, namespace: 'voice-hold-mock' }, ({ path }) => ({
        contents: Object.keys(mocks[path]).map((name) => {
          const value = `globalThis.__deeixVoiceHoldMocks[${JSON.stringify(path)}].${name}`;
          return name === 'default' ? `export default ${value};` : `export const ${name} = ${value};`;
        }).join('\n'),
      }));
    },
  }],
});
const { VoiceSurface, VoiceHoldOverlay } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);
delete globalThis.__deeixVoiceHoldMocks;

function surface(t, overrides = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const events = [];
  let timestamp = 1000;
  const { props } = VoiceSurface({
    label: '发消息或按住说话', color: '#fff', held: false, handlesTouch: true, accessible: true, disabled: false,
    onTap: () => events.push('tap'),
    onStart: () => { events.push('start'); return true; },
    onActionChange: (action) => events.push(`move:${action}`),
    onEnd: (action) => events.push(`release:${action}`),
    ...overrides,
  });
  const contact = (x = 0, y = 0, touchCount = 1, identifier = 'primary', eventTime = timestamp) => ({
    nativeEvent: { pageX: 140 + x, pageY: 620 + y, identifier, timestamp: eventTime, touches: Array.from({ length: touchCount }) },
  });
  return {
    events, props,
    down: () => props.onResponderGrant(contact()),
    wait: () => { timestamp += 250; t.mock.timers.tick(250); },
    move: (x, y) => props.onResponderMove(contact(x, y)),
    up: (x, y, dispatchDelay = 0) => props.onResponderRelease(contact(x, y, 0, 'primary', timestamp - dispatchDelay)),
    secondFinger: () => props.onResponderStart(contact(20, 0, 2, 'secondary')),
    interrupt: () => props.onResponderTerminate(),
  };
}

test('a short tap still focuses input, and dragging before the hold begins does neither', (t) => {
  const { events, down, wait, move, up } = surface(t);
  down();
  up(4, 2);
  wait();
  down();
  move(18, 0);
  wait();
  up(0, 0);
  down();
  up(30, 0);
  assert.deepEqual(events, ['tap']);
});

test('a short tap dispatched after the hold timer still cancels and focuses input', (t) => {
  const { events, down, wait, up } = surface(t);
  down();
  wait();
  up(3, 3, 80);
  assert.deepEqual(events, ['start', 'release:cancel', 'tap']);
});

test('holding sends from the center, cancels on the left, and edits on an upper-right swipe', (t) => {
  const { events, down, wait, move, up } = surface(t);
  down();
  wait();
  up(0, 0);
  down();
  wait();
  move(-60, 0);
  up(-62, 0);
  down();
  wait();
  move(63, -57);
  up(60, -60);
  assert.deepEqual(events, ['start', 'release:send', 'start', 'move:cancel', 'release:cancel', 'start', 'move:edit', 'release:edit']);
});

test('moving to the center reselects send, and release resolves the final position even without a move event', (t) => {
  const { events, down, wait, move, up } = surface(t);
  down();
  wait();
  move(-60, -50);
  move(60, 0);
  move(8, 4);
  up(6, 2);
  down();
  wait();
  up(55, 0);
  down();
  wait();
  up(10, -60);
  assert.deepEqual(events, ['start', 'move:cancel', 'move:edit', 'move:send', 'release:send', 'start', 'release:edit', 'start', 'release:cancel']);
});

test('extra contacts and interruptions cancel an active hold once and suppress a pending tap', (t) => {
  const { events, down, wait, up, move, interrupt, secondFinger } = surface(t);
  down();
  secondFinger();
  wait();
  up(0, 0);
  down();
  wait();
  move(60, 0);
  secondFinger();
  up(0, 0);
  down();
  wait();
  interrupt();
  up(0, 0);
  assert.deepEqual(events, ['start', 'move:edit', 'release:cancel', 'start', 'release:cancel']);
});

test('the held surface exposes send, cancel and edit to accessibility services', (t) => {
  const { events, props } = surface(t, { held: true });
  for (const { name } of props.accessibilityActions) props.onAccessibilityAction({ nativeEvent: { actionName: name } });
  assert.deepEqual(events, ['release:send', 'release:cancel', 'release:edit']);
});

function visibleText(node) {
  if (Array.isArray(node)) return node.flatMap(visibleText);
  if (typeof node === 'string') return [node];
  return visibleText(node?.props?.children ?? []);
}

test('the directional cues and live transcript coexist, and the transcript persists during processing', () => {
  const props = {
    action: 'edit', tint: '#00776a', label: '松手编辑', palette: { dark: false, ink: '#000', quiet: '#444', surface: '#fff', background: '#eee' },
    live: true, hasLevel: false, transcript: '当前正在转写的内容',
  };
  assert.deepEqual(visibleText(VoiceHoldOverlay({ ...props, holding: true })), [props.transcript, '左滑取消', '右滑编辑', '松手编辑']);
  assert.deepEqual(visibleText(VoiceHoldOverlay({ ...props, holding: false })), [props.transcript]);
});
