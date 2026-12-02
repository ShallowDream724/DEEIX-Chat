import type { LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type TextStyle } from 'react-native';
import { useMobileTheme } from '../theme/mobile-theme';
import { colorOpacity } from './settings-layout';

export function BillingText({ children, muted, strong, lines, style }: {
  children: ReactNode; muted?: boolean; strong?: boolean; lines?: number; style?: StyleProp<TextStyle>;
}) {
  const { colors } = useMobileTheme();
  return <Text numberOfLines={lines} style={[styles.text, { color: muted ? colors.muted : colors.foreground }, strong && styles.strong, style]}>{children}</Text>;
}

export function BillingHeading({ children }: { children: ReactNode }) {
  const { colors } = useMobileTheme();
  return <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground }]}>{children}</Text>;
}

export function BillingDivider() {
  const { colors } = useMobileTheme();
  return <View style={{ height: 1, backgroundColor: colors.border }} />;
}

export function BillingSegments<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  const { colors, dark, mutedSurface, pure, pureForeground } = useMobileTheme();
  return <View accessibilityRole="tablist" accessibilityLabel={label} style={[styles.segments, { backgroundColor: colorOpacity(mutedSurface, .4) }]}>
    {options.map((option) => <Pressable key={option.value} accessibilityRole="tab" accessibilityState={{ selected: option.value === value }}
      onPress={() => onChange(option.value)} style={({ pressed }) => [
        styles.segment, { backgroundColor: option.value === value ? pure : 'transparent', opacity: pressed ? .65 : 1 },
      ]}>
      <Text style={[styles.segmentLabel, { color: option.value === value ? pureForeground : dark ? colors.muted : colorOpacity(colors.foreground, .6) }]}>
        {option.label}
      </Text>
    </Pressable>)}
  </View>;
}

export function BillingMetricTiles({ items, wide = false }: {
  items: readonly { label: string; value: string; icon?: LucideIcon }[]; wide?: boolean;
}) {
  const { colors, mutedSurface } = useMobileTheme();
  const { width } = useWindowDimensions();
  const rows = wide ? [items] : [items.slice(0, 2), items.slice(2)].filter((row) => row.length > 0);
  return <View style={{ gap: 8 }}>
    {rows.map((row, index) => <View key={index} style={styles.metricRow}>
      {row.map(({ label, value, icon: Icon }) => <View key={label} style={[styles.metric,
        { backgroundColor: colorOpacity(mutedSurface, .35), paddingHorizontal: width >= 768 ? 16 : 12 },
        width >= 768 && Icon && styles.metricWithIcon]}>
        <View style={styles.metricLabel}>
          {Icon && <Icon accessible={false} size={16} strokeWidth={1.7} color={colorOpacity(colors.foreground, .55)} />}
          <View style={styles.metricCopy}><BillingText muted lines={1}>{label}</BillingText></View>
        </View>
        <Text numberOfLines={1} style={[styles.metricValue, width >= 768 && styles.wideMetricValue, { color: colors.foreground }]}>{value}</Text>
      </View>)}
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  text: { fontSize: 12, lineHeight: 16, includeFontPadding: false, flexShrink: 1 },
  strong: { fontWeight: '500' },
  heading: { flexShrink: 1, fontSize: 14, lineHeight: 20, includeFontPadding: false, fontWeight: '600' },
  segments: { flexDirection: 'row', flexShrink: 0, alignItems: 'center', borderRadius: 18, padding: 4, gap: 4 },
  segment: { alignItems: 'center', justifyContent: 'center', borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 },
  segmentLabel: { fontSize: 11, lineHeight: 16, includeFontPadding: false, fontWeight: '500' },
  metricRow: { flexDirection: 'row', gap: 8 },
  metric: { flex: 1, minWidth: 0, paddingVertical: 14, borderRadius: 6, gap: 8 },
  metricWithIcon: { paddingVertical: 16 },
  metricLabel: { flexDirection: 'row', gap: 6, alignItems: 'center' },
  metricCopy: { flex: 1, minWidth: 0 },
  metricValue: { fontSize: 16, lineHeight: 24, includeFontPadding: false, fontWeight: '600', fontVariant: ['tabular-nums'] },
  wideMetricValue: { fontSize: 18, lineHeight: 28 },
});
