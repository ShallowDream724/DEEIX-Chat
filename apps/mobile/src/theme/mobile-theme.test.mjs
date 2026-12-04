import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

const nativeModules = {
  "expo-secure-store": `
    export const getItemAsync = (key) => globalThis.themeNative.read(key);
    export const setItemAsync = (key, value) => globalThis.themeNative.write(key, value);
  `,
  "react-native": "export const useColorScheme = () => globalThis.themeNative.scheme;",
};
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL("./mobile-theme.tsx", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "cjs", jsx: "automatic",
  external: ["react", "react/jsx-runtime"],
  plugins: [{
    name: "mock-native-theme-services",
    setup(builder) {
      builder.onResolve({ filter: /^(expo-secure-store|react-native)$/ }, ({ path }) => ({ path, namespace: "native" }));
      builder.onLoad({ filter: /.*/, namespace: "native" }, ({ path }) => ({ contents: nativeModules[path] }));
    },
  }],
});
const module = { exports: {} };
new Function("require", "module", outputFiles[0].text)(createRequire(import.meta.url), module);
const { MobileThemeProvider, useMobileTheme } = module.exports;

function mountTheme(t, read = async () => null) {
  const document = Object.assign(new EventTarget(), { nodeType: 9, documentElement: {}, activeElement: null });
  const container = Object.assign(new EventTarget(), { nodeType: 1, tagName: "DIV", ownerDocument: document });
  globalThis.window = { document, HTMLIFrameElement: class {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const writes = [];
  globalThis.themeNative = { read, write: async (_, value) => { writes.push(JSON.parse(value)); }, scheme: "light" };
  const root = createRoot(container);
  let theme;
  function Probe() {
    theme = useMobileTheme();
    return null;
  }
  t.after(async () => {
    await act(() => root.unmount());
    delete globalThis.themeNative;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
    delete globalThis.window;
  });
  return {
    get theme() { return theme; },
    writes,
    render: (preset) => act(() => root.render(createElement(MobileThemeProvider, {
      session: { origin: "https://fixture.invalid", user: { publicID: "account", appearancePreferences: JSON.stringify({ preset }) } },
    }, createElement(Probe)))),
  };
}

test("an account preset refresh during local restoration keeps the mode just selected on this device", async (t) => {
  const stored = Promise.withResolvers();
  const view = mountTheme(t, () => stored.promise);
  await view.render("default");
  await act(() => view.theme.updatePreferences({ mode: "dark" }));
  await view.render("azure");
  assert.deepEqual(view.theme.preferences, { mode: "dark", preset: "azure" });
  await act(() => stored.resolve(JSON.stringify({ mode: "light", preset: "default" })));
  assert.deepEqual(view.theme.preferences, { mode: "dark", preset: "azure" });
  assert.equal(view.theme.dark, true);
  assert.deepEqual(view.writes.at(-1), { mode: "dark", preset: "azure" });
});

test("the app previews the preset immediately and commits it only if the account save succeeds", async (t) => {
  const view = mountTheme(t);
  await view.render("default");
  const delayed = Promise.withResolvers();
  let result;
  await act(() => { result = view.theme.savePreset("lagoon", () => delayed.promise); });
  assert.equal(view.theme.presetSaving, true);
  assert.equal(view.theme.preferences.preset, "lagoon");
  assert.equal(view.theme.colors.background, "#f8fcfb");
  assert.deepEqual(view.writes, []);
  await act(async () => { delayed.resolve(); await result; });
  assert.equal(view.theme.preferences.preset, "lagoon");
  assert.equal(view.theme.presetSaving, false);
  assert.deepEqual(view.writes.at(-1), { mode: "system", preset: "lagoon" });

  const failed = Promise.withResolvers();
  await act(() => { result = view.theme.savePreset("graphite", () => failed.promise); });
  assert.equal(view.theme.preferences.preset, "graphite");
  await act(async () => {
    failed.reject(new Error("network unavailable"));
    await assert.rejects(result, /network unavailable/);
  });
  assert.equal(view.theme.preferences.preset, "lagoon");
  assert.equal(view.theme.presetSaving, false);
  assert.equal(view.writes.length, 1);
});
