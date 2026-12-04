import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { BackHandler, Keyboard, Pressable, StyleSheet, View, type StyleProp, type ViewProps, type ViewStyle } from "react-native";
import { placeAnchor, type AnchorFrame } from "../system/anchor-placement";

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

export function ComposerAnchorRegion({ onLayout, ...props }: ViewProps) {
  const host = useContext(Context);
  return <View {...props} onLayout={(event) => { onLayout?.(event); host?.measure.current?.(); }} />;
}

const hostInsets = { left: 0, right: 0, top: 0, bottom: 0 };

export function ModelPopover({ anchor, width, close, style, children, closeLabel = "关闭模型面板", preferredHeight = 150, align = "start" }: {
  anchor: RefObject<View | null>; width: number; close: () => void; style: StyleProp<ViewStyle>; children: ReactNode;
  closeLabel?: string; preferredHeight?: number; align?: "start" | "end";
}) {
  const host = useContext(Context);
  const [bounds, setBounds] = useState<AnchorFrame>();
  const measure = useCallback(() => {
    const trigger = anchor.current;
    const root = host?.root.current;
    if (!trigger || !root) return;
    // Both rectangles live in the chat window, including while its keyboard resizes.
    const frame = root.getBoundingClientRect();
    const button = trigger.getBoundingClientRect();
    if (!frame.width || !frame.height || !button.width || !button.height) return;
    const next = { width: button.width, height: button.height, x: button.x - frame.x, y: button.y - frame.y,
      viewportWidth: frame.width, viewportHeight: frame.height };
    setBounds((prev) => prev && prev.width === next.width && prev.height === next.height && prev.x === next.x && prev.y === next.y &&
      prev.viewportWidth === next.viewportWidth && prev.viewportHeight === next.viewportHeight ? prev : next);
  }, [anchor, host]);
  useLayoutEffect(() => {
    if (!host) return;
    host.measure.current = measure;
    measure();
    const show = Keyboard.addListener("keyboardDidShow", measure);
    const hide = Keyboard.addListener("keyboardDidHide", measure);
    return () => { show.remove(); hide.remove(); host.measure.current = null; host.publish(null); };
  }, [host, measure]);
  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => { close(); return true; });
    return () => back.remove();
  }, [close]);
  useLayoutEffect(() => {
    if (!host || !bounds) return;
    const placement = placeAnchor(bounds, hostInsets, { width, preferredHeight, maxHeight: 440, align, preferredSide: "above" });
    if (!placement) { host.publish(null); return; }
    host.publish(<View accessibilityViewIsModal style={StyleSheet.absoluteFill}>
      <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={close} style={StyleSheet.absoluteFill} />
      <View style={[style, placement]}>{children}</View>
    </View>);
  }, [align, bounds, children, close, closeLabel, host, preferredHeight, style, width]);
  return null;
}

const styles = StyleSheet.create({ root: { flex: 1, minHeight: 0 } });
