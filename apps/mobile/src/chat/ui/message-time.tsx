import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { ModelPopover } from "../../composer/model-popover";
import type { ChatTheme } from "./theme";
import { beijingDay, messageTimestamp, nextBeijingMidnight } from "./message-time-format";

// Every visible row shares one midnight timer, including when returning from the background.
const subscribers = new Set<() => void>();
let stopClock: (() => void) | undefined;
function subscribe(listener: () => void) {
  subscribers.add(listener);
  if (!stopClock) {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      const now = Date.now();
      timer = setTimeout(tick, Math.max(1, nextBeijingMidnight(now) - now));
      subscribers.forEach((notify) => notify());
    };
    const state = AppState.addEventListener("change", (value) => { if (value === "active") tick(); });
    tick();
    stopClock = () => { clearTimeout(timer); state.remove(); };
  }
  return () => {
    subscribers.delete(listener);
    if (!subscribers.size) { stopClock?.(); stopClock = undefined; }
  };
}
const readDay = () => beijingDay(Date.now());

export function MessageTime({ createdAt, colors }: { createdAt: string; colors: ChatTheme }) {
  const today = useSyncExternalStore(subscribe, readDay);
  const value = messageTimestamp(createdAt, today);
  const anchor = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { fontScale } = useWindowDimensions();
  if (!value) return null;
  return <>
    <Pressable ref={anchor} collapsable={false} accessibilityRole="button" accessibilityLabel={`消息时间，${value.short}`}
      accessibilityState={{ expanded: open }} onPress={() => setOpen(true)} style={styles.trigger}>
      <Text numberOfLines={1} style={[styles.short, { color: colors.subtle }]}>{value.short}</Text>
    </Pressable>
    {open && <ModelPopover anchor={anchor} width={Math.ceil(174 * fontScale) + 20} preferredHeight={32 * fontScale} close={close} closeLabel="关闭完整时间"
      style={{ position: "absolute", alignItems: "center", justifyContent: "center", borderRadius: 16, backgroundColor: colors.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, elevation: 3, boxShadow: "0 2px 8px #19151018" }}>
      <Pressable onPress={close} accessibilityLabel={value.full} style={styles.content}>
        <Text style={[styles.full, { color: colors.foreground }]}>{value.full}</Text>
      </Pressable>
    </ModelPopover>}
  </>;
}

const styles = StyleSheet.create({
  trigger: { minHeight: 36, justifyContent: "center", paddingHorizontal: 4 },
  short: { fontSize: 11, fontVariant: ["tabular-nums"] },
  full: { fontSize: 12, lineHeight: 17, textAlign: "center", fontVariant: ["tabular-nums"] },
  content: { paddingVertical: 5, paddingHorizontal: 6 },
});
