const bridgeReceiver = "__deeixWorkspaceReceive";
const maxMessageLength = 200_000;

type BridgeEnvelope = { channel: string; page: string; id?: number };
type BridgeMessage =
  | { type: "visit"; href: string }
  | { type: "theme"; theme?: string; preset?: string }
  | { type: "session"; id: number }
  | { type: "sign-out" }
  | { type: "authorize"; id: number; url: string }
  | { type: "download-start"; id: number; name: string; mimeType: string; size: number }
  | { type: "download-chunk"; id: number; offset: number; data: string }
  | { type: "download-end" | "download-failed"; id: number };

export function readWorkspaceMessage(raw: string, channel: string): (BridgeEnvelope & BridgeMessage) | null {
  if (raw.length > maxMessageLength) return null;
  try {
    const value = JSON.parse(raw);
    if (value?.channel !== channel || typeof value.page !== "string" || !/^[\da-f]{32}$/.test(value.page)) return null;
    if (value.type === "visit" && typeof value.href === "string" && value.href.length <= 8_192) return value;
    if (value.type === "theme") {
      const valid = (entry: unknown) => entry === undefined || typeof entry === "string" && entry.length <= 100;
      return valid(value.theme) && valid(value.preset) ? value : null;
    }
    if (value.type === "sign-out") return value;
    if (!Number.isSafeInteger(value.id) || value.id <= 0) return null;
    switch (value.type) {
      case "session":
      case "download-end":
      case "download-failed":
        return value;
      case "authorize":
        return typeof value.url === "string" && value.url.length <= 8_192 ? value : null;
      case "download-start":
        return typeof value.name === "string" && value.name.length <= 512 &&
          typeof value.mimeType === "string" && value.mimeType.length <= 128 &&
          Number.isSafeInteger(value.size) && value.size >= 0 ? value : null;
      case "download-chunk":
        return Number.isSafeInteger(value.offset) && value.offset >= 0 &&
          typeof value.data === "string" && value.data.length <= 180_000 ? value : null;
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export function workspaceReply(
  origin: string,
  channel: string,
  page: string,
  id: number,
  result: object,
): string {
  const args = JSON.stringify({ channel, page, id, result });
  return `if (window.top === window && location.origin === ${JSON.stringify(origin)}) {
    window[${JSON.stringify(bridgeReceiver)}]?.(${args});
  } true;`;
}

export function workspaceScript(origin: string, channel: string, sessionID = channel): string {
  return `(${String.raw`function (origin, channel, receiver, storageID) {
    if (window.top !== window || location.origin !== origin || window[receiver]) return;

    const page = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, "0")
    ).join("");
    const pending = new Map();
    const fetchFromSite = window.fetch.bind(window);
    // Current Web builds use port 8080 for the loopback development split.
    // The embedded app has already selected a server which serves both Web
    // and API at one origin, including instances on a custom loopback port.
    const loopbackFallback = /^(?:localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && location.port !== "8080"
      ? "http://" + location.hostname + ":8080"
      : "";
    const loginRetryParameter = "_deeix_mobile_login";
    let nextID = 0;
    let requestedSession = false;
    let reportingTimer;
    let lastTheme;

    function send(message) {
      const bridge = window.ReactNativeWebView;
      if (!bridge || typeof bridge.postMessage !== "function") return false;
      bridge.postMessage(JSON.stringify({ ...message, channel, page }));
      return true;
    }

    function requestNative(message) {
      return new Promise((resolve, reject) => {
        const id = ++nextID;
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error("Workspace request timed out"));
        }, 30_000);
        pending.set(id, (result) => {
          clearTimeout(timeout);
          resolve(result);
        });
        if (!send({ ...message, id })) {
          clearTimeout(timeout);
          pending.delete(id);
          reject(new Error("Workspace bridge is unavailable"));
        }
      });
    }

    Object.defineProperty(window, receiver, {
      value(message) {
        if (message.channel !== channel || message.page !== page) return;
        const resolve = pending.get(message.id);
        if (!resolve) return;
        pending.delete(message.id);
        resolve(message.result);
      },
    });

    // Chromium's app-wide WebView profile shares localStorage and
    // BroadcastChannel by origin. Keep Web preferences and draft data in
    // the native session's scope and remove earlier account data on reuse.
    const storageRoot = "deeix-mobile-workspace:";
    const storagePrefix = storageRoot + encodeURIComponent(storageID) + ":";
    try {
      const storage = window.localStorage;
      const storedKeys = () => Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(Boolean);
      const sessionKeys = () => storedKeys().filter((key) => key.startsWith(storagePrefix));
      for (const key of storedKeys()) {
        if (key.startsWith(storageRoot) && !key.startsWith(storagePrefix)) storage.removeItem(key);
      }
      Object.defineProperty(window, "localStorage", { value: {
        get length() { return sessionKeys().length; },
        key(index) { return sessionKeys()[index]?.slice(storagePrefix.length) ?? null; },
        getItem(key) { return storage.getItem(storagePrefix + key); },
        setItem(key, value) {
          storage.setItem(storagePrefix + key, value);
          if (key === "theme" || key === "theme-preset") queueMicrotask(reportTheme);
        },
        removeItem(key) { storage.removeItem(storagePrefix + key); },
        clear() { for (const key of sessionKeys()) storage.removeItem(key); },
      } });
    } catch {}
    const SiteChannel = window.BroadcastChannel;
    if (typeof SiteChannel === "function") {
      window.BroadcastChannel = class extends SiteChannel {
        constructor(name) { super(storagePrefix + name); }
      };
    }

    function reportTheme() {
      try {
        const theme = localStorage.getItem("theme") || undefined;
        const preset = localStorage.getItem("theme-preset") || undefined;
        if (!theme && !preset) return;
        const current = JSON.stringify([theme, preset]);
        if (lastTheme !== current && send({ type: "theme", theme, preset })) lastTheme = current;
      } catch {}
    }

    function watchTheme() {
      const root = document.documentElement;
      if (!root) return;
      new MutationObserver(reportTheme).observe(root, {
        attributes: true, attributeFilter: ["class", "data-theme", "style"],
      });
      reportTheme();
    }
    // The deployed Web bundle obtains an in-memory session by POSTing this
    // endpoint. Use the usual JSON envelope so its existing auth state machine
    // can consume short-lived credentials and handle 401s as it normally does.
    window.fetch = function (input, init) {
      const href = input instanceof Request ? input.url : input;
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      const url = new URL(href, location.href);
      const usesLoopbackFallback = url.origin !== origin && url.origin === loopbackFallback;
      if ((!usesLoopbackFallback && url.origin !== origin) || !url.pathname.startsWith("/api/v1/")) {
        return fetchFromSite(input, init);
      }
      const siteInit = { ...init, credentials: "omit", redirect: "error", cache: "no-store" };
      if (method === "POST" && url.pathname === "/api/v1/auth/refresh") {
        reportLocation();
        requestedSession = true;
        return requestNative({ type: "session" }).then(({ status, data }) => new Response(JSON.stringify(
          status === 200 ? { data, errorMsg: "" } : {
            errorCode: status === 401 ? "auth.unauthorized" : "auth.unavailable",
            errorMsg: status === 401 ? "errors.auth.unauthorized" : "errors.network.unavailable",
          },
        ), { status, headers: { "content-type": "application/json" } }));
      }
      // This only retargets the known loopback development URL, and always
      // sends to the exact origin selected and verified by the native app.
      const target = usesLoopbackFallback ? origin + url.pathname + url.search : null;
      async function fetchPinned() {
        if (!target || !(input instanceof Request)) return fetchFromSite(target || input, siteInit);
        // A Request's JS body is a stream, even for a string or FormData.
        // Reusing the stream directly would require HTTP/2 on Chromium.
        const body = init?.body ?? (input.body ? await input.blob() : undefined);
        return fetchFromSite(target, {
          method: input.method,
          headers: input.headers,
          signal: input.signal,
          keepalive: input.keepalive,
          body,
          ...siteInit,
        });
      }
      if (method === "POST" && /^\/api\/v1\/me\/identities\/providers\/[^/]+\/authorize$/.test(url.pathname)) {
        return fetchPinned().then(async (response) => {
          if (response.ok) {
            try {
              const { data } = await response.clone().json();
              if (typeof data?.authorizationURL === "string") {
                await requestNative({ type: "authorize", url: data.authorizationURL });
              }
            } catch {}
          }
          return response;
        });
      }
      return fetchPinned();
    };

    function reportLocation() {
      send({ type: "visit", href: location.href });
      reportTheme();
    }

    function recoverLoginBootstrap() {
      // Older Android WebViews may run the initial guard before the fallback
      // injection. Its redirect preserves the intended page as login's next
      // value. Changing that value reruns the existing Next login effect once
      // the bridge is installed, so no keychain token or cookie is needed.
      if (requestedSession || location.pathname.replace(/\/$/, "") !== "/login") return;
      const login = new URL(location.href);
      const nextPath = login.searchParams.get("next");
      if (!nextPath || !nextPath.startsWith("/") || nextPath.startsWith("//")) return;
      const next = new URL(nextPath, origin);
      if (next.origin !== origin || next.pathname.replace(/\/$/, "") === "/login") return;
      const attempt = Number(next.searchParams.get(loginRetryParameter) || 0);
      if (attempt >= 6) return;
      next.searchParams.set(loginRetryParameter, String(attempt + 1));
      login.searchParams.set("next", next.pathname + next.search + next.hash);
      history.replaceState(null, "", login.href);
    }

    function reportNavigation() {
      reportLocation();
      clearTimeout(reportingTimer);
      if (location.pathname.replace(/\/$/, "") === "/login") {
        reportingTimer = setTimeout(recoverLoginBootstrap, 250);
        return;
      }
      const current = new URL(location.href);
      if (current.searchParams.has(loginRetryParameter)) {
        current.searchParams.delete(loginRetryParameter);
        history.replaceState(null, "", current.href);
      }
    }

    for (const method of ["pushState", "replaceState"]) {
      const perform = history[method].bind(history);
      history[method] = (...args) => {
        const result = perform(...args);
        reportNavigation();
        return result;
      };
    }
    addEventListener("popstate", reportNavigation);
    addEventListener("pageshow", reportNavigation);
    addEventListener("deeix-chat:session-cleared", () => {
      try { localStorage.clear(); } catch {}
      send({ type: "sign-out" });
    });
    reportNavigation();
    if (document.documentElement) watchTheme();
    else document.addEventListener("DOMContentLoaded", watchTheme, { once: true });

    let downloading = false;
    async function transferFile(href, name) {
      if (downloading) return;
      downloading = true;
      try {
        // Start reading blob URLs in the click handler. Web download helpers
        // normally revoke their object URL as soon as the handler returns.
        const response = await fetchFromSite(href, { redirect: "error" });
        if (!response.ok) throw new Error("Download failed");
        const file = await response.blob();
        const start = await requestNative({ type: "download-start", name: name.slice(0, 512), mimeType: file.type, size: file.size });
        if (!start.ok) return;
        const chunkSize = 128 * 1024;
        for (let offset = 0; offset < file.size; offset += chunkSize) {
          const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer());
          let binary = "";
          for (let i = 0; i < bytes.length; i += 16384) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
          }
          const result = await requestNative({ type: "download-chunk", offset, data: btoa(binary) });
          if (!result.ok) return;
        }
        await requestNative({ type: "download-end" });
      } catch {
        void requestNative({ type: "download-failed" }).catch(() => undefined);
      } finally {
        downloading = false;
      }
    }

    document.addEventListener("click", (event) => {
      const link = event.target instanceof Element ? event.target.closest("a[download]") : null;
      if (!link?.href || event.defaultPrevented) return;
      const url = new URL(link.href, location.href);
      if (url.protocol !== "blob:" && url.protocol !== "data:" && url.origin !== origin) return;
      event.preventDefault();
      void transferFile(link.href, link.download || url.pathname.split("/").pop() || "download");
    }, true);

    const open = window.open.bind(window);
    window.open = function (href, target, features) {
      if (typeof href === "string" && href.startsWith("blob:")) {
        void transferFile(href, "preview");
        return null;
      }
      return open(href, target, features);
    };
  }`})(${JSON.stringify(origin)}, ${JSON.stringify(channel)}, ${JSON.stringify(bridgeReceiver)}, ${JSON.stringify(sessionID)}); true;`;
}
