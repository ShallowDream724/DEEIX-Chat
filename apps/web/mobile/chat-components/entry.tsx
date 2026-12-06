import { NextIntlClientProvider } from "next-intl";
import * as React from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import "katex/dist/katex.min.css";
import { markdown as enMarkdown } from "@/i18n/messages/en-US/chat.json";
import { actions as enActions } from "@/i18n/messages/en-US/common.json";
import { markdown as zhMarkdown } from "@/i18n/messages/zh-CN/chat.json";
import { actions as zhActions } from "@/i18n/messages/zh-CN/common.json";
import { EmbeddedThemeProvider, normalizeThemePreset } from "@/shared/components/theme-provider";
import { UIBlockRegistryProvider } from "@/shared/components/markdown/ui-blocks/registry";
import { UIBlockActionsProvider, UIBlockOpenProvider } from "@/shared/components/markdown/ui-blocks/ui-block-actions";
import { UIBlockHost } from "@/shared/components/markdown/ui-blocks/ui-block-host";
import { ChartPresentationContext, type ChartPresentation } from "@/shared/components/markdown/ui-blocks/chart-presentation";
import { deepEquals, isUIBlockState, UIBlockStateProvider, type UIBlockState, type UIBlockStateBinding } from "@/shared/components/markdown/ui-blocks/ui-block-state";
import { UIWidgetHost } from "@/shared/components/markdown/ui-blocks/widget-host";
import type { ComponentUpdate } from "../../../mobile/src/chat/components/component-protocol";
import { bindChannel, emit, ImageSources, pendingImageSources } from "./platform";

const sidePanelMessages = {
  "en-US": { common: { actions: enActions }, chat: { markdown: enMarkdown } },
  "zh-CN": { common: { actions: zhActions }, chat: { markdown: zhMarkdown } },
};
const fullscreenMessages = {
  "en-US": { common: { actions: enActions }, chat: { markdown: { ...enMarkdown, uiBlock: { ...enMarkdown.uiBlock, openInPanel: "View full screen" } } } },
  "zh-CN": { common: { actions: zhActions }, chat: { markdown: { ...zhMarkdown, uiBlock: { ...zhMarkdown.uiBlock, openInPanel: "全屏查看" } } } },
};

const states = new Map<string, UIBlockState>();
const listeners = new Map<string, Set<() => void>>();
const binding: UIBlockStateBinding = {
  read: (id) => states.get(id),
  write(id, state, title) {
    if (state) states.set(id, state);
    else states.delete(id);
    emit({ type: "state", blockID: id, state: state ?? null, title });
  },
  subscribe(id, listener) {
    const group = listeners.get(id) ?? new Set<() => void>();
    listeners.set(id, group);
    group.add(listener);
    return () => {
      group.delete(listener);
      if (!group.size) listeners.delete(id);
    };
  },
};

function restore(snapshot: ComponentUpdate["state"]) {
  const source = snapshot ?? {};
  for (const id of new Set([...states.keys(), ...Object.keys(source)])) {
    const stored = Object.hasOwn(source, id) ? source[id] : undefined;
    const value = isUIBlockState(stored) ? stored : undefined;
    if (deepEquals(value, states.get(id))) continue;
    if (value) states.set(id, value);
    else states.delete(id);
    for (const listener of listeners.get(id) ?? []) listener();
  }
}

function componentRoot() {
  const element = document.getElementById("component-root");
  if (!element) throw new Error("Component document is missing its root");
  return element;
}
const rootElement = componentRoot();
const root = createRoot(rootElement, {
  onUncaughtError(error) {
    emit({ type: "error", message: error instanceof Error ? error.message : String(error) });
  },
});
let lastHeight = 0;
let lastResize = 0;
function measure() {
  const height = Math.ceil(rootElement.getBoundingClientRect().height);
  if (height > 0 && height !== lastHeight) {
    lastHeight = height;
    lastResize = performance.now();
    emit({ type: "height", height });
  }
}
new ResizeObserver(measure).observe(rootElement);

const ask = (text: string) => emit({ type: "ask", text });
const prefill = (text: string) => emit({ type: "prefill", text });
const open = (blockID: string) => emit({ type: "expand", blockID });
const emptyImages = {};
let presentation: ChartPresentation = {};
function readPresentation(raw: ComponentUpdate["presentation"]): ChartPresentation {
  const entries: [string, string[]][] = [];
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (entries.length >= 64) break;
    if (key.length > 256 || !Array.isArray(value)) continue;
    const series = value.slice(0, 256).filter((item): item is string => typeof item === "string" && /^s\d{1,6}$/.test(item));
    if (series.length) entries.push([key, series]);
  }
  return Object.fromEntries(entries);
}
function writePresentation(chartID: string, hidden: string[]) {
  presentation = readPresentation({ ...presentation, [chartID]: hidden });
  if (latest) root.render(<ComponentView view={latest} />);
  emit({ type: "presentation", value: presentation });
}
const readyFrames = new WeakSet<Window>();
window.addEventListener("message", (event) => {
  if (event.data?.source !== "deeix-ui-block-frame" || event.data.type !== "ready") return;
  for (const frame of rootElement.querySelectorAll("iframe")) {
    if (frame.contentWindow && frame.contentWindow === event.source) readyFrames.add(frame.contentWindow);
  }
});

function ComponentView({ view }: { view: ComponentUpdate }) {
  const locale = view.locale?.toLowerCase().startsWith("en") ? "en-US" : "zh-CN";
  const messages = view.openTarget === "side-panel" ? sidePanelMessages : fullscreenMessages;
  const mode = view.dark ? "dark" : "light";
  const preset = normalizeThemePreset(view.preset);
  const actions = React.useMemo(() => ({
    ask: view.canAsk ? ask : undefined, prefill: view.canAsk ? prefill : undefined, busy: view.busy,
  }), [view.canAsk, view.busy]);
  React.useLayoutEffect(() => {
    // Recharts and the sandbox both measure after mounting; ResizeObserver
    // reports their later changes, including when a keyboard or tablet rotates.
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  }, [view]);
  React.useEffect(() => {
    if (!view.capture) return;
    // The capture WebView may sit outside the screen. Load lazy thumbnails
    // eagerly for the bitmap and wait for the real SVG/fonts/frame layout.
    const start = performance.now();
    const timer = window.setInterval(() => {
      const images = Array.from(rootElement.querySelectorAll("img"));
      for (const img of images) if (img.loading === "lazy") img.loading = "eager";
      const framesReady = Array.from(rootElement.querySelectorAll("iframe")).every((frame) => frame.contentWindow && readyFrames.has(frame.contentWindow));
      const stable = lastHeight > 0 && performance.now() - Math.max(lastResize, start) > 180;
      const settled = document.fonts.status === "loaded" && !pendingImageSources.size && images.every((img) => img.complete) && framesReady;
      if (!stable || (!settled && performance.now() - start < 5500)) return;
      clearInterval(timer);
      emit({ type: "captureReady" });
    }, 80);
    return () => clearInterval(timer);
  }, [view]);
  return (
    <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC">
      <EmbeddedThemeProvider mode={mode} preset={preset}>
        <ChartPresentationContext.Provider value={{ value: presentation, write: writePresentation }}>
        <ImageSources.Provider value={view.images ?? emptyImages}>
          <UIBlockRegistryProvider components={view.catalog ?? null}>
            <UIBlockStateProvider binding={binding}>
              <UIBlockActionsProvider actions={actions}>
                <UIBlockOpenProvider open={view.expanded === false ? open : null}>
                  {view.kind === "deeix-widget"
                    ? <UIWidgetHost raw={view.raw} complete={view.complete ?? !view.streaming} streaming={view.streaming} />
                    : <UIBlockHost raw={view.raw} streaming={view.streaming} />}
                </UIBlockOpenProvider>
              </UIBlockActionsProvider>
            </UIBlockStateProvider>
          </UIBlockRegistryProvider>
        </ImageSources.Provider>
        </ChartPresentationContext.Provider>
        <Toaster theme={mode} />
      </EmbeddedThemeProvider>
    </NextIntlClientProvider>
  );
}

// The native app is the sole writer. Opaque sandbox frames cannot read this
// closure or the channel, including on Android versions exposing a bridge to frames.
let latest: ComponentUpdate | undefined;
function update(patch: Partial<ComponentUpdate>, channel: string) {
  if (!channel || !bindChannel(channel)) return;
  if (latest) latest = { ...latest, ...patch };
  else {
    if (!patch.kind || typeof patch.raw !== "string") return;
    latest = { streaming: false, dark: false, fontScale: 1, ...patch, kind: patch.kind, raw: patch.raw };
  }
  if (Object.hasOwn(patch, "state")) restore(patch.state);
  if (Object.hasOwn(patch, "presentation")) presentation = readPresentation(patch.presentation);
  const html = document.documentElement;
  const mode = latest.dark ? "dark" : "light";
  html.className = mode;
  html.style.colorScheme = mode;
  html.lang = latest.locale ?? "zh-CN";
  html.dataset.theme = normalizeThemePreset(latest.preset);
  html.dataset.chatFont = latest.chatFont ?? "default";
  html.dataset.chatFontWeight = latest.chatFontWeight ?? "regular";
  html.dataset.expanded = String(Boolean(latest.expanded));
  html.dataset.screenshotCapturing = String(Boolean(latest.capture));
  const scale = Math.max(0.5, Math.min(3, latest.fontScale || 1));
  html.style.setProperty("--ui-font-scale", String(scale));
  html.style.setProperty("--chat-font-scale", String(scale));
  root.render(<ComponentView view={latest} />);
}

function image(src: string, dataURL: string, channel: string) {
  if (!channel || !bindChannel(channel)) return;
  pendingImageSources.delete(src);
  update({ images: { ...latest?.images, [src]: dataURL } }, channel);
}
Object.defineProperty(window, "deeixComponent", { value: Object.freeze({ update, image }) });
document.addEventListener("click", (event) => {
  const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!(anchor instanceof HTMLAnchorElement)) return;
  event.preventDefault();
  if (event.isTrusted && /^https?:$/i.test(anchor.protocol)) emit({ type: "link", url: anchor.href });
});
