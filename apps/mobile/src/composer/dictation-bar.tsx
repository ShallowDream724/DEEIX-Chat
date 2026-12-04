import { useEffect, useMemo, useState } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native";
import type { VoiceMeter } from "../media/voice-meter";
import type { ComposerPalette } from "./composer-theme";
import { voiceHoldTint } from "./voice-hold-overlay";
import { useVoiceBands, VoiceWave } from "./voice-wave";

export type ModelDictation = {
  active: boolean;
  listening: boolean;
  meter: VoiceMeter;
  disabled?: boolean;
  ending?: boolean;
  finishing?: boolean;
  onPrepare?: () => void;
  onPress: () => void;
};

const hintDuration = 3000;
const leftSpan = [0, 0.32] as const;
const rightSpan = [0.68, 1] as const;

export function DictationBar({ dictation, palette }: { dictation: ModelDictation; palette: ComposerPalette }) {
  const { listening, ending, meter } = dictation;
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

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label}
      accessibilityState={{ disabled, busy: !listening || ending }} disabled={disabled}
      onPress={(event) => { event.stopPropagation(); dictation.onPress(); }}
      style={({ pressed }) => [styles.touchArea, pressed && styles.pressed]}>
      <DictationTrack meter={listening && !ending && !reduceMotion ? meter : undefined} waveOnly={waveOnly}
        ending={Boolean(ending)} label={label} palette={palette} />
    </Pressable>
  );
}

// The label and both wave halves re-render together on each animation frame, so keep them out of the Pressable.
function DictationTrack({ meter, waveOnly, ending, label, palette }: {
  meter?: VoiceMeter; waveOnly: boolean; ending: boolean; label: string; palette: ComposerPalette;
}) {
  const bands = useVoiceBands(meter);
  const blue = voiceHoldTint("send", palette);
  const teal = voiceHoldTint("edit", palette);
  const stops = useMemo(() => [
    { offset: "0%", color: teal, opacity: 0.38 },
    { offset: "35%", color: teal },
    { offset: "72%", color: blue },
    { offset: "100%", color: blue, opacity: 0.38 },
  ], [blue, teal]);
  const wave = { bands, stops, spacing: 4, height: 28, strokeWidth: 1.8, style: styles.wave };
  return (
    <View pointerEvents="none" style={styles.track}>
      {waveOnly ? <VoiceWave id="dictation-wave" {...wave} /> : (
        <>
          {!ending ? <VoiceWave id="dictation-wave-left" span={leftSpan} {...wave} /> : null}
          <Text numberOfLines={1} maxFontSizeMultiplier={1.6}
            style={[styles.label, { color: ending ? palette.quiet : palette.ink }]}>{label}</Text>
          {!ending ? <VoiceWave id="dictation-wave-right" span={rightSpan} {...wave} /> : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  touchArea: { ...StyleSheet.absoluteFill, justifyContent: "center", alignItems: "center", paddingBottom: 4 },
  pressed: { opacity: 0.72 },
  track: { width: "84%", maxWidth: 488, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  label: { flexShrink: 1, fontSize: 12, fontWeight: "600", includeFontPadding: false },
  wave: { flex: 1, minWidth: 0, direction: "ltr" },
});
