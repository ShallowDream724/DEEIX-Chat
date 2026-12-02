import type { LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useMobileTheme } from '../theme/mobile-theme';

export function BillingText({ children, muted, strong }: { children: ReactNode; muted?: boolean; strong?: boolean }) {
  const { colors } = useMobileTheme();
  return <Text style={[styles.text, { color: muted ? colors.subtle : colors.foreground }, strong && styles.strong]}>{children}</Text>;
}

export function BillingHeading({ children }: { children: ReactNode }) {
  const { colors } = useMobileTheme();
  return <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground }]}>{children}</Text>;
}

export function BillingDivider() {
  const { colors } = useMobileTheme();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />;
}

export function BillingAction({ label, icon: Icon, disabled, primary, onPress }: {
  label: string; icon?: LucideIcon; disabled?: boolean; primary?: boolean; onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const color = primary ? colors.background : colors.foreground;
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.action, {
      backgroundColor: primary ? colors.foreground : pressed ? colors.bubble : colors.background,
      borderColor: primary ? colors.foreground : colors.border,
      opacity: disabled ? .45 : pressed && primary ? .75 : 1,
    }]}>
    {Icon && <Icon accessible={false} size={15} strokeWidth={1.7} color={color} />}
    <Text style={[styles.text, styles.strong, { color }]}>{label}</Text>
  </Pressable>;
}

export function BillingSegments<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  const { colors } = useMobileTheme();
  return <View accessibilityRole="tablist" accessibilityLabel={label} style={[styles.segments, { backgroundColor: colors.bubble }]}>
    {options.map((option) => <Pressable key={option.value} accessibilityRole="tab" accessibilityState={{ selected: option.value === value }}
      onPress={() => onChange(option.value)} style={({ pressed }) => [
        styles.segment, { backgroundColor: option.value === value ? colors.background : 'transparent', opacity: pressed ? .65 : 1 },
      ]}>
      <BillingText strong muted={option.value !== value}>{option.label}</BillingText>
    </Pressable>)}
  </View>;
}

export function BillingMetricTiles({ items, wide = false }: {
  items: readonly { label: string; value: string; icon?: LucideIcon }[]; wide?: boolean;
}) {
  const { colors } = useMobileTheme();
  const rows = wide ? [items] : [items.slice(0, 2), items.slice(2)].filter((row) => row.length > 0);
  return <View style={{ gap: 8 }}>
    {rows.map((row, index) => <View key={index} style={styles.metricRow}>
      {row.map(({ label, value, icon: Icon }) => <View key={label} style={[styles.metric, { backgroundColor: colors.bubble + '65' }]}>
        <View style={styles.metricLabel}>
          {Icon && <Icon accessible={false} size={15} strokeWidth={1.7} color={colors.subtle} />}
          <View style={{ flex: 1 }}><BillingText muted>{label}</BillingText></View>
        </View>
        <Text style={[styles.metricValue, { color: colors.foreground }]}>{value}</Text>
      </View>)}
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  text: { fontSize: 12, lineHeight: 17 },
  strong: { fontWeight: '600' },
  heading: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: '600' },
  action: { minHeight: 36, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    borderWidth: 1, borderRadius: 7, paddingHorizontal: 10, paddingVertical: 5 },
  segments: { flexDirection: 'row', alignItems: 'center', borderRadius: 8, padding: 3, gap: 2 },
  segment: { alignItems: 'center', justifyContent: 'center', minHeight: 30, borderRadius: 6, paddingHorizontal: 9, paddingVertical: 4 },
  metricRow: { flexDirection: 'row', gap: 8 },
  metric: { flex: 1, minWidth: 0, paddingHorizontal: 12, paddingVertical: 13, borderRadius: 7, gap: 7 },
  metricLabel: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  metricValue: { fontSize: 16, fontWeight: '600', fontVariant: ['tabular-nums'] },
});
