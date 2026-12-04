import { Moon, Sun } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import Svg, { ClipPath, Defs, G, Line, LinearGradient, Polygon, Rect, Stop, Text as SvgText } from "react-native-svg";
import { useMobileTheme } from "../theme/mobile-theme";
import { webPreviewPalette } from "../theme/web-preview-palette";
import { toastPositions } from "./controls";
import { useSettingsMessages } from "./messages";
import { SettingsField, SettingsFields, SettingsPreview, SettingsPreviewGrid, SettingsSection, colorOpacity } from "./settings-layout";

type Preset = keyof typeof webPreviewPalette;
const tone: Record<Preset, string> = {
  default: "warm", azure: "cool", cobalt: "cool", graphite: "neutral", lagoon: "cool", ink: "cool", ochre: "warm", sepia: "warm",
};
const modes = [
  { value: "light", icon: Sun },
  { value: "system", icon: null },
  { value: "dark", icon: Moon },
] as const;
const fontSizes = [
  { value: "small", scale: .88 },
  { value: "standard", scale: 1 },
  { value: "medium", scale: 1.12 },
  { value: "large", scale: 1.24 },
] as const;

function SystemModePreview({ label, light, dark }: {
  label: string; light: { textStrong: string }; dark: { background: string; textStrong: string };
}) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [labelWidth, setLabelWidth] = useState(0);
  const { width, height } = size;
  const left = (width - labelWidth - 24) / 2;
  const top = (height - 16) / 2;
  const lightPoints = `0,0 ${width * .72},0 ${width * .28},${height} 0,${height}`;
  const darkPoints = `${width * .72},0 ${width},0 ${width},${height} ${width * .28},${height}`;
  const content = (color: string, clip: string) => (
    <G clipPath={`url(#${clip})`}>
      <G x={left} y={top} stroke={color} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round">
        <Rect x={1.5} y={1.5} width={13} height={9} rx={1.25} fill="none" />
        <Line x1={8} y1={10.5} x2={8} y2={14} />
        <Line x1={5.5} y1={14} x2={10.5} y2={14} />
      </G>
      <SvgText x={left + 24} y={height / 2 + 5} fill={color} fontSize={14} fontWeight="500">{label}</SvgText>
    </G>
  );
  return (
    <View pointerEvents="none" accessible={false} style={StyleSheet.absoluteFill}
      onLayout={({ nativeEvent }) => setSize({ width: nativeEvent.layout.width, height: nativeEvent.layout.height })}>
      <Text accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={[styles.option, styles.hiddenLabel]}
        onLayout={({ nativeEvent }) => setLabelWidth(nativeEvent.layout.width)}>{label}</Text>
      {width > 0 && height > 0 && <Svg width={width} height={height}>
        <Defs>
          <ClipPath id="settings-system-light"><Polygon points={lightPoints} /></ClipPath>
          <ClipPath id="settings-system-dark"><Polygon points={darkPoints} /></ClipPath>
        </Defs>
        <Polygon points={darkPoints} fill={dark.background} />
        {labelWidth > 0 && content(light.textStrong, "settings-system-light")}
        {labelWidth > 0 && content(dark.textStrong, "settings-system-dark")}
      </Svg>}
    </View>
  );
}

export function GeneralAppearance({ fontSize, toastPosition, busy, onPreset, onFontSize, onToastPosition, presetError, state }: {
  fontSize: string;
  toastPosition: typeof toastPositions[number];
  busy: boolean;
  onPreset: (preset: Preset) => void;
  onFontSize: (value: string) => void;
  onToastPosition: (value: typeof toastPositions[number]) => void;
  presetError: React.ReactNode;
  state: React.ReactNode;
}) {
  const { colors, dark, preferences, updatePreferences } = useMobileTheme();
  const messages = useSettingsMessages();
  const text = messages.generalPage.appearance;
  const palette = webPreviewPalette[preferences.preset];
  return (
    <SettingsSection title={messages.appearance}>
      <SettingsFields>
        <SettingsField label={text.themePreset}>
          <SettingsPreviewGrid>
            {(Object.keys(tone) as Preset[]).map((preset) => {
              const sample = webPreviewPalette[preset][dark ? "dark" : "light"];
              const label = text.preset[preset];
              return (
                <SettingsPreview key={preset} label={label} selected={preferences.preset === preset} disabled={busy}
                  onPress={() => onPreset(preset)} style={{ backgroundColor: sample.background }}>
                  <View style={[styles.tone, { backgroundColor: sample.surface }]}>
                    <Text style={[styles.toneText, { color: sample.textStrong }]}>{tone[preset]}</Text>
                  </View>
                  <View pointerEvents="none" style={styles.presetFade}>
                    <Svg width="100%" height="100%">
                      <Defs>
                        <LinearGradient id="preset-fade" x1="0%" y1="100%" x2="0%" y2="0%">
                          <Stop offset="42%" stopColor={sample.background} />
                          <Stop offset="100%" stopColor={sample.background} stopOpacity={0} />
                        </LinearGradient>
                      </Defs>
                      <Rect width="100%" height="100%" fill="url(#preset-fade)" />
                    </Svg>
                  </View>
                  <View style={styles.swatches}>
                    {[sample.accent, sample.textStrong, sample.sidebar, sample.surface, sample.background].map((backgroundColor, index) => (
                      <View key={index} style={[styles.swatch, { backgroundColor, borderColor: sample.surfaceBorder }]} />
                    ))}
                  </View>
                  <Text numberOfLines={1} style={[styles.preset, { color: sample.textStrong }]}>{label.toLowerCase()}</Text>
                </SettingsPreview>
              );
            })}
          </SettingsPreviewGrid>
          {presetError}
        </SettingsField>
        <SettingsField label={text.colorMode}>
          <SettingsPreviewGrid>
            {modes.map(({ value, icon: Icon }) => {
              const sample = palette[value === "dark" ? "dark" : "light"];
              const label = text.theme[value];
              return (
                <SettingsPreview key={value} label={label} selected={preferences.mode === value} onPress={() => updatePreferences({ mode: value })}
                  style={{ backgroundColor: sample.background }}>
                  {value === "system" ? <SystemModePreview label={label} light={palette.light} dark={palette.dark} /> : Icon && (
                    <View style={styles.mode}>
                      <Icon size={16} color={sample.textStrong} />
                      <Text numberOfLines={1} style={[styles.option, { color: sample.textStrong }]}>{label}</Text>
                    </View>
                  )}
                </SettingsPreview>
              );
            })}
          </SettingsPreviewGrid>
        </SettingsField>
        <SettingsField label={text.fontSize}>
          <SettingsPreviewGrid>
            {fontSizes.map(({ value, scale }) => (
              <SettingsPreview key={value} label={text.fontSizeOption[value]} selected={fontSize === value} disabled={busy} onPress={() => onFontSize(value)}>
                <Text numberOfLines={1} style={[styles.option, { color: colorOpacity(colors.foreground, .9), fontSize: 16 * scale }]}>{text.fontSizeOption[value]} Aa</Text>
              </SettingsPreview>
            ))}
          </SettingsPreviewGrid>
        </SettingsField>
        <SettingsField label={text.toastPosition}>
          <SettingsPreviewGrid toast>
            {toastPositions.map((value) => {
              const selected = toastPosition === value;
              const edge = value.endsWith("left") ? { left: 10 } : value.endsWith("right") ? { right: 10 } : { alignSelf: "center" as const };
              return (
                <SettingsPreview key={value} label={text.toastPositionOption[value]} selected={selected} disabled={busy} onPress={() => onToastPosition(value)}>
                  <View style={[styles.toastIndicator, edge, value.startsWith("top") ? { top: 10 } : { bottom: 10 },
                    { backgroundColor: colorOpacity(selected ? colors.accent : colors.foreground, selected ? .7 : .25) }]} />
                  <Text numberOfLines={1} style={[styles.option, { color: colorOpacity(colors.foreground, .9) }]}>{text.toastPositionOption[value]}</Text>
                </SettingsPreview>
              );
            })}
          </SettingsPreviewGrid>
        </SettingsField>
      </SettingsFields>
      {state}
    </SettingsSection>
  );
}

const styles = StyleSheet.create({
  tone: { position: "absolute", top: 10, left: 10, borderRadius: 9, paddingHorizontal: 8, paddingVertical: 2 },
  toneText: { fontSize: 10, lineHeight: 10, fontWeight: "500", includeFontPadding: false },
  swatches: { position: "absolute", top: 10, right: 10, flexDirection: "row", gap: 6 },
  swatch: { height: 36, width: 10, borderWidth: StyleSheet.hairlineWidth, borderRadius: 5 },
  presetFade: { position: "absolute", bottom: 0, left: 0, right: 0, height: 56 },
  preset: { position: "absolute", bottom: 12, left: 12, right: 12, fontSize: 18, fontWeight: "600", lineHeight: 18, includeFontPadding: false },
  mode: { flexDirection: "row", alignItems: "center", gap: 8, maxWidth: "100%", marginHorizontal: 8 },
  option: { flexShrink: 1, fontSize: 14, fontWeight: "500", textAlign: "center" },
  hiddenLabel: { position: "absolute", opacity: 0 },
  toastIndicator: { position: "absolute", width: 36, height: 10, borderRadius: 3 },
});
