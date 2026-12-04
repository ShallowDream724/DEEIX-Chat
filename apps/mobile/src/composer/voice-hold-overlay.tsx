import { Pencil, X } from "lucide-react-native";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { Defs, LinearGradient, RadialGradient, Rect, Stop } from "react-native-svg";
import type { ComposerPalette } from "./composer-theme";

export type VoiceHoldAction = "send" | "cancel" | "edit";

const upwardCancelDistance = 56;
const swipeDistance = 52;
const swipeReturnDistance = 40;
const tapSlop = 12;
const holdDelay = 250;
const textInset = 2;
const glowRise = 94;

type Touch = GestureResponderEvent["nativeEvent"];
type VoiceHold = {
  x: number; y: number; timestamp: number; identifier: Touch["identifier"]; began: boolean; tapEligible: boolean; action: VoiceHoldAction;
};

function releaseAction(frame: VoiceHold, touch: Touch): VoiceHoldAction {
  const dx = touch.pageX - frame.x;
  const dy = touch.pageY - frame.y;
  const horizontal = Math.abs(dx);
  const side = dx < 0 ? "cancel" : "edit";
  const threshold = frame.action === side ? swipeReturnDistance : swipeDistance;
  if (horizontal >= Math.max(threshold, -dy * 0.55) && dy <= horizontal * 0.5) return side;
  return dy <= -upwardCancelDistance ? "cancel" : "send";
}

function withinTapSlop(frame: VoiceHold, touch: Touch) {
  return Math.max(Math.abs(touch.pageX - frame.x), Math.abs(touch.pageY - frame.y)) <= tapSlop;
}

const recordingActions = [
  { name: "activate", label: "结束录音并发送" },
  { name: "cancelRecording", label: "取消录音" },
  { name: "editRecording", label: "结束录音并编辑转写" },
];

export function VoiceSurface({ label, color, disabled, held, handlesTouch, accessible, showLabel = accessible, centerInset, onTap, onStart, onEnd, onActionChange }: {
  label: string; color: string; disabled: boolean; held: boolean; handlesTouch: boolean; accessible: boolean; showLabel?: boolean; centerInset?: number;
  onTap?: () => void; onStart: () => boolean; onEnd: (action: VoiceHoldAction) => void; onActionChange: (action: VoiceHoldAction) => void;
}) {
  const track = useRef<VoiceHold | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const enabled = handlesTouch && !disabled;
  const latest = useRef({ onStart, onEnd, enabled });
  latest.current = { onStart, onEnd, enabled };

  function clearTrack() {
    if (timeout.current !== null) clearTimeout(timeout.current);
    timeout.current = null;
    const frame = track.current;
    track.current = null;
    return frame;
  }

  useLayoutEffect(() => () => { clearTrack(); }, []);
  useLayoutEffect(() => {
    if (!enabled) {
      clearTrack();
      if (held) latest.current.onEnd("cancel");
    } else if (!held && track.current?.began) clearTrack();
  }, [enabled, held]);

  function finish(touch?: Touch) {
    const frame = clearTrack();
    if (!frame) return;
    if (!touch || touch.identifier !== frame.identifier || touch.touches.length || !latest.current.enabled) {
      if (frame.began) onEnd("cancel");
    } else if (frame.began) {
      const releasedBeforeHold = onTap && touch.timestamp - frame.timestamp < holdDelay;
      onEnd(releasedBeforeHold ? "cancel" : releaseAction(frame, touch));
      if (releasedBeforeHold && withinTapSlop(frame, touch)) onTap();
    } else if (frame.tapEligible && withinTapSlop(frame, touch)) onTap?.();
  }

  return (
    <View accessible={accessible} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      accessibilityElementsHidden={!accessible} importantForAccessibility={accessible ? "yes" : "no-hide-descendants"}
      accessibilityHint={held ? "可发送、取消或编辑转写" : onTap ? "轻点输入，长按开始录音" : "按住开始录音"}
      accessibilityActions={held ? recordingActions
        : [{ name: "activate" }, { name: "longpress", label: "开始录音" }]}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (!accessible || !enabled) return;
        if (held) {
          if (actionName === "activate" || actionName === "cancelRecording" || actionName === "editRecording") {
            clearTrack();
            onEnd(actionName === "activate" ? "send" : actionName === "cancelRecording" ? "cancel" : "edit");
          }
        } else if (actionName === "activate" || actionName === "longpress") {
          clearTrack();
          if (actionName === "activate" && onTap) onTap();
          else onStart();
        }
      }}
      pointerEvents={handlesTouch ? "auto" : "none"} onStartShouldSetResponder={() => enabled}
      onResponderGrant={({ nativeEvent: { pageX, pageY, timestamp, identifier, touches } }) => {
        if (!latest.current.enabled || held || touches.length !== 1) return;
        const frame: VoiceHold = { x: pageX, y: pageY, timestamp, identifier, began: false, tapEligible: true, action: "send" };
        track.current = frame;
        const start = () => {
          timeout.current = null;
          if (track.current !== frame || !frame.tapEligible || !latest.current.enabled) return;
          frame.tapEligible = false;
          frame.began = latest.current.onStart();
        };
        if (onTap) timeout.current = setTimeout(start, holdDelay);
        else start();
      }}
      onResponderStart={({ nativeEvent }) => { if (nativeEvent.touches.length > 1) finish(); }}
      onResponderMove={({ nativeEvent }) => {
        const frame = track.current;
        if (!frame) return;
        if (!latest.current.enabled || nativeEvent.identifier !== frame.identifier || nativeEvent.touches.length !== 1) {
          finish();
        } else if (!frame.began) {
          if (!withinTapSlop(frame, nativeEvent)) frame.tapEligible = false;
        } else {
          const action = releaseAction(frame, nativeEvent);
          if (action === frame.action) return;
          frame.action = action;
          onActionChange(action);
        }
      }}
      onResponderRelease={({ nativeEvent }) => finish(nativeEvent)} onResponderTerminate={() => finish()} onTouchCancel={() => finish()}
      onResponderTerminationRequest={() => !track.current?.began}
      style={[styles.surface, centerInset === undefined ? undefined : [styles.centered, { paddingStart: textInset + centerInset }]]}>
      {showLabel ? <Text pointerEvents="none" numberOfLines={1} style={[styles.label, !onTap && styles.bold, { color }]}>{label}</Text> : null}
    </View>
  );
}

const barGroups = [8, 8, 10, 8, 8];
const bars = Array.from({ length: 42 }, (_, index) => {
  const envelope = Math.sin(Math.PI * index / 41) ** 0.7;
  const variation = 0.5 + 0.5 * Math.sin(index * 2.17) ** 2;
  return { height: 4 + envelope * variation * 17, opacity: 0.3 + 0.7 * envelope };
});

const holdHints = [
  { action: "cancel", label: "左滑取消", Icon: X },
  { action: "edit", label: "右滑编辑", Icon: Pencil },
] as const;

const glowCenter = {
  send: { light: "#8bcaff", dark: "#b8e4ff" },
  cancel: { light: "#ec8a90", dark: "#ffc2bb" },
  edit: { light: "#62dec3", dark: "#a8fbe8" },
};

export function voiceHoldTint(action: VoiceHoldAction, palette: ComposerPalette) {
  if (action === "cancel") return palette.cancel;
  if (action === "edit") return palette.dark ? "#5be5c8" : "#00776a";
  return palette.dark ? "#76baff" : "#1665cb";
}

export function VoiceHoldOverlay({ action, tint, label, palette, holding, live, hasLevel, level, transcript }: {
  action: VoiceHoldAction; tint: string; label: string; palette: ComposerPalette; holding: boolean; live: boolean;
  hasLevel: boolean; level: Animated.Value; transcript?: string;
}) {
  const [pulse] = useState(() => new Animated.Value(0));
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let current = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (current) setReduceMotion(value); });
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => { current = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    if (!holding || !live || hasLevel || reduceMotion) return;
    const move = (toValue: number) => Animated.timing(pulse, { toValue, duration: 540, easing: Easing.inOut(Easing.sin), useNativeDriver: true, isInteraction: false });
    const loop = Animated.loop(Animated.sequence([move(1), move(0)]));
    loop.start();
    return () => { loop.stop(); pulse.setValue(0); };
  }, [hasLevel, holding, live, pulse, reduceMotion]);
  const center = glowCenter[action][palette.dark ? "dark" : "light"];
  return (
    <View pointerEvents="none" style={[styles.overlay, holding && styles.raised]}>
      {holding ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
          <View style={[StyleSheet.absoluteFill, { backgroundColor: palette.background }]} />
          <View style={styles.backdropFade}>
            <Svg width="100%" height="100%">
              <Defs>
                <LinearGradient id="voice-hold-backdrop" x1="0%" y1="0%" x2="0%" y2="100%">
                  <Stop offset="0%" stopColor={palette.background} stopOpacity={0} />
                  <Stop offset="45%" stopColor={palette.background} stopOpacity={0.7} />
                  <Stop offset="82%" stopColor={palette.background} />
                </LinearGradient>
              </Defs>
              <Rect width="100%" height="100%" fill="url(#voice-hold-backdrop)" />
            </Svg>
          </View>
          <View style={styles.glow}>
            <Svg width="100%" height="100%">
              <Defs>
                <RadialGradient id="voice-hold-arc" cx="50%" cy="102%" r="74%" rx="63%" ry="104%">
                  <Stop offset="0%" stopColor={tint} />
                  <Stop offset="26%" stopColor={tint} stopOpacity={0.89} />
                  <Stop offset="54%" stopColor={tint} stopOpacity={palette.dark ? 0.55 : 0.47} />
                  <Stop offset="77%" stopColor={tint} stopOpacity={0.16} />
                  <Stop offset="100%" stopColor={tint} stopOpacity={0} />
                </RadialGradient>
                <RadialGradient id="voice-hold-center" cx="50%" cy="106%" r="51%" rx="46%" ry="74%">
                  <Stop offset="0%" stopColor={center} stopOpacity={0.98} />
                  <Stop offset="44%" stopColor={center} stopOpacity={0.54} />
                  <Stop offset="100%" stopColor={center} stopOpacity={0} />
                </RadialGradient>
              </Defs>
              <Rect width="100%" height="100%" fill="url(#voice-hold-arc)" />
              <Rect width="100%" height="100%" fill="url(#voice-hold-center)" />
            </Svg>
          </View>
          <View style={styles.bars}>
            {barGroups.map((length, group) => {
              const start = barGroups.slice(0, group).reduce((sum, count) => sum + count, 0);
              const scaleY = !live || reduceMotion ? 0.52 : hasLevel
                ? level.interpolate({ inputRange: [0, 1], outputRange: [0.38, 1 - Math.abs(group - 2) * 0.08] })
                : pulse.interpolate({ inputRange: [0, 1], outputRange: group % 2 ? [0.72, 0.51] : [0.51, 0.72] });
              return <Animated.View key={group} style={[styles.barGroup, { flex: length, transform: [{ scaleY }] }]}>
                {bars.slice(start, start + length).map((bar, index) => <View key={index} style={[styles.bar, bar]} />)}
              </Animated.View>;
            })}
          </View>
        </View>
      ) : null}
      <View style={[styles.feedback, !holding && styles.processingFeedback]}>
        {transcript ? (
          <View style={[styles.preview, { backgroundColor: palette.surface }]}>
            <Text ellipsizeMode="head" numberOfLines={1} style={[styles.transcript, { color: palette.ink }]}>{transcript}</Text>
          </View>
        ) : null}
        {holding ? (
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.actions}>
            <View style={styles.hints}>
              {holdHints.map(({ action: side, label: hint, Icon }) => {
                const selected = action === side;
                const color = selected ? tint : palette.quiet;
                return <View key={side} style={[styles.hint, side === "edit" && styles.rightHint]}>
                  <Icon size={14} color={color} strokeWidth={selected ? 2.3 : 1.8} />
                  <Text numberOfLines={1} maxFontSizeMultiplier={1.5} style={[styles.hintText, selected && styles.selectedHint, { color }]}>{hint}</Text>
                </View>;
              })}
            </View>
            <Text numberOfLines={1} maxFontSizeMultiplier={1.5} style={[styles.prompt, { color: palette.ink }]}>{label}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  surface: { ...StyleSheet.absoluteFill, flexDirection: "row", alignItems: "center", paddingStart: textInset, paddingEnd: textInset },
  centered: { justifyContent: "center" },
  label: { flexShrink: 1, fontSize: 15, lineHeight: 22, includeFontPadding: false },
  bold: { fontWeight: "600", fontSize: 14 },
  overlay: { ...StyleSheet.absoluteFill, zIndex: 5 },
  raised: { elevation: 3 },
  backdropFade: { position: "absolute", left: 0, right: 0, top: -glowRise, height: glowRise },
  glow: { position: "absolute", left: 0, right: 0, top: -glowRise, bottom: 0 },
  feedback: { position: "absolute", left: 24, right: 24, bottom: "100%", paddingBottom: 6, alignItems: "center", gap: 10 },
  processingFeedback: { bottom: 58, paddingBottom: 0 },
  actions: { alignSelf: "stretch", gap: 8 },
  hints: { flexDirection: "row", direction: "ltr", paddingHorizontal: 2, gap: 12 },
  hint: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 4 },
  rightHint: { justifyContent: "flex-end" },
  hintText: { flexShrink: 1, fontSize: 12, fontWeight: "500", includeFontPadding: false },
  selectedHint: { fontWeight: "700" },
  preview: { maxWidth: "100%", borderRadius: 7, paddingHorizontal: 9, paddingVertical: 5 },
  transcript: { fontSize: 15 },
  prompt: { fontSize: 14, fontWeight: "600", textAlign: "center" },
  bars: { position: "absolute", bottom: 28, alignSelf: "center", width: "69%", height: 24, flexDirection: "row", alignItems: "center" },
  barGroup: { flexDirection: "row", alignItems: "center", justifyContent: "space-around", height: "100%" },
  bar: { width: 2, borderRadius: 1, backgroundColor: "#fff" },
});
