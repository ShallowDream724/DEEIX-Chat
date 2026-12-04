import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { makeDocument } from '../test/host-document.mjs';

const hostProps = new WeakMap();
const hosts = new Map();
const host = (name) => {
  if (!hosts.has(name)) hosts.set(name, function Host({ children, ...props }) {
    return createElement(name, { ref: (node) => node && hostProps.set(node, props) }, children);
  });
  return hosts.get(name);
};
// Records what the thumb is told to do: jump with setValue or glide with timing.
class MockValue {
  constructor(value) { Object.assign(this, { value, log: [] }); }
  setValue(value) { this.value = value; this.log.push(['set', value]); }
  interpolate() { return {}; }
  stopAnimation(callback) { callback?.(this.value); }
}
const svg = Object.fromEntries('Circle Defs G Line LinearGradient RadialGradient Rect Stop'.split(' ').map((name) => [name, host(`svg-${name}`)]));
const mocks = {
  react: React,
  'react/jsx-runtime': jsxRuntime,
  'lucide-react-native': { Brain: host('brain') },
  'react-native-svg': { default: host('svg-root'), ...svg },
  'react-native': {
    View: host('view'), Text: host('text'), Pressable: host('pressable'),
    StyleSheet: { create: (styles) => styles, hairlineWidth: 1, absoluteFill: {} },
    AccessibilityInfo: { addEventListener: () => ({ remove() {} }), isReduceMotionEnabled: () => Promise.resolve(false) },
    Easing: { out: (curve) => curve, cubic: (x) => x, linear: (x) => x },
    Animated: {
      Value: MockValue, View: host('animated-view'), add: () => ({}), loop: () => ({ start() {} }),
      timing: (value, { toValue }) => ({ start() { value.value = toValue; value.log.push(['glide', toValue]); } }),
    },
  },
};

globalThis.__deeixEffortSliderMocks = mocks;
const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('./effort-slider.tsx', import.meta.url))],
  platform: 'node', format: 'esm', bundle: true, jsx: 'automatic', write: false,
  plugins: [{ name: 'effort-slider-host', setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: 'mock' } : undefined);
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => {
      const binding = `globalThis.__deeixEffortSliderMocks[${JSON.stringify(path)}]`;
      return { contents: Object.keys(mocks[path]).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name))
        .map((name) => name === 'default' ? `export default ${binding}.default;` : `export const ${name} = ${binding}.${name};`).join('\n') };
    });
  } }],
});
const { EffortSlider, withDetents } = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);
delete globalThis.__deeixEffortSliderMocks;

function* walk(node) {
  yield node;
  for (const child of node.childNodes) yield* walk(child);
}
const props = (document, test) => [...walk(document.body)].map((node) => hostProps.get(node)).filter((value) => value && test(value));

const levels = ['minimal', 'low', 'medium', 'high', 'xhigh'];
const control = { id: 'reasoning_effort', kind: 'reasoning', type: 'select', options: levels.map((value) => ({ value, label: value })) };
const palette = { dark: false, quiet: '#777', ink: '#111', chip: '#eee', line: '#ddd', muted: '#999', edge: '#ccc' };
// 226 wide leaves 200 of travel for the 26 thumb, so the five stops sit 50 apart.
const inset = 13;

async function mount(t, value) {
  const document = makeDocument();
  globalThis.window = document.defaultView;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.body);
  t.after(async () => { await act(async () => root.unmount()); delete globalThis.window; delete globalThis.IS_REACT_ACT_ENVIRONMENT; });
  const changes = [];
  const render = (current) => act(async () => root.render(createElement(EffortSlider, {
    control, value: current, color: palette, onChange: (next) => changes.push(next),
  })));
  await render(value);
  const [area] = props(document, (p) => p.accessibilityRole === 'adjustable');
  await act(async () => area.onLayout({ nativeEvent: { layout: { width: 226 } } }));
  const [surface] = props(document, (p) => p.onResponderGrant);
  const position = props(document, (p) => p.style?.[1]?.transform?.[0]?.translateX instanceof MockValue)[0].style[1].transform[0].translateX;
  position.log.length = 0;
  const touch = (x) => ({ nativeEvent: { identifier: 1, locationX: x + inset, pageX: x, changedTouches: [{ identifier: 1, pageX: x }] } });
  return {
    position, changes,
    label: () => [...walk(document.body)].find((node) => hostProps.get(node)?.style?.[1]?.fontWeight === '600')?.textContent,
    grant: (x) => act(async () => surface.onResponderGrant(touch(x))),
    move: (x) => act(async () => surface.onResponderMove(touch(x))),
    release: (x) => act(async () => surface.onResponderRelease(touch(x))),
  };
}

test('a tap beside the thumb glides straight to the nearest stop', async (t) => {
  const slider = await mount(t, 'low');
  await slider.grant(140);
  assert.deepEqual(slider.position.log, [['glide', 150]], 'the thumb never lands on the raw touch point');
  assert.equal(slider.label(), '高');
  await slider.release(140);
  assert.deepEqual(slider.position.log, [['glide', 150], ['glide', 150]]);
  assert.deepEqual(slider.changes, ['high']);
});

test('a drag follows the finger from the thumb and settles on the nearest stop', async (t) => {
  const slider = await mount(t, 'low');
  await slider.grant(52);
  await slider.move(56);
  assert.deepEqual(slider.position.log, [], 'a few pixels of jitter is still a tap');
  await slider.move(82);
  const [[kind, offset]] = slider.position.log;
  assert.equal(kind, 'set');
  assert.equal(offset, withDetents(80, 50));
  assert.equal(slider.label(), '中');
  await slider.release(82);
  assert.deepEqual(slider.position.log.at(-1), ['glide', 100]);
  assert.deepEqual(slider.changes, ['medium']);
});

test('stops resist the drag without a jump or a reversal anywhere on the rail', () => {
  let previous = -Infinity;
  for (let offset = 0; offset <= 200; offset += 0.5) {
    const shown = withDetents(offset, 50);
    assert.ok(shown >= previous, `the thumb moves backwards at ${offset}`);
    assert.ok(shown - previous < 1.5 || previous === -Infinity, `the thumb jumps at ${offset}`);
    previous = shown;
  }
  for (const stop of [0, 50, 100, 150, 200]) assert.equal(withDetents(stop, 50), stop);
  assert.ok(Math.abs(withDetents(53, 50) - 50) < 3 * 0.6, 'the thumb moves slower than the finger next to a stop');
});
