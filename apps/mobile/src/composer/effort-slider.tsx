import { Brain } from "lucide-react-native";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { Defs, LinearGradient, Path, Rect, Stop } from "react-native-svg";
import type { ControlValue } from "./composer-contract";
import { controlValueLabel, type ModelControl } from "./composer-model";
import type { ComposerPalette } from "./composer-theme";

const railHeight = 24;
const thumbSize = 26;
const inset = thumbSize / 2;
const colorStops = [0, 0.2, 0.48, 0.72, 1];
const tints = {
  light: [0x697485, 0x526d8c, 0x2e639e, 0x464eae, 0x753f9c],
  dark: [0xaebdcf, 0xa0c1e9, 0x90beff, 0xb0acff, 0xe0a5fd],
};

function strengthAt(levels: ModelControl["options"], index: number) {
  const last = levels.length - 1;
  if (index < 0 || !levels.length) return 0;
  const firstIsMinimal = /^(none|off|minimal)$/i.test(levels[0].value);
  if (index === 0 && firstIsMinimal) return 0;
  if (last === 0) return ({ low: 0.2, medium: 0.55 }[levels[0].value.toLowerCase()] ?? 1);
  if (index === last) return 1;
  const first = firstIsMinimal ? 1 : 0;
  const baseline = levels[first].value.toLowerCase() === "low" ? 0.2 : 0.36;
  return baseline + (1 - baseline) * (index - first) / (last - first);
}

export function effortTint(levels: ModelControl["options"], index: number, dark: boolean) {
  const strength = strengthAt(levels, index);
  const end = colorStops.findIndex((value) => value >= strength);
  const start = Math.max(0, end - 1);
  const fraction = start === end ? 0 : (strength - colorStops[start]) / (colorStops[end] - colorStops[start]);
  const colors = tints[dark ? "dark" : "light"];
  const channels = [16, 8, 0].map((shift) => {
    const a = colors[start] >> shift & 255;
    const b = colors[end] >> shift & 255;
    return Math.round(a + (b - a) * fraction);
  });
  return `rgb(${channels.join(",")})`;
}

const sparks = [
  { offset: 0.16, y: 5, phase: 0.85, size: 2 },
  { offset: 0.28, y: 11, phase: 0.25, size: 2 },
  { offset: 0.24, y: 7, phase: 0.56, size: 3 },
  { offset: 0.19, y: 15, phase: 0.95, size: 2 },
  { offset: 0.41, y: 3, phase: 0.08, size: 2 },
  { offset: 0.32, y: 14, phase: 0.41, size: 3 },
  { offset: 0.46, y: 10, phase: 0.71, size: 2 },
  { offset: 0.21, y: 4, phase: 0.62, size: 3 },
  { offset: 0.38, y: 17, phase: 0.33, size: 2 },
];

const CometTail = memo(function CometTail({ strength }: { strength: number }) {
  const clock = useRef(new Animated.Value(0)).current;
  const length = Math.round(23 + strength * 56);
  const nodes = useMemo(() => sparks.slice(0, 2 + Math.round(strength * 7)).map((spark) => {
    const phase = Animated.modulo(Animated.add(clock, spark.phase), 1);
    return {
      ...spark,
      translateX: phase.interpolate({ inputRange: [0, 1], outputRange: [7, -5 - strength * 19] }),
      opacity: phase.interpolate({ inputRange: [0, 0.15, 0.35, 1], outputRange: [0, 0.7, 1, 0] }),
    };
  }), [clock, strength]);
  useEffect(() => {
    clock.setValue(0);
    const loop = Animated.loop(Animated.timing(clock, {
      toValue: 1, easing: Easing.linear, duration: 2200 - Math.round(strength * 1660), useNativeDriver: true, isInteraction: false,
    }));
    loop.start();
    return () => loop.stop();
  }, [clock, strength]);
  return <View style={[styles.tail, { width: length, opacity: 0.33 + strength * 0.57 }]}>
    <Svg width={length} height={railHeight} viewBox="0 0 80 24" preserveAspectRatio="none">
      <Defs><LinearGradient id="wake" x1="0%" x2="100%" y1="0%" y2="0%">
        <Stop offset="0" stopColor="white" stopOpacity={0} /><Stop offset=".4" stopColor="white" stopOpacity={0.22} />
        <Stop offset=".76" stopColor="white" stopOpacity={0.74} /><Stop offset="1" stopColor="white" />
      </LinearGradient></Defs>
      <Path d="M0 12 C12 6 58 5 80 6 V18 C43 19 10 18 0 12Z" fill="url(#wake)" opacity={0.12} />
      <Path d="M0 12 C17 7 58 6 80 7 V17 C43 18 14 17 0 12Z" fill="url(#wake)" opacity={0.25} />
      <Path d="M0 12 C21 8 58 7 80 8 V16 C43 17 18 16 0 12Z" fill="url(#wake)" opacity={0.48} />
      <Path d="M0 12 C24 10 58 9 80 9 V15 C43 15 22 14 0 12Z" fill="url(#wake)" opacity={0.44} />
    </Svg>
    {nodes.map(({ offset, y, phase, size, opacity, translateX }) => <Animated.View key={phase} style={[styles.spark, {
      right: length * offset, top: y, width: size, height: size, opacity, transform: [{ translateX }],
    }]} />)}
  </View>;
});

export function EffortSlider({ control, value, color, onChange }: {
  control: ModelControl; value: ControlValue | null; color: ComposerPalette; onChange: (value: string) => void;
}) {
  const levels = control.options;
  const last = levels.length - 1;
  const index = Math.max(0, levels.findIndex((option) => option.value === value));
  const [preview, setPreview] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(true);
  const travel = Math.max(0, width - thumbSize);
  const drag = useRef<{ id: string; pageX: number; origin: number; index: number } | null>(null);
  const position = useRef(new Animated.Value(0)).current;
  const picked = preview ?? index;
  const strength = strengthAt(levels, picked);
  const tint = effortTint(levels, picked, color.dark);
  const label = controlValueLabel(control, levels[picked]?.value ?? value);
  const adjustable = last > 0 && !control.locked;
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => { if (active) setReduceMotion(enabled); }, () => {});
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => { active = false; listener.remove(); };
  }, []);
  useLayoutEffect(() => {
    if (!drag.current) position.setValue(travel * index / Math.max(1, last));
  }, [index, last, position, travel]);
  const fillX = useMemo(() => Animated.subtract(position, width - inset), [position, width]);
  const moveTo = (x: number) => {
    if (!drag.current) return;
    const offset = Math.max(0, Math.min(travel, x));
    position.setValue(offset);
    const next = Math.round(offset * last / Math.max(1, travel));
    if (drag.current.index !== next) {
      drag.current.index = next;
      setPreview(next);
    }
  };
  const move = (event: GestureResponderEvent) => {
    const gesture = drag.current;
    const touch = event.nativeEvent.changedTouches.find((item) => item.identifier === gesture?.id);
    if (gesture && touch) moveTo(gesture.origin + touch.pageX - gesture.pageX);
  };
  const finish = (commit: boolean) => {
    const next = commit && drag.current ? drag.current.index : index;
    drag.current = null;
    position.setValue(travel * next / Math.max(1, last));
    setPreview(null);
    if (commit && levels[next]) onChange(levels[next].value);
  };
  return <View style={styles.effort}>
    <View style={styles.header}>
      <Brain size={16} color={color.quiet} strokeWidth={1.7} />
      <Text style={[styles.label, { flex: 1, color: color.ink }]}>推理强度</Text>
      <Text style={[styles.label, { fontWeight: "600", color: tint }]}>{label}</Text>
    </View>
    {adjustable && <View style={styles.area} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessible accessibilityRole="adjustable" accessibilityLabel="推理强度"
      accessibilityValue={{ min: 0, max: last, now: picked, text: label }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => {
        const delta = e.nativeEvent.actionName === "increment" ? 1 : -1;
        onChange(levels[Math.max(0, Math.min(last, index + delta))].value);
      }}>
      <View pointerEvents="none" style={[styles.rail, { backgroundColor: color.chip }]}>
        {width > 0 && <Animated.View style={[styles.fill, { width, backgroundColor: tint, transform: [{ translateX: fillX }] }]}>
          <Svg width={width} height={railHeight}><Defs><LinearGradient id="tint" x1="0%" x2="100%" y1="0%" y2="0%">
            <Stop offset="0" stopColor={color.surface} stopOpacity={0.17} /><Stop offset="1" stopColor={color.surface} stopOpacity={0} />
          </LinearGradient></Defs><Rect width={width} height={railHeight} fill="url(#tint)" /></Svg>
          {!reduceMotion && strength > 0 && <CometTail strength={strength} />}
        </Animated.View>}
        <View style={[styles.outline, { borderColor: color.line }]} />
      </View>
      <View style={styles.stops} pointerEvents="none">
        {levels.map((level, i) => <View key={level.value} style={[styles.dot, { left: inset - 2 + travel * i / last,
          backgroundColor: i < picked ? (color.dark ? "#4d3d66" : "#e6e3f4") : color.muted }]} />)}
        <Animated.View style={[styles.thumb, { borderColor: color.edge, backgroundColor: color.dark ? "#f6f3ff" : "#fff", transform: [{ translateX: position }] }]}>
          <View style={[styles.center, { backgroundColor: color.dark ? "#725987" : tint }]} />
        </Animated.View>
      </View>
      <View style={styles.keyboardStops} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {levels.map((level, i) => <Pressable key={level.value} accessible={false} focusable tabIndex={0}
          onFocus={() => setFocused(i)} onBlur={() => setFocused(null)} onPress={() => onChange(level.value)}
          style={[styles.key, focused === i && { borderWidth: 1, borderColor: tint }]} />)}
      </View>
      <View collapsable={false} accessible={false} style={StyleSheet.absoluteFill}
        onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false}
        onResponderGrant={({ nativeEvent: touch }) => {
          const x = touch.locationX - inset;
          const current = travel * index / last;
          const origin = Math.abs(x - current) <= inset ? current : x;
          drag.current = { id: touch.identifier, pageX: touch.pageX, origin, index };
          setFocused(null);
          moveTo(origin);
        }}
        onResponderMove={move} onResponderRelease={(e) => { move(e); finish(true); }} onResponderTerminate={() => finish(false)}
      />
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  effort: { paddingHorizontal: 8 },
  header: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 28 },
  label: { fontSize: 14, fontWeight: "500", includeFontPadding: false },
  area: { height: 42, justifyContent: "center", marginHorizontal: 2 },
  rail: { height: railHeight, borderRadius: railHeight / 2, overflow: "hidden" },
  outline: { ...StyleSheet.absoluteFill, borderWidth: StyleSheet.hairlineWidth, borderRadius: railHeight / 2 },
  fill: { position: "absolute", left: 0, height: railHeight },
  tail: { position: "absolute", right: 0, height: railHeight, overflow: "hidden" },
  spark: { position: "absolute", borderRadius: 3, backgroundColor: "#fff" },
  stops: { position: "absolute", left: 0, right: 0, height: thumbSize, justifyContent: "center" },
  dot: { position: "absolute", width: 4, height: 4, borderRadius: 2 },
  thumb: { position: "absolute", left: 0, width: thumbSize, height: thumbSize, borderRadius: inset, borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center", justifyContent: "center", shadowColor: "#141321", shadowOpacity: 0.2, shadowRadius: 2, shadowOffset: { width: 0, height: 1 }, elevation: 2 },
  center: { width: 4, height: 4, borderRadius: 2 },
  keyboardStops: { ...StyleSheet.absoluteFill, flexDirection: "row" },
  key: { flex: 1, borderRadius: 8 },
});
