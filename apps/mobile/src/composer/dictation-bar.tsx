import { useEffect, useState } from "react";
import { AccessibilityInfo, Animated, Pressable, StyleSheet, Text, View } from "react-native";
import type { ComposerPalette } from "./composer-theme";
import { voiceHoldTint } from "./voice-hold-overlay";

export type ModelDictation = {
  active: boolean;
  listening: boolean;
  level: Animated.Value;
  disabled?: boolean;
  ending?: boolean;
  onPress: () => void;
};

const hintDuration = 3000;
const waveGroups = [
  [5, 8, 12, 7, 14, 9],
  [12, 17, 9, 13, 20, 11],
  [10, 15, 20, 12, 19, 16],
  [14, 19, 11, 17, 13, 10],
  [12, 7, 13, 9, 6, 5],
];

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
  const tint = voiceHoldTint("send", palette);
  const liveLevel = listening && !ending && !reduceMotion ? level : undefined;

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled, busy: !listening || ending }} disabled={disabled}
      onPress={(event) => { event.stopPropagation(); dictation.onPress(); }}
      style={({ pressed }) => [styles.touchArea, pressed && styles.pressed]}>
      <View pointerEvents="none" style={[styles.bar, { backgroundColor: palette.chip, borderColor: palette.line }]}>
        {waveOnly ? <Wave first={0} count={waveGroups.length} tint={tint} level={liveLevel} /> : <>
          {!ending ? <Wave first={0} count={2} tint={tint} level={liveLevel} /> : null}
          <Text numberOfLines={1} style={[styles.label, { color: ending ? palette.quiet : palette.ink }]}>{label}</Text>
          {!ending ? <Wave first={3} count={2} tint={tint} level={liveLevel} /> : null}
        </>}
      </View>
    </Pressable>
  );
}

function Wave({ first, count, tint, level }: { first: number; count: number; tint: string; level?: Animated.Value }) {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.wave}>
      {waveGroups.slice(first, first + count).map((bars, index) => {
        const peak = 1 - Math.abs(index + first - 2) * 0.12;
        const scaleY = level?.interpolate({ inputRange: [0, 1], outputRange: [0.4, peak], extrapolate: "clamp" }) ?? 0.56;
        return (
          <Animated.View key={index} style={[styles.group, { transform: [{ scaleY }] }]}>
            {bars.map((height, bar) => <View key={bar} style={[styles.waveMark, { backgroundColor: tint, height }]} />)}
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  touchArea: { ...StyleSheet.absoluteFill, justifyContent: "center", paddingHorizontal: 2, paddingBottom: 4 },
  pressed: { opacity: 0.72 },
  bar: { height: 30, borderWidth: 1, borderRadius: 16, paddingHorizontal: 9, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5 },
  label: { flexShrink: 1, fontSize: 12, fontWeight: "600", includeFontPadding: false },
  wave: { flex: 1, flexDirection: "row" },
  group: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "space-around" },
  waveMark: { width: 2, borderRadius: 1, opacity: 0.78 },
});
