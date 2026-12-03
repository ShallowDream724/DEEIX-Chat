import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import type { ComposerPalette } from "./composer-theme";

const cancelDistance = 56;
const holdDelay = 250;
const textInset = 2;

export function VoiceSurface({ label, color, disabled, held, handlesTouch, accessible, centerInset, onTap, onStart, onEnd, onCancelChange }: {
  label: string; color: string; disabled: boolean; held: boolean; handlesTouch: boolean; accessible: boolean; centerInset?: number;
  onTap?: () => void; onStart: () => boolean; onEnd: (cancel: boolean) => void; onCancelChange: (canceled: boolean) => void;
}) {
  const track = useRef<{ x: number; y: number; identifier: string; began: boolean; canceled: boolean; moved: boolean } | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ onStart, disabled });
  latest.current = { onStart, disabled };
  useEffect(() => () => { if (timeout.current) clearTimeout(timeout.current); }, []);

  function finish(terminated: boolean, event?: GestureResponderEvent) {
    if (timeout.current) clearTimeout(timeout.current);
    timeout.current = null;
    const frame = track.current;
    track.current = null;
    if (!frame) return;
    const touch = event?.nativeEvent;
    const canceled = terminated || touch?.identifier !== frame.identifier || (touch.pageY - frame.y <= -cancelDistance);
    if (frame.began) onEnd(canceled);
    else if (!canceled && !frame.moved && !disabled) onTap?.();
  }

  return (
    <View accessible={accessible} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      accessibilityElementsHidden={!accessible} importantForAccessibility={accessible ? "yes" : "no-hide-descendants"}
      accessibilityHint={held ? "可发送语音或取消录音" : onTap ? "轻点输入，长按开始录音" : "按住开始录音"}
      accessibilityActions={held ? [{ name: "activate", label: "结束录音并发送" }, { name: "cancelRecording", label: "取消录音" }]
        : [{ name: "activate" }, { name: "longpress", label: "开始录音" }]}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (disabled) return;
        if (held) {
          if (actionName === "activate" || actionName === "cancelRecording") onEnd(actionName === "cancelRecording");
        } else if (actionName === "activate" && onTap) onTap();
        else if (actionName === "activate" || actionName === "longpress") onStart();
      }}
      pointerEvents={handlesTouch ? "auto" : "none"} onStartShouldSetResponder={() => !disabled}
      onResponderGrant={({ nativeEvent: { pageX, pageY, identifier, touches } }) => {
        if (held || touches.length !== 1) return;
        const frame = { x: pageX, y: pageY, identifier, began: false, canceled: false, moved: false };
        track.current = frame;
        const start = () => {
          timeout.current = null;
          if (track.current !== frame || frame.moved || latest.current.disabled) return;
          frame.began = latest.current.onStart();
        };
        if (onTap) timeout.current = setTimeout(start, holdDelay);
        else start();
      }}
      onTouchStart={(event) => { if (event.nativeEvent.touches.length > 1) finish(true); }}
      onResponderMove={({ nativeEvent: { pageX, pageY, identifier } }) => {
        const frame = track.current;
        if (!frame || frame.identifier !== identifier) return;
        const vertical = pageY - frame.y;
        if (!frame.began && Math.max(Math.abs(vertical), Math.abs(pageX - frame.x)) > 12) frame.moved = true;
        const canceled = vertical <= -cancelDistance;
        if (frame.began && canceled !== frame.canceled) {
          frame.canceled = canceled;
          onCancelChange(canceled);
        }
      }}
      onResponderRelease={(event) => finish(false, event)} onResponderTerminate={() => finish(true)}
      onResponderTerminationRequest={() => !track.current?.began}
      style={[styles.surface, centerInset === undefined ? undefined : [styles.centered, { paddingStart: textInset + centerInset }]]}>
      {accessible ? <Text pointerEvents="none" numberOfLines={1} style={[styles.label, !onTap && styles.bold, { color }]}>{label}</Text> : null}
    </View>
  );
}

const barGroups = [8, 8, 10, 8, 8];
const bars = Array.from({ length: 42 }, (_, index) => {
  const envelope = Math.sin(Math.PI * index / 41) ** 0.7;
  const variation = 0.5 + 0.5 * Math.sin(index * 2.17) ** 2;
  return { height: 4 + envelope * variation * 17, opacity: 0.3 + 0.7 * envelope };
});

export function VoiceHoldOverlay({ tint, label, palette, holding, live, hasLevel, level, transcript }: {
  tint: string; label: string; palette: ComposerPalette; holding: boolean; live: boolean;
  hasLevel: boolean; level: Animated.Value; transcript?: string;
}) {
  const [pulse] = useState(() => new Animated.Value(0));
  const [reduceMotion, setReduceMotion] = useState(false);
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
  return (
    <View pointerEvents="none" style={styles.overlay}>
      {holding ? (
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
          <Svg width="100%" height="100%">
            <Defs>
              <RadialGradient id="voice-hold-arc" cx="50%" cy="108%" rx="81%" ry="106%">
                <Stop offset="0%" stopColor={tint} />
                <Stop offset="36%" stopColor={tint} stopOpacity={0.92} />
                <Stop offset="62%" stopColor={tint} stopOpacity={0.5} />
                <Stop offset="82%" stopColor={tint} stopOpacity={0.12} />
                <Stop offset="100%" stopColor={tint} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#voice-hold-arc)" />
          </Svg>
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
      <View style={[styles.cue, !holding && styles.processingCue]}>
        {transcript ? <View style={[styles.preview, { backgroundColor: palette.surface }]}>
          <Text ellipsizeMode="head" numberOfLines={1} style={[styles.transcript, { color: palette.ink }]}>{transcript}</Text>
        </View> : null}
        {holding ? <Text accessibilityElementsHidden importantForAccessibility="no" style={[styles.prompt, { color: palette.ink }]}>{label}</Text> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  surface: { ...StyleSheet.absoluteFill, flexDirection: "row", alignItems: "center", paddingStart: textInset, paddingEnd: textInset },
  centered: { justifyContent: "center" },
  label: { flexShrink: 1, fontSize: 15, includeFontPadding: false },
  bold: { fontWeight: "600", fontSize: 14 },
  overlay: { position: "absolute", left: 0, right: 0, bottom: 0, height: 152, zIndex: 5 },
  cue: { position: "absolute", bottom: 82, left: 24, right: 24, alignItems: "center", gap: 8 },
  processingCue: { bottom: 58 },
  preview: { maxWidth: "100%", borderRadius: 7, paddingHorizontal: 9, paddingVertical: 5 },
  transcript: { fontSize: 15 },
  prompt: { fontSize: 14, fontWeight: "600", textAlign: "center" },
  bars: { position: "absolute", bottom: 28, alignSelf: "center", width: "69%", height: 24, flexDirection: "row", alignItems: "center" },
  barGroup: { flexDirection: "row", alignItems: "center", justifyContent: "space-around", height: "100%" },
  bar: { width: 2, borderRadius: 1, backgroundColor: "#fff" },
});
