import { Search, type LucideIcon } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useMobileTheme } from "../../theme/mobile-theme";

export function ResourcePageHeader({ title, leading, actions }: { title: string; leading?: ReactNode; actions: ReactNode }) {
  const { colors } = useMobileTheme();
  return <View style={styles.header}>
    <View style={styles.titleRow}>{leading}<Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{title}</Text></View>
    <View style={styles.actions}>{actions}</View>
  </View>;
}

export function ResourcePageAction({ label, icon: Icon, disabled, primary, onPress }: {
  label: string; icon?: LucideIcon; disabled?: boolean; primary?: boolean; onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const color = primary ? colors.background : colors.foreground;
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.action, {
      borderColor: primary ? colors.foreground : colors.border,
      backgroundColor: primary ? colors.foreground : pressed ? colors.bubble : colors.background,
      opacity: disabled ? .45 : primary && pressed ? .78 : 1,
    }]}>
    {Icon && <Icon accessible={false} size={16} color={color} strokeWidth={1.7} />}
    <Text style={[styles.actionText, { color }]}>{label}</Text>
  </Pressable>;
}

export function ResourceSearch({ label, value, onChange, onSubmit }: {
  label: string; value: string; onChange: (value: string) => void; onSubmit?: () => void;
}) {
  const { colors } = useMobileTheme();
  return <View style={[styles.search, { borderColor: colors.border }]}>
    <Search accessible={false} size={16} color={colors.subtle} strokeWidth={1.7} />
    <TextInput accessibilityLabel={label} placeholder={label} placeholderTextColor={colors.subtle} value={value} onChangeText={onChange}
      maxLength={200} autoCapitalize="none" returnKeyType="search" onSubmitEditing={onSubmit} style={[styles.searchInput, { color: colors.foreground }]} />
  </View>;
}

export function ResourceTabs<T extends string>({ label, value, items, onChange, disabled }: {
  label: string; value: T; items: readonly { value: T; label: string }[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  const { colors } = useMobileTheme();
  return <View accessibilityRole="tablist" accessibilityLabel={label} style={[styles.tabs, { backgroundColor: colors.bubble + "95" }]}>
    {items.map((item) => <Pressable key={item.value} accessibilityRole="tab" accessibilityState={{ selected: item.value === value, disabled }}
      disabled={disabled} onPress={() => onChange(item.value)}
      style={({ pressed }) => [styles.tab, item.value === value && { backgroundColor: colors.background }, pressed && styles.pressed]}>
      <Text style={[styles.actionText, { color: item.value === value ? colors.foreground : colors.subtle }]}>{item.label}</Text>
    </Pressable>)}
  </View>;
}

const styles = StyleSheet.create({
  header: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  titleRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 4 },
  title: { fontSize: 21, fontWeight: "600", lineHeight: 29, flexShrink: 1, minWidth: 0 },
  actions: { flexDirection: "row", alignItems: "center", gap: 6 },
  action: {
    minHeight: 36, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderWidth: 1, borderRadius: 7,
    paddingHorizontal: 10, paddingVertical: 5,
  },
  actionText: { fontSize: 13, fontWeight: "500" },
  search: { minHeight: 38, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, borderWidth: 1, borderRadius: 10 },
  searchInput: { flex: 1, minWidth: 0, fontSize: 14, paddingVertical: 7 },
  tabs: { flexDirection: "row", flexWrap: "wrap", alignSelf: "flex-start", borderRadius: 8, gap: 2, padding: 3 },
  tab: { minHeight: 32, alignItems: "center", justifyContent: "center", borderRadius: 6, paddingHorizontal: 11, paddingVertical: 4 },
  pressed: { opacity: .65 },
});
