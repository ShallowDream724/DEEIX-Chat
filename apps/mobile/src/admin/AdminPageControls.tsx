import { Check, Search, X, type LucideIcon } from 'lucide-react-native';
import { useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, type LayoutRectangle } from 'react-native';
import { useSettingsText } from '../settings/controls';
import { colorOpacity, SettingsPopover } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';

export function AdminHeading({ title, actions }: { title: string; actions?: ReactNode }) {
  const { colors } = useMobileTheme();
  return <View style={styles.heading}>
    <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{title}</Text>
    {actions && <View style={styles.actions}>{actions}</View>}
  </View>;
}

type AdminActionProps = {
  label: string; icon?: LucideIcon; onPress: () => void; disabled?: boolean;
  primary?: boolean; active?: boolean; danger?: boolean; iconOnly?: boolean; outline?: boolean; badge?: number; menuItem?: boolean;
};

export function AdminAction({ label, icon: Icon, onPress, disabled, primary, active, danger, iconOnly, outline, badge, menuItem }: AdminActionProps) {
  const { colors, primaryForeground, mutedSurface } = useMobileTheme();
  const color = danger ? colors.danger : primary ? primaryForeground : active ? colors.foreground : colors.subtle;
  return <Pressable accessibilityRole={menuItem ? 'menuitem' : 'button'} accessibilityLabel={label} accessibilityState={{ disabled, selected: active }}
    onPress={onPress} disabled={disabled} style={({ pressed }) => [
      styles.action, iconOnly && !badge && styles.iconOnly, menuItem && styles.menuAction, outline && { borderWidth: 1, borderColor: colors.border },
      { backgroundColor: primary ? colors.accent : active || pressed ? mutedSurface : 'transparent',
        opacity: disabled ? .45 : primary && pressed ? .8 : 1 },
    ]}>
    {Icon && <Icon accessible={false} color={color} strokeWidth={1.5} size={14} />}
    {!iconOnly && <Text numberOfLines={1} style={[styles.label, { color }]}>{label}</Text>}
    {!!badge && <Text style={[styles.badge, { color }]}>{badge}</Text>}
  </Pressable>;
}

export function AdminPopoverAction({ minWidth, children, ...trigger }: Omit<AdminActionProps, 'onPress'> & {
  minWidth?: number; children: (close: () => void) => ReactNode;
}) {
  const ref = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const close = () => setAnchor(undefined);
  return <View ref={ref} collapsable={false}>
    <AdminAction {...trigger} active={trigger.active || Boolean(anchor)}
      onPress={() => ref.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }))} />
    {anchor && <SettingsPopover anchor={anchor} minWidth={minWidth} onClose={close}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.menu}>
        {children(close)}
      </ScrollView>
    </SettingsPopover>}
  </View>;
}

export function AdminOptionList<T extends string>({ value, options, onChange }: {
  value: T; options: readonly { value: T; label: string }[]; onChange: (value: T) => void;
}) {
  const { colors, mutedSurface } = useMobileTheme();
  return <>
    {options.map((option) => <Pressable key={option.value} accessibilityRole="radio"
      accessibilityState={{ checked: option.value === value }} onPress={() => onChange(option.value)}
      style={({ pressed }) => [styles.menuOption, (pressed || option.value === value) && { backgroundColor: mutedSurface }]}>
      <Text style={[styles.label, { color: colors.foreground }]}>{option.label}</Text>
      {option.value === value && <Check size={14} color={colors.foreground} />}
    </Pressable>)}
  </>;
}

export function AdminSearch({ placeholder, value, onChange, onSubmit, full }: {
  placeholder: string; value: string; onChange: (value: string) => void; onSubmit: () => void; full?: boolean;
}) {
  const t = useSettingsText();
  const { colors, dark, input } = useMobileTheme();
  return <View style={[styles.search, full && { width: '100%' }, { borderColor: colorOpacity(input, .6), backgroundColor: dark ? colorOpacity(input, .3) : colors.background }]}>
    <Search size={14} strokeWidth={1.5} color={colors.subtle} accessible={false} />
    <TextInput accessibilityLabel={placeholder} placeholder={placeholder} placeholderTextColor={colors.subtle}
      value={value} onChangeText={onChange} onSubmitEditing={onSubmit} returnKeyType="search"
      autoCapitalize="none" autoCorrect={false} style={[styles.searchInput, { color: colors.foreground }]} />
    {value !== '' && <Pressable accessibilityRole="button" accessibilityLabel={t('清空搜索', 'Clear search')}
      onPress={() => onChange('')} hitSlop={5}><X size={13} strokeWidth={1.5} color={colors.subtle} /></Pressable>}
  </View>;
}

export function AdminTabs<T extends string>({ options, value, onChange, variant = 'line' }: {
  options: readonly { value: T; label: string }[]; value: T; onChange: (value: T) => void;
  variant?: 'line' | 'segmented';
}) {
  const { colors, mutedSurface } = useMobileTheme();
  const line = variant === 'line';
  return <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false}
    style={styles.tabs} contentContainerStyle={line ? styles.lineTabs : [styles.segmented, { backgroundColor: mutedSurface }]}>
    {options.map((option) => {
      const selected = option.value === value;
      return <Pressable key={option.value} accessibilityRole="tab" accessibilityState={{ selected }}
        onPress={() => onChange(option.value)} style={({ pressed }) => [
          line ? styles.lineTab : styles.segment,
          { borderColor: line && selected ? colors.foreground : 'transparent',
            backgroundColor: !line && selected ? colors.background : pressed ? mutedSurface : 'transparent' },
        ]}>
        <Text style={[styles.label, { color: selected ? colors.foreground : colors.subtle, fontWeight: selected ? '600' : '500' }]}>
          {option.label}
        </Text>
      </Pressable>;
    })}
  </ScrollView>;
}

export function AdminSeparator({ compact }: { compact?: boolean }) {
  const { colors } = useMobileTheme();
  return <View style={[styles.separator, compact && styles.compactSeparator, { backgroundColor: colors.border }]} />;
}

export const adminPageStyles = StyleSheet.create({
  page: { minWidth: 0, gap: 12, paddingBottom: 40 },
  toolbar: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8, rowGap: 6, paddingHorizontal: 4 },
  tools: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 4, rowGap: 4, minWidth: 0 },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', columnGap: 8, rowGap: 4, flexWrap: 'wrap', paddingHorizontal: 4 },
});

const styles = StyleSheet.create({
  heading: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4, paddingHorizontal: 4 },
  title: { fontSize: 14, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  actions: { marginStart: 'auto', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  action: { minHeight: 28, borderRadius: 6, paddingHorizontal: 8, gap: 6, alignItems: 'center', justifyContent: 'center', flexDirection: 'row' },
  iconOnly: { width: 28, minHeight: 28, paddingHorizontal: 0 },
  label: { fontSize: 12, lineHeight: 16, flexShrink: 1 },
  badge: { fontSize: 10, lineHeight: 14, fontVariant: ['tabular-nums'] },
  menu: { gap: 5 },
  menuAction: { justifyContent: 'flex-start' },
  menuOption: { minHeight: 32, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 8, borderRadius: 6 },
  search: { height: 32, width: 220, maxWidth: '100%', flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, borderWidth: 1, borderRadius: 6 },
  searchInput: { flex: 1, minWidth: 0, fontSize: 12, padding: 0 },
  tabs: { flexGrow: 0, maxWidth: '100%' },
  lineTabs: { flexDirection: 'row', gap: 4 },
  lineTab: { alignItems: 'center', justifyContent: 'center', height: 34, paddingHorizontal: 10, borderBottomWidth: 2 },
  segmented: { flexDirection: 'row', borderRadius: 7, padding: 3 },
  segment: { alignItems: 'center', justifyContent: 'center', minHeight: 27, paddingHorizontal: 10, borderRadius: 5 },
  separator: { marginHorizontal: 4, marginVertical: 22, height: StyleSheet.hairlineWidth },
  compactSeparator: { marginVertical: 4 },
});
