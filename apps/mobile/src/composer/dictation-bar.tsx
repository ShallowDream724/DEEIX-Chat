import { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import type { ComposerPalette } from "./composer-theme";
import { voiceHoldTint } from "./voice-hold-overlay";

export type ModelDictation = {
  active: boolean;
  listening: boolean;
  level: Animated.Value;
  disabled?: boolean;
  ending?: boolean;
  finishing?: boolean;
  onPrepare?: () => void;
  onPress: () => void;
};

const hintDuration = 3000;
const waveHeight = 28;
const barSpacing = 4;

export function DictationBar({ dictation, palette }: { dictation: ModelDictation; palette: ComposerPalette }) {
  const { listening, ending, level } = dictation;
  const [fullWave, setFullWave] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(true);
  useEffect(() => {
    let current = true;
    const update = (value: boolean) => { if (current) setReduceMotion(value); };
    void AccessibilityInfo.isReduceMotionEnabled().then(update, () => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", update);
    return () => { current = false; subscription.remove(); };
  }, []);
  useEffect(() => {
    if (!listening || ending) return;
    const timeout = setTimeout(() => setFullWave(true), hintDuration);
    return () => clearTimeout(timeout);
  }, [ending, listening]);

  const waveOnly = listening && !ending && fullWave;
  const disabled = Boolean(dictation.disabled || ending);
  const label = ending ? "正在转写" : listening ? "正在倾听，点此结束" : "正在启动录音，点此结束";
  const liveLevel = listening && !ending && !reduceMotion ? level : undefined;

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled, busy: !listening || ending }} disabled={disabled}
      onPress={(event) => { event.stopPropagation(); dictation.onPress(); }}
      style={({ pressed }) => [styles.touchArea, pressed && styles.pressed]}>
      <View pointerEvents="none" style={styles.track}>
        {waveOnly ? (
          <DictationWave palette={palette} level={liveLevel} />
        ) : (
          <>
            {!ending ? <DictationWave side="left" palette={palette} level={liveLevel} /> : null}
            <Text numberOfLines={1} maxFontSizeMultiplier={1.6}
              style={[styles.label, { color: ending ? palette.quiet : palette.ink }]}>{label}</Text>
            {!ending ? <DictationWave side="right" palette={palette} level={liveLevel} /> : null}
          </>
        )}
      </View>
    </Pressable>
  );
}

function DictationWave({ side, palette, level }: {
  side?: "left" | "right"; palette: ComposerPalette; level?: Animated.Value;
}) {
  const [width, setWidth] = useState(0);
  const groups = useMemo(() => {
    if (width < barSpacing) return [];
    const start = side === "right" ? 0.68 : 0;
    const span = side ? 0.32 : 1;
    const barCount = Math.floor(width / barSpacing);
    const groupCount = Math.min(7, Math.ceil(barCount / 15));
    const step = width / barCount;
    return Array.from({ length: groupCount }, (_, index) => {
      const first = Math.floor(index * barCount / groupCount);
      const last = Math.floor((index + 1) * barCount / groupCount);
      const groupWidth = (last - first) * step;
      const center = start + span * (first + last) / (2 * barCount);
      const path = Array.from({ length: last - first }, (_, offset) => {
        const progress = start + span * (first + offset + 0.5) / barCount;
        const envelope = Math.sin(progress * Math.PI) ** 0.55;
        const variation = 0.35 + 0.65 * Math.sin((first + offset) * 1.72 + start) ** 2;
        const halfHeight = 1.2 + 11 * envelope * variation;
        const x = (offset + 0.5) * step;
        return `M${x} ${waveHeight / 2 - halfHeight}v${2 * halfHeight}`;
      }).join("");
      const gradientStart = -first * step - start * width / span;
      const peak = 1 - Math.abs(center - 0.5) * 0.4;
      const scaleY = level?.interpolate({ inputRange: [0, 1], outputRange: [0.26, peak], extrapolate: "clamp" }) ?? 0.58;
      return { width: groupWidth, path, gradientStart, gradientEnd: gradientStart + width / span, scaleY };
    });
  }, [level, side, width]);
  const blue = voiceHoldTint("send", palette);
  const teal = voiceHoldTint("edit", palette);

  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.wave}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {groups.map((group, index) => {
        const gradientId = `dictation-wave-${side ?? "full"}-${index}`;
        return (
          <Animated.View key={index} style={{ transform: [{ scaleY: group.scaleY }] }}>
            <Svg width={group.width} height={waveHeight}>
              <Defs>
                <LinearGradient id={gradientId} x1={group.gradientStart} x2={group.gradientEnd} y1={0} y2={0} gradientUnits="userSpaceOnUse">
                  <Stop offset="0%" stopColor={teal} stopOpacity={0.38} />
                  <Stop offset="35%" stopColor={teal} />
                  <Stop offset="72%" stopColor={blue} />
                  <Stop offset="100%" stopColor={blue} stopOpacity={0.38} />
                </LinearGradient>
              </Defs>
              <Path d={group.path} fill="none" stroke={`url(#${gradientId})`} strokeWidth={1.8} strokeLinecap="round" />
            </Svg>
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  touchArea: { ...StyleSheet.absoluteFill, justifyContent: "center", alignItems: "center", paddingBottom: 4 },
  pressed: { opacity: 0.72 },
  track: { width: "84%", maxWidth: 488, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  label: { flexShrink: 1, fontSize: 12, fontWeight: "600", includeFontPadding: false },
  wave: { flex: 1, minWidth: 0, height: waveHeight, flexDirection: "row", direction: "ltr" },
});
