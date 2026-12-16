"use client";

import * as React from "react";
import { flushSync } from "react-dom";
import { useMessageScrollerNavigation } from "@/components/ui/message-scroller";
import { MAX_SCREENSHOT_MESSAGES } from "@/features/chat/model/conversation-screenshot";
import {
  CHAT_HISTORY_OVERSCAN_PX,
  estimateChatHistoryHeight,
  registerChatHistoryMaterializer,
} from "@/features/chat/model/chat-history-window";
import type { ChatAreaMessage } from "@/features/chat/types/messages";
import { createMarkdownViewStateStore, MarkdownViewStateProvider } from "@/shared/components/markdown/markdown-view-state";
import { createChatHistoryScrollAnchor } from "@/features/chat/model/chat-history-scroll-anchor";

type Entry = {
  node: HTMLDivElement;
  messageId: string;
  publicID: string;
  show: (visible: boolean) => boolean;
  visible: boolean;
  pins: number;
  resize: () => void;
};

type HistoryWindow = {
  register: (entry: Entry) => () => void;
  viewport: () => HTMLDivElement | null;
  capturing: () => boolean;
  isFollowingBottom: () => boolean;
  adjustScroll: (delta: number) => void;
};
const HistoryWindowContext = React.createContext<HistoryWindow | null>(null);

function hasInteraction(node: HTMLElement): boolean {
  if (node.contains(document.activeElement) || node.querySelector("textarea")) {
    return true;
  }
  // Menus and dialogs live in a portal, outside the owning message. Keep the
  // small mounted window while a portal is being operated so its owner survives.
  if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) {
    return true;
  }
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) {
    return false;
  }
  for (let index = 0; index < selection.rangeCount; index += 1) {
    if (selection.getRangeAt(index).intersectsNode(node)) {
      return true;
    }
  }
  return false;
}

function afterPaint(signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      cancelAnimationFrame(frame);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      });
    });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Keeps the scroller's registered shells and scroll algorithm intact. A shared
 * observer only chooses which shell contents exist; it never positions rows. */
export function ChatHistoryWindow({
  viewportRef,
  contentRef,
  liveUserScrollKey,
  children,
}: {
  viewportRef: React.RefObject<HTMLDivElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  liveUserScrollKey: string;
  children: React.ReactNode;
}) {
  const entriesRef = React.useRef(new Map<Element, Entry>());
  const entriesByIDRef = React.useRef(new Map<string, Entry>());
  const observerRef = React.useRef<IntersectionObserver | null>(null);
  const resizeObserverRef = React.useRef<ResizeObserver | null>(null);
  const captureCountRef = React.useRef(0);
  const scrollAnchorRef = React.useRef<ReturnType<typeof createChatHistoryScrollAnchor> | null>(null);
  const navigationControllerRef = React.useRef<AbortController | null>(null);
  const registerNavigation = useMessageScrollerNavigation();
  const window = React.useMemo<HistoryWindow>(() => ({
    register: (entry) => {
      entriesRef.current.set(entry.node, entry);
      entriesByIDRef.current.set(entry.messageId, entry);
      observerRef.current?.observe(entry.node);
      resizeObserverRef.current?.observe(entry.node);
      return () => {
        observerRef.current?.unobserve(entry.node);
        resizeObserverRef.current?.unobserve(entry.node);
        entriesRef.current.delete(entry.node);
        if (entriesByIDRef.current.get(entry.messageId) === entry) entriesByIDRef.current.delete(entry.messageId);
      };
    },
    viewport: () => viewportRef.current,
    capturing: () => captureCountRef.current > 0,
    isFollowingBottom: () => scrollAnchorRef.current?.isFollowingBottom() ?? true,
    adjustScroll: (delta) => scrollAnchorRef.current?.adjustBy(delta),
  }), [viewportRef]);

  React.useEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content) {
      return;
    }
    const entries = entriesRef.current;
    const scrollAnchor = createChatHistoryScrollAnchor(viewport, content);
    scrollAnchorRef.current = scrollAnchor;
    scrollAnchor.bottom();
    scrollAnchor.remember();
    const cancelNavigation = () => navigationControllerRef.current?.abort();
    const onScroll = () => {
      if (captureCountRef.current === 0 && scrollAnchor.onScroll()) cancelNavigation();
    };
    const follow = () => {
      if (scrollAnchor.isFollowingBottom()) scrollAnchor.bottom();
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    const mutations = new MutationObserver((changes) => {
      if (captureCountRef.current > 0) return;
      if (changes.some(({ target }) => target === content)) scrollAnchor.restoreAfterChildrenChange();
      else follow();
    });
    mutations.observe(content, { childList: true, characterData: true, subtree: true });
    const waitingForInteraction = new Set<Entry>();
    const update = (entry: Entry) => {
      if (entry.show(entry.visible || entry.pins > 0)) waitingForInteraction.delete(entry);
      else waitingForInteraction.add(entry);
    };
    const refreshVisibility = (entry: Entry, viewportBounds: DOMRect) => {
      const bounds = entry.node.getBoundingClientRect();
      entry.visible = bounds.bottom >= viewportBounds.top - CHAT_HISTORY_OVERSCAN_PX &&
        bounds.top <= viewportBounds.bottom + CHAT_HISTORY_OVERSCAN_PX;
      update(entry);
    };
    const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver((changes) => {
      for (const change of changes) {
        const entry = entries.get(change.target);
        if (entry) {
          entry.visible = change.isIntersecting;
          if (captureCountRef.current === 0) update(entry);
        }
      }
    }, { root: viewport, rootMargin: `${CHAT_HISTORY_OVERSCAN_PX}px 0px` });
    observerRef.current = observer;
    const resizeObserver = new ResizeObserver((changes) => {
      for (const change of changes) entries.get(change.target)?.resize();
      if (captureCountRef.current === 0) {
        follow();
        scrollAnchor.remember();
      }
    });
    resizeObserverRef.current = resizeObserver;
    resizeObserver.observe(viewport);
    resizeObserver.observe(content);
    // The primitive establishes its initial bottom position during mount. Avoid
    // briefly mounting the start of the history before that position is set.
    const frame = requestAnimationFrame(() => {
      for (const entry of entries.values()) {
        if (observer) observer.observe(entry.node);
        else entry.show(true);
        resizeObserver.observe(entry.node);
      }
    });
    const recheckInteractions = () => {
      if (captureCountRef.current > 0) return;
      for (const entry of waitingForInteraction) {
        if (entries.get(entry.node) === entry) update(entry);
        else waitingForInteraction.delete(entry);
      }
    };
    document.addEventListener("selectionchange", recheckInteractions);
    document.addEventListener("focusin", recheckInteractions);
    content.addEventListener("focusout", recheckInteractions);
    viewport.addEventListener("pointerdown", cancelNavigation, { passive: true });
    const unregisterNavigation = registerNavigation(({ messageId, options, scrollToMessage }) => {
      const target = entriesByIDRef.current.get(messageId);
      if (!target || captureCountRef.current > 0) return false;
      cancelNavigation();
      const bounds = target.node.getBoundingClientRect();
      const viewportBounds = viewport.getBoundingClientRect();
      const distant = Math.abs(bounds.top - viewportBounds.top) > viewport.clientHeight * 2;
      if (target.node.dataset.chatHistoryMounted === "true" && !distant) {
        const handled = scrollToMessage(messageId, options);
        if (handled) {
          scrollAnchor.syncAfterNavigation();
          scrollAnchor.remember();
        }
        return handled;
      }
      const controller = new AbortController();
      navigationControllerRef.current = controller;
      const nearby = [target];
      const before = bounds.top - CHAT_HISTORY_OVERSCAN_PX;
      const after = bounds.top + viewport.clientHeight + CHAT_HISTORY_OVERSCAN_PX;
      const row = target.node.parentElement;
      for (let sibling = row?.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.getBoundingClientRect().bottom < before) break;
        const entry = sibling.firstElementChild && entries.get(sibling.firstElementChild);
        if (entry) nearby.push(entry);
      }
      for (let sibling = row?.nextElementSibling; sibling; sibling = sibling.nextElementSibling) {
        if (sibling.getBoundingClientRect().top > after) break;
        const entry = sibling.firstElementChild && entries.get(sibling.firstElementChild);
        if (entry) nearby.push(entry);
      }
      scrollAnchor.stopFollowing();
      flushSync(() => {
        for (const entry of nearby) {
          entry.pins += 1;
          entry.show(true);
        }
      });
      // Unknown heights make a long smooth animation's absolute destination
      // stale. Land immediately, then let the primitive align once more after
      // materialization. Direct user scrolling cancels that final alignment.
      scrollToMessage(messageId, { ...options, behavior: "auto" });
      scrollAnchor.syncAfterNavigation();
      scrollAnchor.remember();
      void afterPaint(controller.signal).then(() => {
        if (!controller.signal.aborted) {
          scrollToMessage(messageId, { ...options, behavior: "auto" });
          scrollAnchor.syncAfterNavigation();
          scrollAnchor.remember();
        }
      }).catch(() => {}).finally(() => {
        const viewportBounds = viewport.getBoundingClientRect();
        for (const entry of nearby) {
          entry.pins -= 1;
          if (entries.get(entry.node) === entry) refreshVisibility(entry, viewportBounds);
        }
        if (navigationControllerRef.current === controller) navigationControllerRef.current = null;
      });
      return true;
    });
    const unregister = registerChatHistoryMaterializer(content, async (ids, signal) => {
      signal?.throwIfAborted();
      const all = Array.from(entries.values()).sort((first, second) => (
        first.node.compareDocumentPosition(second.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
      ));
      const targets = ids ? all.filter((entry) => ids.has(entry.publicID)).slice(-MAX_SCREENSHOT_MESSAGES) : all.slice(-MAX_SCREENSHOT_MESSAGES);
      const scrollTop = viewport.scrollTop;
      captureCountRef.current += 1;
      const release = () => {
        captureCountRef.current -= 1;
        const stillCurrent = targets.some((entry) => entries.get(entry.node) === entry);
        if (stillCurrent) viewport.scrollTop = scrollTop;
        scrollAnchor.remember();
        flushSync(() => {
          const viewportBounds = viewport.getBoundingClientRect();
          for (const entry of targets) {
            entry.pins -= 1;
            if (entries.get(entry.node) === entry) refreshVisibility(entry, viewportBounds);
          }
        });
        if (stillCurrent) viewport.scrollTop = scrollTop;
        scrollAnchor.syncPosition();
        scrollAnchor.remember();
      };
      try {
        flushSync(() => {
          for (const entry of targets) {
            entry.pins += 1;
            entry.show(true);
          }
        });
        await afterPaint(signal);
        signal?.throwIfAborted();
        return release;
      } catch (error) {
        release();
        throw error;
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelNavigation();
      unregisterNavigation();
      observer?.disconnect();
      resizeObserver.disconnect();
      mutations.disconnect();
      viewport.removeEventListener("scroll", onScroll);
      scrollAnchorRef.current = null;
      observerRef.current = null;
      resizeObserverRef.current = null;
      unregister();
      document.removeEventListener("selectionchange", recheckInteractions);
      document.removeEventListener("focusin", recheckInteractions);
      content.removeEventListener("focusout", recheckInteractions);
      viewport.removeEventListener("pointerdown", cancelNavigation);
    };
  }, [contentRef, viewportRef, registerNavigation]);

  React.useEffect(() => {
    if (liveUserScrollKey) {
      navigationControllerRef.current?.abort();
      scrollAnchorRef.current?.bottom();
    }
  }, [liveUserScrollKey]);

  return <HistoryWindowContext.Provider value={window}>{children}</HistoryWindowContext.Provider>;
}

export function ChatHistoryWindowItem({
  message,
  initiallyMounted,
  forceMounted,
  children,
}: {
  message: ChatAreaMessage;
  initiallyMounted: boolean;
  forceMounted: boolean;
  children: React.ReactNode;
}) {
  const window = React.useContext(HistoryWindowContext);
  const nodeRef = React.useRef<HTMLDivElement | null>(null);
  const initialMountedRef = React.useRef(initiallyMounted);
  const markdownViewStateRef = React.useRef<ReturnType<typeof createMarkdownViewStateStore> | null>(null);
  if (!markdownViewStateRef.current) markdownViewStateRef.current = createMarkdownViewStateStore();
  const [mounted, setMounted] = React.useState(initiallyMounted || forceMounted);
  const heightRef = React.useRef<number | null>(null);
  heightRef.current ??= estimateChatHistoryHeight(message);
  const widthRef = React.useRef(0);
  const measuredRef = React.useRef(false);
  const visible = mounted || forceMounted;
  const previousVisibleRef = React.useRef(visible);
  const materializingRef = React.useRef(false);
  if (!visible) materializingRef.current = false;
  else if (!previousVisibleRef.current) materializingRef.current = true;
  previousVisibleRef.current = visible;
  const messageRef = React.useRef(message);
  messageRef.current = message;
  const resizeRef = React.useRef(() => {});
  resizeRef.current = () => {
    const node = nodeRef.current;
    const viewport = window?.viewport();
    if (!node || !viewport || heightRef.current === null || window?.capturing()) return;
    const bounds = node.getBoundingClientRect();
    const markdownAdjusted = node.dataset.markdownAnchorAdjustment !== undefined;
    delete node.dataset.markdownAnchorAdjustment;
    const previous = heightRef.current;
    const measuredWidth = widthRef.current > 0;
    const wasMeasured = measuredRef.current;
    const materializing = materializingRef.current;
    materializingRef.current = false;
    if (visible) {
      heightRef.current = bounds.height;
      widthRef.current = bounds.width;
      measuredRef.current = true;
    } else if (Math.abs(bounds.width - widthRef.current) >= 1) {
      heightRef.current = estimateChatHistoryHeight(messageRef.current, bounds.width);
      widthRef.current = bounds.width;
      measuredRef.current = false;
      node.style.height = `${heightRef.current}px`;
    }
    // Preserve the visible reading position when an overscan row above it
    // acquires its actual height, or cached geometry is invalidated by width.
    const delta = heightRef.current - previous;
    if (!measuredWidth || Math.abs(delta) <= 0.5 || window?.isFollowingBottom() || markdownAdjusted) return;
    const viewportTop = viewport.getBoundingClientRect().top;
    if (bounds.top + previous <= viewportTop) {
      window?.adjustScroll(delta);
    } else if (materializing && !wasMeasured && previous > 0 && bounds.top < viewportTop && bounds.top + previous > viewportTop) {
      // A direct scrollbar jump can land inside an unmeasured placeholder. Keep
      // that row in view when its estimate is replaced, rather than shrinking
      // past it and repeatedly materializing the next unknown row. Real content
      // resizes retain exact pixel offsets; only this first estimate uses a ratio.
      window?.adjustScroll(delta * (viewportTop - bounds.top) / previous);
    }
  };

  React.useLayoutEffect(() => {
    const node = nodeRef.current;
    if (!node || !window) return;
    return window.register({
      node,
      messageId: message.key,
      publicID: message.publicID.trim(),
      visible: initialMountedRef.current,
      pins: 0,
      resize: () => resizeRef.current(),
      show: (next) => {
        if (!next && node.dataset.chatHistoryMounted === "true" && hasInteraction(node)) return false;
        setMounted(next);
        return true;
      },
    });
  }, [window, message.key, message.publicID]);

  React.useLayoutEffect(() => {
    resizeRef.current();
  }, [visible, window]);

  return (
    <div
      ref={nodeRef}
      className="flow-root min-w-0"
      data-chat-history-mounted={visible ? "true" : "false"}
      style={visible ? undefined : { height: heightRef.current }}
      aria-hidden={visible ? undefined : true}
    >
      <MarkdownViewStateProvider store={markdownViewStateRef.current}>
        {visible ? children : null}
      </MarkdownViewStateProvider>
    </div>
  );
}
