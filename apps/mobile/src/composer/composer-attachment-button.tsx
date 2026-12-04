import { CirclePlus } from "lucide-react-native";
import { Pressable, StyleSheet } from "react-native";

export function ComposerAttachmentButton({ color, expanded, disabled, onPress }: {
  color: string;
  expanded: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={expanded ? "关闭附件面板" : "添加附件"}
      accessibilityState={{ disabled, expanded }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, disabled && styles.disabled, pressed && styles.pressed]}>
      <CirclePlus size={28} strokeWidth={2.05} color={color} style={expanded ? styles.rotated : undefined} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 40, height: 44, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  rotated: { transform: [{ rotate: "45deg" }] },
  disabled: { opacity: 0.4 },
  pressed: { opacity: 0.62 },
});
