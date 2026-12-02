import { CHAT_CONTENT_WIDTH_OPTIONS } from "@deeix/core";
import { StyleSheet, Text, View, type DimensionValue } from "react-native";
import { useMobileTheme } from "../theme/mobile-theme";
import { resolveChatDisplay } from "./display";
import { useSettingsMessages } from "./messages";
import { SettingsField, SettingsFields, SettingsPreview, SettingsPreviewGrid, colorOpacity } from "./settings-layout";

const widthScale = { compact: "58.33%", standard: "75%", wide: "91.67%" } satisfies Record<string, DimensionValue>;
const fonts = ["default", "songti", "heiti", "mono"] as const;
const weights = ["regular", "medium", "semibold", "bold"] as const;

export function ChatDisplayAppearance({ width, font, weight, disabled, appearanceBusy, onWidth, onFont, onWeight }: {
  width: string;
  font: string;
  weight: string;
  disabled: boolean;
  appearanceBusy: boolean;
  onWidth: (value: string) => void;
  onFont: (value: string) => void;
  onWeight: (value: string) => void;
}) {
  const { colors } = useMobileTheme();
  const text = useSettingsMessages().chatPage.display;
  const sampleColor = colorOpacity(colors.foreground, .9);
  return (
    <SettingsFields>
      <SettingsField label={text.widthTitle}>
        <SettingsPreviewGrid>
          {CHAT_CONTENT_WIDTH_OPTIONS.map((item) => {
            const label = text.width[item.value] + " - " + item.width + "px";
            return (
              <SettingsPreview key={item.value} label={label} selected={width === item.value} disabled={disabled} onPress={() => onWidth(item.value)} style={styles.widthCard}>
                <View style={[styles.widthSample, { width: widthScale[item.value], backgroundColor: colorOpacity(colors.foreground, .75) }]} />
                <Text numberOfLines={1} style={[styles.text, styles.widthLabel, { color: sampleColor }]}>{label}</Text>
              </SettingsPreview>
            );
          })}
        </SettingsPreviewGrid>
      </SettingsField>
      <SettingsField label={text.chatFont}>
        <SettingsPreviewGrid>
          {fonts.map((entry) => (
            <SettingsPreview key={entry} label={text.font[entry]} selected={font === entry} disabled={appearanceBusy} onPress={() => onFont(entry)}>
              <Text numberOfLines={1} style={[styles.text, { color: sampleColor,
                fontFamily: resolveChatDisplay(JSON.stringify({ chatFont: entry }), {}).fontFamily }]}>{text.font[entry]} Aa</Text>
            </SettingsPreview>
          ))}
        </SettingsPreviewGrid>
      </SettingsField>
      <SettingsField label={text.chatFontWeight}>
        <SettingsPreviewGrid>
          {weights.map((entry) => {
            const { fontFamily, fontWeight } = resolveChatDisplay(JSON.stringify({ chatFont: font, chatFontWeight: entry }), {});
            return (
              <SettingsPreview key={entry} label={text.fontWeight[entry]} selected={weight === entry} disabled={appearanceBusy} onPress={() => onWeight(entry)}>
                <Text numberOfLines={1} style={[styles.text, { color: sampleColor, fontFamily, fontWeight }]}>{text.fontWeight[entry]} Aa</Text>
              </SettingsPreview>
            );
          })}
        </SettingsPreviewGrid>
      </SettingsField>
    </SettingsFields>
  );
}

const styles = StyleSheet.create({
  widthCard: { paddingHorizontal: 8, gap: 8 },
  widthSample: { height: 8, borderRadius: 4 },
  text: { fontSize: 16, textAlign: "center", width: "100%", includeFontPadding: false },
  widthLabel: { fontSize: 14, fontWeight: "500" },
});
