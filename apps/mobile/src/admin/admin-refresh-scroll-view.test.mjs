import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { act, cloneElement, createElement, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { makeDocument } from '../test/host-document.mjs';

const hostProps = new WeakMap();
const host = (name) => function Host({ children, ...props }) {
  return createElement(name, { ref: (node) => node && hostProps.set(node, props) }, children);
};
const NativeScrollView = host('scroll-view');
// Like Android: a refresh control becomes the native parent of the scroll view.
function ScrollView({ refreshControl, children, ...props }) {
  const scroll = createElement(NativeScrollView, props, children);
  return refreshControl ? cloneElement(refreshControl, {}, scroll) : scroll;
}
const mocks = {
  react: React,
  'react/jsx-runtime': jsxRuntime,
  'react-native': { ScrollView, RefreshControl: host('refresh-control') },
  '../theme/mobile-theme': { useMobileTheme: () => ({ colors: { accent: '#c96', surface: '#fff' } }) },
};

globalThis.__deeixAdminRefreshMocks = mocks;
const { outputFiles: [bundle] } = await build({
  stdin: { contents: "export * from './AdminRefreshScrollView';", resolveDir: fileURLToPath(new URL('./', import.meta.url)), loader: 'ts' },
  platform: 'node', format: 'esm', bundle: true, jsx: 'automatic', write: false,
  plugins: [{ name: 'admin-refresh-host', setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: 'mock' } : undefined);
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => {
      const binding = `globalThis.__deeixAdminRefreshMocks[${JSON.stringify(path)}]`;
      return { contents: Object.keys(mocks[path]).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name))
        .map((name) => name === 'default' ? `export default ${binding}.default;` : `export const ${name} = ${binding}.${name};`).join('\n') };
    });
  } }],
});
const { AdminRefreshScrollView, useAdminRefresh } = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);
delete globalThis.__deeixAdminRefreshMocks;

function find(node, name) {
  if (node.nodeName === name.toUpperCase()) return node;
  for (const child of node.childNodes) {
    const match = find(child, name);
    if (match) return match;
  }
}

test('registering a table does not remount it through the refresh control', async (t) => {
  const document = makeDocument();
  globalThis.window = document.defaultView;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => { delete globalThis.window; delete globalThis.IS_REACT_ACT_ENVIRONMENT; });
  let mounts = 0;
  let refreshes = 0;
  const refresh = async () => { refreshes++; };
  function Table() {
    useAdminRefresh(refresh);
    useEffect(() => {
      // Each mount refetches the table, so a remount loop shows up as endless reloading.
      if (++mounts > 3) throw new Error('the table keeps remounting');
    }, []);
    return null;
  }
  const root = createRoot(document.body);
  await act(async () => root.render(createElement(AdminRefreshScrollView, null, createElement(Table))));
  assert.equal(mounts, 1);
  const control = hostProps.get(find(document.body, 'refresh-control'));
  assert.equal(control.enabled, true);
  await act(async () => control.onRefresh());
  assert.equal(refreshes, 1);
  assert.equal(mounts, 1);
  await act(async () => root.unmount());
});
