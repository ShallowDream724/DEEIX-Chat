import { useEffect, useState } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Defs, LinearGradient, Path, Stop } from "react-native-svg";
import { VOICE_BANDS } from "../media/pcm";
import { voiceBarHeights, type VoiceMeter } from "../media/voice-meter";

const attackMs = 35;
const releaseMs = 160;

export type WaveStop = { offset: string; color: string; opacity?: number };

// One animation loop per meter: bands rise quickly with each syllable and fall back smoothly.
export function useVoiceBands(meter: VoiceMeter | undefined) {
  const [bands, setBands] = useState<Float32Array | null>(null);
  useEffect(() => {
    setBands(null);
    if (!meter) return;
    const smooth = new Float32Array(VOICE_BANDS);
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      const target = meter.read(now);
      const elapsed = last ? Math.min(now - last, 100) : 16;
      last = now;
      let moved = 0;
      for (let band = 0; band < smooth.length; band++) {
        const delta = target[band] - smooth[band];
        const step = delta * (1 - Math.exp(-elapsed / (delta > 0 ? attackMs : releaseMs)));
        smooth[band] += step;
        moved = Math.max(moved, Math.abs(step));
      }
      if (moved > 0.003) setBands(smooth.slice());
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [meter]);
  return bands;
}

export function VoiceWave({ id, bands, span = [0, 1], spacing, height, strokeWidth, stops, style }: {
  id: string; bands: Float32Array | null; span?: readonly [number, number]; spacing: number; height: number;
  strokeWidth: number; stops: readonly WaveStop[]; style?: StyleProp<ViewStyle>;
}) {
  const [width, setWidth] = useState(0);
  const count = Math.floor(width / spacing);
  const step = count ? width / count : 0;
  const reach = height - strokeWidth;
  const path = voiceBarHeights(bands, count, span).map((value, index) =>
    `M${((index + 0.5) * step).toFixed(1)} ${((height - reach * value) / 2).toFixed(1)}v${(reach * value).toFixed(1)}`).join("");
  const full = width / (span[1] - span[0]);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[{ height }, style]}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {count ? (
        <Svg width={width} height={height}>
          <Defs>
            <LinearGradient id={id} x1={-span[0] * full} x2={(1 - span[0]) * full} y1={0} y2={0} gradientUnits="userSpaceOnUse">
              {stops.map((stop) => <Stop key={stop.offset} offset={stop.offset} stopColor={stop.color} stopOpacity={stop.opacity ?? 1} />)}
            </LinearGradient>
          </Defs>
          <Path d={path} fill="none" stroke={`url(#${id})`} strokeWidth={strokeWidth} strokeLinecap="round" />
        </Svg>
      ) : null}
    </View>
  );
}

export function LiveVoiceWave({ meter, ...wave }: Omit<Parameters<typeof VoiceWave>[0], "bands"> & { meter?: VoiceMeter }) {
  return <VoiceWave {...wave} bands={useVoiceBands(meter)} />;
}
