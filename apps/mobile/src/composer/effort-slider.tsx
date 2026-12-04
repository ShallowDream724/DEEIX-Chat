import { Brain } from "lucide-react-native";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { Circle, Defs, G, Line, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";
import type { ControlValue } from "./composer-contract";
import { controlValueLabel, type ModelControl } from "./composer-model";
import { effortStrength as strengthAt } from "./effort-levels";
import type { ComposerPalette } from "./composer-theme";

const railHeight = 24;
const thumbSize = 26;
const inset = thumbSize / 2;
const tickSize = 3;
// A touch that travels less than this is a tap on a stop, not a drag.
const tapSlop = 6;
// How firmly each stop holds the thumb while dragging: 0 is a plain rail, 1 would stall it on the stop.
const detent = 0.45;

// Slows the thumb near each stop and speeds it up between stops. Both halves meet at the midpoint, so the
// thumb never jumps, and the curve keeps rising, so it never runs backwards against the finger.
export function withDetents(offset: number, step: number) {
  if (step <= 0) return offset;
  const half = step / 2;
  const stop = Math.round(offset / step) * step;
  const t = (offset - stop) / half;
  return stop + half * (t - detent * Math.sin(Math.PI * t) / Math.PI);
}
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

type Star = { x: number; y: number; radius: number; opacity: number };

const stars: Star[] = [
  { x: 0.094, y: 7.8, radius: 1.05, opacity: 0.73 },
  { x: 0.704, y: 6.7, radius: 1.25, opacity: 0.85 },
  { x: 0.289, y: 18.4, radius: 0.72, opacity: 0.52 },
  { x: 0.563, y: 16.4, radius: 0.73, opacity: 0.61 },
  { x: 0.423, y: 13.8, radius: 1.13, opacity: 0.79 },
  { x: 0.904, y: 10.2, radius: 0.92, opacity: 0.75 },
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

const driftingStars: Star[] = [
  { x: 0.175, y: 10.2, radius: 0.66, opacity: 0.68 },
  { x: 0.673, y: 15.6, radius: 0.80, opacity: 0.72 },
  { x: 0.365, y: 17.8, radius: 0.63, opacity: 0.63 },
  { x: 0.875, y: 7.1, radius: 0.56, opacity: 0.68 },
  { x: 0.037, y: 15.3, radius: 0.76, opacity: 0.74 },
  { x: 0.525, y: 6.8, radius: 0.57, opacity: 0.58 },
  { x: 0.761, y: 12.8, radius: 0.65, opacity: 0.56 },
  { x: 0.253, y: 5.8, radius: 0.59, opacity: 0.55 },
  { x: 0.943, y: 16.1, radius: 0.71, opacity: 0.62 },
];

const passingStars: Star[] = [
  { x: 0.295, y: 11.3, radius: 1.07, opacity: 0.92 },
  { x: 0.743, y: 15.7, radius: 0.86, opacity: 0.87 },
  { x: 0.097, y: 15.8, radius: 0.95, opacity: 0.88 },
  { x: 0.562, y: 7.5, radius: 0.86, opacity: 0.78 },
  { x: 0.876, y: 10.6, radius: 1.08, opacity: 0.90 },
  { x: 0.448, y: 15.2, radius: 0.88, opacity: 0.76 },
];

const starColor = "#faf5ff";

function DriftingStars({ width, particles, count, speed, trail = 0, reduceMotion }: {
  width: number;
  particles: Star[];
  count: number;
  speed: number;
  trail?: number;
  reduceMotion: boolean;
}) {
  const [phase] = useState(() => new Animated.Value(0));
  const translateX = useMemo(() => phase.interpolate({
    inputRange: [0, 1], outputRange: [0, -width],
  }), [phase, width]);
  const duration = Math.round(1000 * width / speed);
  useEffect(() => {
    if (reduceMotion) return;
    let active = true;
    const sweep = (time: number) => Animated.timing(phase, {
      toValue: 1, duration: time, easing: Easing.linear, useNativeDriver: true, isInteraction: false,
    });
    const loop = () => {
      phase.setValue(0);
      Animated.loop(sweep(duration)).start();
    };
    // Finish the current tile at the new speed before resuming the native loop.
    phase.stopAnimation((value) => {
      if (!active) return;
      if (value <= 0 || value >= 1) {
        loop();
        return;
      }
      phase.setValue(value);
      sweep(Math.round(duration * (1 - value))).start(({ finished }) => {
        if (finished && active) loop();
      });
    });
    return () => { active = false; phase.stopAnimation(); };
  }, [duration, phase, reduceMotion]);

  const tile = <Svg width={width} height={railHeight}>
    <G fill={starColor}>
      {particles.slice(0, count).map(({ x, y, radius, opacity }) => {
        const cx = x * width;
        return <G key={x}>
          {trail > 0 && !reduceMotion && <Line x1={cx} x2={cx + trail} y1={y} y2={y}
            stroke={starColor} strokeWidth={radius} strokeLinecap="round" opacity={opacity * 0.29} />}
          <Circle cx={cx} cy={y} r={radius} opacity={opacity} />
        </G>;
      })}
    </G>
  </Svg>;
  return reduceMotion ? <View style={styles.particles}>{tile}</View>
    : <Animated.View style={[styles.particles, { width: width * 2, transform: [{ translateX }] }]}>{tile}{tile}</Animated.View>;
}

const EffortSky = memo(function EffortSky({ width, strength, dark, reduceMotion }: {
  width: number;
  strength: number;
  dark: boolean;
  reduceMotion: boolean;
}) {
  const { start, end, fraction } = tintRange(strength);
  const colors = railTints[dark ? "dark" : "light"];
  const [left, glow, right] = colors[start].map((color, i) => mixTint(color, colors[end][i], fraction));
  const flow = strength * strength;
  return <>
    <Svg width={width} height={railHeight}>
      <Defs>
        <LinearGradient id="effort-sky" x1="0%" x2="100%" y1="54%" y2="43%">
          <Stop offset="0%" stopColor={left} />
          <Stop offset="47%" stopColor={glow} />
          <Stop offset="100%" stopColor={right} />
        </LinearGradient>
        <RadialGradient id="effort-blue-glow" cx="4%" cy="-47%" rx="49%" ry="138%">
          <Stop offset="0%" stopColor="#88bbff" stopOpacity={0.29 * strength} />
          <Stop offset="100%" stopColor="#88bbff" stopOpacity={0} />
        </RadialGradient>
        <RadialGradient id="effort-violet-glow" cx="50%" cy="87%" rx="40%" ry="159%">
          <Stop offset="0%" stopColor="#d6b5ff" stopOpacity={0.35 * strength} />
          <Stop offset="57%" stopColor="#c4abff" stopOpacity={0.20 * strength} />
          <Stop offset="100%" stopColor="#c4abff" stopOpacity={0} />
        </RadialGradient>
      </Defs>
      <Rect width={width} height={railHeight} fill="url(#effort-sky)" />
      <Rect width={width} height={railHeight} fill="url(#effort-blue-glow)" />
      <Rect width={width} height={railHeight} fill="url(#effort-violet-glow)" />
      <G fill={starColor} opacity={0.48 + 0.52 * strength}>
        {stars.slice(0, 4 + Math.round(strength * 17)).map(({ x, y, radius, opacity }) => (
          <Circle key={x} cx={x * width} cy={y} r={radius} opacity={opacity} />
        ))}
      </G>
    </Svg>
    <DriftingStars width={width} particles={driftingStars} count={2 + Math.round(strength * 7)}
      speed={5 + strength * 10 + flow * 20} reduceMotion={reduceMotion} />
    {strength >= 0.4 && <DriftingStars width={width} particles={passingStars} count={Math.floor(strength * 6)}
      speed={12 + flow * 68} trail={Math.max(0, (strength - 0.44) * 14)} reduceMotion={reduceMotion} />}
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
  const step = travel / Math.max(1, last);
  const drag = useRef<{ id: string; pageX: number; origin: number; index: number; dragging: boolean } | null>(null);
  const [position] = useState(() => new Animated.Value(0));
  // Where the thumb rests or is gliding to, so a value that catches up with the glide does not cut it short.
  const target = useRef<number | null>(null);
  const picked = preview ?? index;
  const selected = preview !== null || value !== null;
  const strength = selected ? strengthAt(levels, picked) : 0;
  const tint = effortTint(levels, selected ? picked : -1, color.dark);
  const label = controlValueLabel(control, preview === null ? value : levels[picked]?.value ?? value);
  const adjustable = last > 0 && !control.locked;
  useEffect(() => {
    let initial = true;
    const listener = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      initial = false;
      setReduceMotion(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => { if (initial) setReduceMotion(enabled); }, () => {});
    return () => { initial = false; listener.remove(); };
  }, []);
  useLayoutEffect(() => {
    const at = step * index;
    if (drag.current || target.current === at) return;
    target.current = at;
    position.setValue(at);
  }, [index, position, step]);
  const shadeX = useMemo(() => Animated.add(position, inset), [position]);
  const settle = (stop: number) => {
    target.current = step * stop;
    if (reduceMotion) position.setValue(target.current);
    else Animated.timing(position, { toValue: target.current, duration: 140, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  };
  const move = (event: GestureResponderEvent) => {
    const gesture = drag.current;
    const touch = event.nativeEvent.changedTouches.find((item) => item.identifier === gesture?.id);
    if (!gesture || !touch) return;
    const dx = touch.pageX - gesture.pageX;
    if (!gesture.dragging && Math.abs(dx) < tapSlop) return;
    gesture.dragging = true;
    // The thumb follows the finger from where it stood, so a drag that starts off the thumb does not leap to it.
    const offset = Math.max(0, Math.min(travel, gesture.origin + dx));
    target.current = null;
    position.setValue(withDetents(offset, step));
    const next = Math.round(offset / Math.max(1, step));
    if (gesture.index !== next) {
      gesture.index = next;
      setPreview(next);
    }
  };
  const finish = (commit: boolean) => {
    const next = commit && drag.current ? drag.current.index : index;
    drag.current = null;
    settle(next);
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
      accessibilityValue={{ min: 0, max: last, now: selected ? picked : undefined, text: label }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => {
        const delta = e.nativeEvent.actionName === "increment" ? 1 : -1;
        const next = selected ? Math.max(0, Math.min(last, index + delta)) : 0;
        onChange(levels[next].value);
      }}>
      <View pointerEvents="none" style={[styles.rail, { backgroundColor: color.chip }]}>
        {width > 0 && strength > 0 && <>
          <EffortSky width={Math.ceil(width)} strength={strength} dark={color.dark} reduceMotion={reduceMotion} />
          {/* The unselected part of the rail stays plain; the sky only shows up to the thumb. */}
          <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: color.chip, transform: [{ translateX: shadeX }] }]} />
        </>}
        <View style={[styles.outline, { borderColor: color.line }]} />
      </View>
      <View style={styles.stops} pointerEvents="none">
        {levels.map((level, i) => (!selected || i > picked) && <View key={level.value} style={[styles.dot, {
          left: inset - tickSize / 2 + travel * i / last, backgroundColor: color.muted,
        }]} />)}
        {selected && <Animated.View style={[styles.thumb, { borderColor: color.edge, backgroundColor: color.dark ? "#f6f3ff" : "#fff",
          transform: [{ translateX: position }] }]} />}
      </View>
      <View style={styles.keyboardStops} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {levels.map((level, i) => <Pressable key={level.value} accessible={false} focusable tabIndex={0}
          onFocus={() => setFocused(i)} onBlur={() => setFocused(null)} onPress={() => onChange(level.value)}
          style={[styles.key, focused === i && { borderWidth: 1, borderColor: tint }]} />)}
      </View>
      <View collapsable={false} accessible={false} style={StyleSheet.absoluteFill}
        onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false}
        onResponderGrant={({ nativeEvent: touch }) => {
          const x = Math.max(0, Math.min(travel, touch.locationX - inset));
          const onThumb = selected && Math.abs(x - step * index) <= inset;
          // A press beside the thumb goes straight to the nearest stop; dragging from there moves on smoothly.
          const stop = onThumb ? index : Math.round(x / Math.max(1, step));
          drag.current = { id: touch.identifier, pageX: touch.pageX, origin: step * stop, index: stop, dragging: false };
          setFocused(null);
          setPreview(stop);
          if (!onThumb) settle(stop);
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
  particles: { position: "absolute", left: 0, top: 0, flexDirection: "row" },
  stops: { position: "absolute", left: 0, right: 0, height: thumbSize, justifyContent: "center" },
  dot: { position: "absolute", width: tickSize, height: tickSize, borderRadius: tickSize / 2, opacity: 0.58 },
  thumb: { position: "absolute", left: 0, width: thumbSize, height: thumbSize, borderRadius: inset, borderWidth: StyleSheet.hairlineWidth,
    shadowColor: "#141321", shadowOpacity: 0.2, shadowRadius: 2, shadowOffset: { width: 0, height: 1 }, elevation: 2 },
  keyboardStops: { ...StyleSheet.absoluteFill, flexDirection: "row" },
  key: { flex: 1, borderRadius: 8 },
});
