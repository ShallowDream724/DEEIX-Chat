import { Brain } from "lucide-react-native";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { Circle, Defs, G, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";
import type { ControlValue } from "./composer-contract";
import { controlValueLabel, type ModelControl } from "./composer-model";
import type { ComposerPalette } from "./composer-theme";

const railHeight = 24;
const thumbSize = 26;
const inset = thumbSize / 2;
const colorStops = [0, 0.2, 0.48, 0.72, 1];
const tints = {
  light: [0x697485, 0x526d8c, 0x2e639e, 0x464eae, 0x7836e8],
  dark: [0xaebdcf, 0xa0c1e9, 0x90beff, 0xb0acff, 0xba97ff],
};
const railTints = {
  light: [
    [0x697485, 0x697485, 0x697485],
    [0x4b6487, 0x7290b8, 0x536f99],
    [0x3259a7, 0x607fd4, 0x4a62bd],
    [0x3546ba, 0x7568eb, 0x6543d1],
    [0x204bde, 0x8972ff, 0x7558f8],
  ],
  dark: [
    [0xaebdcf, 0xaebdcf, 0xaebdcf],
    [0x405575, 0x6986b0, 0x4b6491],
    [0x31529f, 0x5d7bd2, 0x425aaf],
    [0x3a4bbd, 0x776bf1, 0x6544d4],
    [0x204bde, 0x8972ff, 0x7558f8],
  ],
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

function tintRange(strength: number) {
  const end = colorStops.findIndex((value) => value >= strength);
  const start = Math.max(0, end - 1);
  const fraction = start === end ? 0 : (strength - colorStops[start]) / (colorStops[end] - colorStops[start]);
  return { start, end, fraction };
}

function mixTint(from: number, to: number, fraction: number) {
  const channels = [16, 8, 0].map((shift) => {
    const a = from >> shift & 255;
    const b = to >> shift & 255;
    return Math.round(a + (b - a) * fraction);
  });
  return `rgb(${channels.join(",")})`;
}

export function effortTint(levels: ModelControl["options"], index: number, dark: boolean) {
  const { start, end, fraction } = tintRange(strengthAt(levels, index));
  const colors = tints[dark ? "dark" : "light"];
  return mixTint(colors[start], colors[end], fraction);
}

const stars: Array<{ x: number; y: number; radius: number; opacity: number; phase?: number }> = [
  { x: 0.094, y: 7.8, radius: 1.05, opacity: 0.73, phase: 0.06 },
  { x: 0.704, y: 6.7, radius: 1.25, opacity: 0.85, phase: 0.78 },
  { x: 0.289, y: 18.4, radius: 0.72, opacity: 0.52 },
  { x: 0.563, y: 16.4, radius: 0.73, opacity: 0.61 },
  { x: 0.423, y: 13.8, radius: 1.13, opacity: 0.79, phase: 0.34 },
  { x: 0.904, y: 10.2, radius: 0.92, opacity: 0.75, phase: 0.57 },
  { x: 0.475, y: 8.6, radius: 0.68, opacity: 0.52 },
  { x: 0.072, y: 16, radius: 0.55, opacity: 0.44 },
  { x: 0.646, y: 18.3, radius: 0.76, opacity: 0.55 },
  { x: 0.819, y: 8.3, radius: 0.59, opacity: 0.49 },
  { x: 0.038, y: 6.4, radius: 0.65, opacity: 0.53 },
  { x: 0.116, y: 6, radius: 0.63, opacity: 0.55 },
  { x: 0.173, y: 14.5, radius: 0.45, opacity: 0.39 },
  { x: 0.231, y: 8, radius: 0.43, opacity: 0.39 },
  { x: 0.353, y: 8.7, radius: 0.47, opacity: 0.43 },
  { x: 0.483, y: 15.3, radius: 0.82, opacity: 0.60 },
  { x: 0.527, y: 19.2, radius: 0.48, opacity: 0.49 },
  { x: 0.614, y: 8.6, radius: 0.55, opacity: 0.42 },
  { x: 0.762, y: 15.2, radius: 0.43, opacity: 0.44 },
  { x: 0.854, y: 18.5, radius: 0.46, opacity: 0.40 },
  { x: 0.933, y: 17.2, radius: 0.61, opacity: 0.47 },
];

const EffortFill = memo(function EffortFill({ width, span, strength, dark, reduceMotion }: {
  width: number;
  span: number;
  strength: number;
  dark: boolean;
  reduceMotion: boolean;
}) {
  const { start, end, fraction } = tintRange(strength);
  const colors = railTints[dark ? "dark" : "light"];
  const [left, glow, right] = colors[start].map((color, i) => mixTint(color, colors[end][i], fraction));
  const origin = width - inset - span;
  const count = Math.min(3 + Math.round(strength * 8), Math.round(span / 15));
  return <><Svg width={width} height={railHeight}>
    <Defs>
      <LinearGradient id="effort-fill" x1={`${origin / width * 100}%`} x2={`${(width - inset / 2) / width * 100}%`}
        y1="58%" y2="46%">
        <Stop offset="0%" stopColor={left} />
        <Stop offset="52%" stopColor={glow} />
        <Stop offset="100%" stopColor={right} />
      </LinearGradient>
    </Defs>
    <Rect width={width} height={railHeight} fill="url(#effort-fill)" />
    <G fill="#faf5ff">
      {stars.slice(0, count).map(({ x, y, radius, opacity }) => (
        <Circle key={x} cx={origin + x * span} cy={y} r={radius * 0.9} opacity={opacity} />
      ))}
    </G>
  </Svg>
    {!reduceMotion && count > 0 && <EffortTwinkles span={span} origin={origin} count={count} drift={Math.min(24, span * 0.15)} />}
  </>;
});

function EffortTwinkles({ span, origin = inset, count = stars.length, drift = 0 }: {
  span: number; origin?: number; count?: number; drift?: number;
}) {
  const clock = useRef(new Animated.Value(0)).current;
  const nodes = useMemo(() => stars.slice(0, count).flatMap(({ x, y, radius, phase }) => {
    if (phase === undefined) return [];
    const pulse = Animated.modulo(Animated.add(clock, phase), 1);
    const opacity = pulse.interpolate({
      inputRange: [0, 0.08, 0.22, 0.39, 0.55, 1],
      outputRange: [0, 0, 0.82, 0.26, 0, 0],
    });
    const translateX = drift ? pulse.interpolate({ inputRange: [0, .55, 1], outputRange: [0, -drift * x, -drift * x] }) : 0;
    return [{ x, y, radius, opacity, translateX }];
  }), [clock, count, drift]);
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(clock, {
      toValue: 1, duration: 5100, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    }));
    loop.start();
    return () => loop.stop();
  }, [clock]);
  return nodes.map(({ x, y, radius, opacity, translateX }) => <Animated.View key={x} style={[styles.star, {
    left: origin + x * span - radius, top: y - radius, width: radius * 2, height: radius * 2, borderRadius: radius, opacity,
    transform: [{ translateX }],
  }]} />);
}

const EffortSky = memo(function EffortSky({ width, reduceMotion }: { width: number; reduceMotion: boolean }) {
  const span = Math.max(0, width - inset);
  return <>
    <Svg width={width} height={railHeight}>
      <Defs>
        <LinearGradient id="effort-sky" x1="0%" x2="100%" y1="0%" y2="0%">
          <Stop offset="0%" stopColor="#204bde" />
          <Stop offset="11%" stopColor="#3c52e4" />
          <Stop offset="23%" stopColor="#6660f8" />
          <Stop offset="40%" stopColor="#8972ff" />
          <Stop offset="56%" stopColor="#9968ff" />
          <Stop offset="69%" stopColor="#9b59fd" />
          <Stop offset="84%" stopColor="#7b50f2" />
          <Stop offset="100%" stopColor="#7558f8" />
        </LinearGradient>
        <RadialGradient id="effort-blue-glow" cx="4%" cy="-47%" rx="49%" ry="138%">
          <Stop offset="0%" stopColor="#88bbff" stopOpacity={0.32} />
          <Stop offset="100%" stopColor="#88bbff" stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id="effort-violet-glow" cx="50%" cy="87%" rx="40%" ry="159%">
          <Stop offset="0%" stopColor="#d6b5ff" stopOpacity={0.35} />
          <Stop offset="57%" stopColor="#c4abff" stopOpacity={0.20} />
          <Stop offset="100%" stopColor="#c4abff" stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect x={inset} width={span} height={railHeight} fill="url(#effort-sky)" />
      <Rect x={inset} width={span} height={railHeight} fill="url(#effort-blue-glow)" />
      <Rect x={inset} width={span} height={railHeight} fill="url(#effort-violet-glow)" />
      <G fill="#faf5ff">
        {stars.map(({ x, y, radius, opacity, phase }) => <G key={x}>
          {phase !== undefined && <Circle cx={inset + x * span} cy={y} r={radius + 0.85} opacity={0.12} />}
          <Circle cx={inset + x * span} cy={y} r={radius} opacity={opacity} />
        </G>)}
      </G>
    </Svg>
    {!reduceMotion && <EffortTwinkles span={span} />}
  </>;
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
  const highest = strength === 1;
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
          {highest ? <EffortSky width={width} reduceMotion={reduceMotion} />
            : strength > 0 && <EffortFill width={width} span={travel * picked / last} strength={strength} dark={color.dark} reduceMotion={reduceMotion} />}
        </Animated.View>}
        {picked === 0 && strength > 0 && travel > 0 && <Svg width={72} height={railHeight} style={StyleSheet.absoluteFill}>
          <G fill={tint}>
            <Circle cx={32} cy={8} r={1.05} opacity={0.76} />
            <Circle cx={48} cy={16.7} r={0.75} opacity={0.67} />
            <Circle cx={64} cy={6.5} r={0.64} opacity={0.55} />
          </G>
        </Svg>}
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
  star: { position: "absolute", backgroundColor: "#fff" },
  stops: { position: "absolute", left: 0, right: 0, height: thumbSize, justifyContent: "center" },
  dot: { position: "absolute", width: 4, height: 4, borderRadius: 2 },
  thumb: { position: "absolute", left: 0, width: thumbSize, height: thumbSize, borderRadius: inset, borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center", justifyContent: "center", shadowColor: "#141321", shadowOpacity: 0.2, shadowRadius: 2, shadowOffset: { width: 0, height: 1 }, elevation: 2 },
  center: { width: 4, height: 4, borderRadius: 2 },
  keyboardStops: { ...StyleSheet.absoluteFill, flexDirection: "row" },
  key: { flex: 1, borderRadius: 8 },
});
