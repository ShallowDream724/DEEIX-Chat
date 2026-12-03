import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

let fixture;
const mocks = {
  react: {
    useState: (initial) => fixture.state(initial),
    useEffect: (effect, deps) => fixture.effect(effect, deps),
    useLayoutEffect: (effect, deps) => fixture.effect(effect, deps),
    useEffectEvent: (callback) => fixture.event(callback),
  },
  'react-native': {
    AccessibilityInfo: {
      isReduceMotionEnabled: async () => false,
      addEventListener(_event, listener) {
        const listeners = fixture.reduceMotionListeners;
        listeners.add(listener);
        return { remove: () => listeners.delete(listener) };
      },
    },
  },
};

globalThis.__deeixVoicePreviewMocks = mocks;
const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('./use-voice-preview.ts', import.meta.url))],
  format: 'esm', platform: 'node', bundle: true, write: false,
  plugins: [{
    name: 'voice-preview-mocks',
    setup(builder) {
      builder.onResolve({ filter: /^(react|react-native)$/ }, ({ path }) => ({ path, namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({
        contents: Object.keys(mocks[path]).map((name) =>
          `export const ${name} = globalThis.__deeixVoicePreviewMocks[${JSON.stringify(path)}].${name};`).join('\n'),
      }));
    },
  }],
});
const { useVoicePreview } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);
delete globalThis.__deeixVoicePreviewMocks;

async function mount(t) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const hooks = [];
  const reduceMotionListeners = new Set();
  let props = { segmentKey: 1, active: true, snapshot: '' };
  let index, dirty, effects;

  fixture = {
    reduceMotionListeners,
    state(initial) {
      const hook = hooks[index++] ??= { value: initial };
      return [hook.value, (value) => {
        if (Object.is(value, hook.value)) return;
        hook.value = value;
        dirty = true;
      }];
    },
    effect(run, deps) {
      const hook = hooks[index++] ??= {};
      if (hook.deps && deps.every((dep, i) => Object.is(dep, hook.deps[i]))) return;
      effects.push(() => {
        hook.cleanup?.();
        hook.cleanup = run();
        hook.deps = deps;
      });
    },
    event(callback) {
      const hook = hooks[index++] ??= {};
      hook.callback = callback;
      return (...args) => hook.callback(...args);
    },
  };

  function render(next) {
    props = { ...props, ...next };
    let text;
    do {
      index = 0;
      dirty = false;
      effects = [];
      text = useVoicePreview(props);
      effects.forEach((run) => run());
    } while (dirty);
    return text;
  }

  t.after(() => hooks.forEach((hook) => hook.cleanup?.()));
  render();
  await Promise.resolve();
  return {
    render,
    tick(milliseconds = 26) {
      t.mock.timers.tick(milliseconds);
      return render();
    },
    reduceMotion() {
      reduceMotionListeners.forEach((listener) => listener(true));
      return render();
    },
  };
}

test('shows the first snapshot immediately and reveals the latest burst in three frames', async (t) => {
  const preview = await mount(t);
  assert.equal(preview.render({ snapshot: '你好' }), '你好');
  assert.equal(preview.render({ snapshot: '你好开始发送语音' }), '你好');
  assert.equal(preview.tick(25), '你好');
  assert.equal(preview.tick(1), '你好开始');
  assert.equal(preview.render({ snapshot: '你好开始发送语音吧' }), '你好开始');
  assert.equal(preview.tick(), '你好开始发送语');
  assert.equal(preview.tick(), '你好开始发送语音吧');
});

test('corrects the visible prefix immediately and keeps emoji surrogate pairs together', async (t) => {
  const preview = await mount(t);
  assert.equal(preview.render({ snapshot: '好' }), '好');
  assert.equal(preview.render({ snapshot: '好🙂啊' }), '好');
  assert.equal(preview.tick(), '好🙂');
  assert.equal(preview.render({ snapshot: '对的呀' }), '对的呀');
  assert.equal(preview.render({ snapshot: '对' }), '对');
  assert.equal(preview.tick(), '对');
});

test('cancel, key changes, and immediate mode discard any pending display updates', async (t) => {
  const preview = await mount(t);
  assert.equal(preview.render({ snapshot: '第一段' }), '第一段');
  assert.equal(preview.render({ snapshot: '第一段准备取消' }), '第一段');
  assert.equal(preview.render({ active: false }), '');
  assert.equal(preview.tick(), '');
  assert.equal(preview.render({ active: true, segmentKey: 2, snapshot: '新的一段' }), '新的一段');
  assert.equal(preview.render({ snapshot: '新的一段马上定稿' }), '新的一段');
  assert.equal(preview.render({ immediate: true, snapshot: '新的一段已经定稿' }), '新的一段已经定稿');
  assert.equal(preview.tick(), '新的一段已经定稿');
  assert.equal(preview.render({ immediate: false, snapshot: '新的一段已经定稿了' }), '新的一段已经定稿');
  assert.equal(preview.render({ segmentKey: 3, snapshot: '下一段' }), '下一段');
  assert.equal(preview.tick(), '下一段');
});

test('an accessibility change immediately flushes the display and skips later frames', async (t) => {
  const preview = await mount(t);
  assert.equal(preview.render({ snapshot: '现在' }), '现在');
  assert.equal(preview.render({ snapshot: '现在打开减少动态效果' }), '现在');
  assert.equal(preview.reduceMotion(), '现在打开减少动态效果');
  assert.equal(preview.render({ snapshot: '显示完整文字' }), '显示完整文字');
  assert.equal(preview.tick(), '显示完整文字');
});
