import { Check, ChevronDown } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutRectangle } from 'react-native';
import { colorOpacity, SettingsPopover } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';

export function AdminModelMultiSelect<T extends number | string>({ label, options, selected, placeholder, emptyLabel,
  menuWidth, disabled, max, onChange }: {
  label: string; options: readonly { value: T; label: string; badge?: string }[]; selected: readonly T[];
  placeholder: string; emptyLabel?: string; menuWidth: number; disabled?: boolean; max?: number; onChange: (value: T[]) => void;
}) {
  const { colors, dark, input, mutedSurface } = useMobileTheme();
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const summary = selected.map((value) => options.find((option) => option.value === value)?.label)
    .filter(Boolean).join(', ');
  return <View ref={trigger} collapsable={false}>
    <Pressable accessibilityRole="combobox" accessibilityLabel={label} accessibilityValue={{ text: summary || placeholder }}
      accessibilityState={{ disabled, expanded: Boolean(anchor) }} disabled={disabled} onPress={() => {
        trigger.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }));
      }} style={[styles.select, { borderColor: colorOpacity(input, .4), backgroundColor: dark ? colorOpacity(input, .3) : 'transparent' },
        disabled && styles.disabled]}>
      <Text numberOfLines={1} style={[styles.optionLabel, { color: summary ? colors.foreground : colors.muted }]}>
        {summary || placeholder}
      </Text>
      <ChevronDown size={12} color={colors.muted} opacity={.5} />
    </Pressable>
    {anchor && <SettingsPopover anchor={{ ...anchor, width: menuWidth }} minWidth={menuWidth} preferredHeight={256} onClose={() => setAnchor(undefined)}>
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {options.map(({ value, label, badge }) => {
          const checked = selected.includes(value);
          const full = !checked && max !== undefined && selected.length >= max;
          return <Pressable key={value} accessibilityRole="checkbox" accessibilityState={{ checked, disabled: full }}
            disabled={full} style={({ pressed }) => [styles.option, pressed && { backgroundColor: mutedSurface }, full && styles.disabled]}
            onPress={() => onChange(checked ? selected.filter((entry) => entry !== value) : [...selected, value])}>
            <Text numberOfLines={1} style={[styles.optionLabel, { color: colors.foreground }]}>{label}</Text>
            {!checked && badge && <Text style={[styles.badge, { borderColor: colors.border, color: colors.muted }]}>{badge}</Text>}
            {checked && <Check size={16} color={colors.muted} />}
          </Pressable>;
        })}
        {!options.length && <Text style={[styles.empty, { color: colors.muted }]}>{emptyLabel}</Text>}
      </ScrollView>
    </SettingsPopover>}
  </View>;
}

const styles = StyleSheet.create({
  select: { height: 32, paddingHorizontal: 12, borderWidth: 1, borderRadius: 6, flexDirection: 'row', alignItems: 'center', gap: 8 },
  option: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, borderRadius: 4 },
  optionLabel: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 18 },
  badge: { fontSize: 10, lineHeight: 18, borderWidth: StyleSheet.hairlineWidth, borderRadius: 4, paddingHorizontal: 5 },
  empty: { textAlign: 'center', padding: 20, fontSize: 12 },
  disabled: { opacity: .5 },
});
