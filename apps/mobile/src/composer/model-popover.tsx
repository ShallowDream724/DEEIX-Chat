import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { BackHandler, Keyboard, Pressable, StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";

interface Host {
  root: RefObject<View | null>;
  measure: RefObject<(() => void) | null>;
  publish: (node: ReactNode) => void;
}
const Context = createContext<Host | null>(null);

export function ModelPopoverHost({ children }: { children: ReactNode }) {
  const root = useRef<View>(null);
  const measure = useRef<(() => void) | null>(null);
  const [overlay, publish] = useState<ReactNode>(null);
  const host = useMemo(() => ({ root, measure, publish }), []);
  return <Context.Provider value={host}>
    <View ref={root} collapsable={false} style={styles.root} onLayout={() => measure.current?.()}>
      <View style={styles.root} accessibilityElementsHidden={Boolean(overlay)} importantForAccessibility={overlay ? "no-hide-descendants" : "auto"}>{children}</View>
      {overlay}
    </View>
  </Context.Provider>;
}

export function ComposerAnchorRegion(props: ViewProps) {
  const host = useContext(Context);
  return <View {...props} onLayout={() => host?.measure.current?.()} />;
}

export function ModelPopover({ anchor, width, close, style, children, closeLabel = "关闭模型面板", preferredHeight = 150, align = "start" }: {
  anchor: RefObject<View | null>; width: number; close: () => void; style: StyleProp<ViewStyle>; children: ReactNode;
  closeLabel?: string; preferredHeight?: number; align?: "start" | "end";
}) {
  const host = useContext(Context);
  const [bounds, setBounds] = useState<{ width: number; height: number; x: number; y: number; triggerHeight: number }>();
  const measure = useCallback(() => {
    const trigger = anchor.current;
    const root = host?.root.current;
    if (!trigger || !root) return;
    // Both rectangles live in the chat window, including while its keyboard resizes.
    const frame = root.getBoundingClientRect();
    const button = trigger.getBoundingClientRect();
    if (!frame.width || !frame.height || !button.height) return;
    const next = { width: frame.width, height: frame.height, x: button.x - frame.x + (align === "end" ? button.width : 0), y: button.y - frame.y, triggerHeight: button.height };
    setBounds((prev) => prev && prev.width === next.width && prev.height === next.height && prev.x === next.x && prev.y === next.y && prev.triggerHeight === next.triggerHeight ? prev : next);
  }, [align, anchor, host]);
  useLayoutEffect(() => {
    if (!host) return;
    host.measure.current = measure;
    measure();
    const settled = Keyboard.addListener("keyboardDidHide", measure);
    return () => { settled.remove(); host.measure.current = null; host.publish(null); };
  }, [host, measure]);
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => { close(); return true; });
    return () => back.remove();
  }, [close]);
  useLayoutEffect(() => {
    if (!host || !bounds) return;
    const margin = 8, gap = 4;
    const panelWidth = Math.min(width, bounds.width - 2 * margin);
    const above = bounds.y - gap - margin;
    const belowY = bounds.y + bounds.triggerHeight + gap;
    const below = bounds.height - belowY - margin;
    const useAbove = above >= preferredHeight || above >= below;
    const placement = useAbove ? { bottom: bounds.height - bounds.y + gap } : { top: belowY };
    host.publish(<View accessibilityViewIsModal style={StyleSheet.absoluteFill}>
      <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={close} style={StyleSheet.absoluteFill} />
      <View style={[style, placement, {
        left: Math.max(margin, Math.min(bounds.x - (align === "end" ? panelWidth : 0), bounds.width - panelWidth - margin)),
        width: panelWidth, maxHeight: Math.max(1, Math.min(440, useAbove ? above : below)),
      }]}>{children}</View>
    </View>);
  }, [align, bounds, children, close, closeLabel, host, preferredHeight, style, width]);
  return null;
}

const styles = StyleSheet.create({ root: { flex: 1, minHeight: 0 } });
