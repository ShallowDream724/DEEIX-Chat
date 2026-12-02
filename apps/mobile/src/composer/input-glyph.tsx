import Svg, { Circle, Path } from "react-native-svg";

type Glyph = "camera" | "voice" | "keyboard";

export function InputGlyph({ kind, color, size = 28 }: { kind: Glyph; color: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 28 28" fill="none">
      {kind === "camera" ? <>
        <Path d="M10.2 4.9c.6-1.1 1.4-1.6 2.7-1.6h2.2c1.3 0 2.2.5 2.8 1.6l.7 1.2c.4.7.8.9 1.8 1l.9.1c2 .3 3 1.6 3.4 3.5.5 2.9.6 6 .1 9.1-.4 2.5-1.7 3.8-4.3 4.3-4 .7-9 .7-13 0-2.6-.5-3.9-1.8-4.3-4.3-.5-3.1-.4-6.2.1-9.1.4-1.9 1.4-3.2 3.4-3.5l.9-.1c1-.1 1.4-.3 1.8-1z"
          stroke={color} strokeWidth={2.05} strokeLinejoin="round" />
        <Circle cx={14} cy={15.4} r={4.1} stroke={color} strokeWidth={2.1} />
      </> : <>
        <Circle cx={14} cy={14} r={11.35} stroke={color} strokeWidth={2.05} />
        {kind === "voice" ? <>
          <Circle cx={9.6} cy={14} r={1.05} fill={color} />
          <Path d="M12.4 11.4a4.1 4.1 0 0 1 0 5.2m2.8-8a8.1 8.1 0 0 1 0 10.8M18.1 6a12.2 12.2 0 0 1 0 16"
            stroke={color} strokeWidth={1.65} strokeLinecap="round" />
        </> : <>
          <Path d="M9.8 10.1h.01m4.19 0h.01m4.19 0h.01M9.8 14h.01m4.19 0h.01m4.19 0h.01"
            stroke={color} strokeWidth={2.45} strokeLinecap="round" />
          <Path d="M10.8 18.4h6.4" stroke={color} strokeWidth={2.1} strokeLinecap="round" />
        </>}
      </>}
    </Svg>
  );
}
