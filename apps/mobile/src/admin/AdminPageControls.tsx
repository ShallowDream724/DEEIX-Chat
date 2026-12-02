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
  label: string; accessibilityLabel?: string; icon?: LucideIcon; onPress: () => void; disabled?: boolean;
  primary?: boolean; active?: boolean; expanded?: boolean; danger?: boolean; iconOnly?: boolean; outline?: boolean; badge?: number; menuItem?: boolean;
  variant?: 'toolbar' | 'pagination' | 'select';
};

export function AdminAction({ label, accessibilityLabel, icon: Icon, onPress, disabled, primary, active, expanded, danger, iconOnly, outline, badge, menuItem, variant }: AdminActionProps) {
  const { colors, primaryForeground, mutedSurface } = useMobileTheme();
  const color = danger ? colors.danger : primary ? primaryForeground : active || variant === 'select' ? colors.foreground : colors.subtle;
  return <Pressable accessibilityRole={menuItem ? 'menuitem' : variant === 'select' ? 'combobox' : 'button'} accessibilityLabel={accessibilityLabel ?? label}
    accessibilityValue={variant === 'select' ? { text: label } : undefined} accessibilityState={{ disabled, selected: active, expanded }}
    onPress={onPress} disabled={disabled} hitSlop={variant === 'pagination' ? 4 : undefined} style={({ pressed }) => [
      styles.action, iconOnly && !badge && styles.iconOnly, menuItem && styles.menuAction, outline && { borderWidth: 1, borderColor: colors.border },
      variant === 'toolbar' && [styles.toolbarAction, iconOnly && !badge && styles.toolbarIcon],
      variant === 'pagination' && (iconOnly ? styles.paginationIcon : styles.paginationAction),
      variant === 'select' && styles.selectAction,
      { backgroundColor: primary ? colors.accent : active || pressed ? mutedSurface : 'transparent',
        opacity: disabled ? .45 : primary && pressed ? .8 : 1 },
    ]}>
    {Icon && variant !== 'select' && <Icon accessible={false} color={color} strokeWidth={1.25} size={variant === 'pagination' ? 16 : 14} />}
    {!iconOnly && <Text numberOfLines={variant === 'toolbar' ? undefined : 1} style={[styles.label, { color }]}>{label}</Text>}
    {Icon && variant === 'select' && <Icon accessible={false} color={colors.subtle} strokeWidth={1.25} size={12} />}
    {!!badge && <Text style={[styles.badge, { color }]}>{badge}</Text>}
  </Pressable>;
}

export function AdminPopoverAction({ minWidth, children, ...trigger }: Omit<AdminActionProps, 'onPress' | 'expanded'> & {
  minWidth?: number; children: (close: () => void) => ReactNode;
}) {
  const ref = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const close = () => setAnchor(undefined);
  return <View ref={ref} collapsable={false} style={trigger.variant === 'toolbar' && styles.toolbarItem}>
    <AdminAction {...trigger} active={trigger.active || Boolean(anchor)} expanded={Boolean(anchor)}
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
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap', paddingHorizontal: 2 },
});

export function AdminTableToolbar({ title, tools, actions }: { title?: string; tools?: ReactNode; actions: ReactNode }) {
  const { colors } = useMobileTheme();
  const filters = tools && <View style={styles.toolbarGroup}>{tools}</View>;
  const commands = <View style={[styles.toolbarGroup, !title && styles.untitledCommands]}>{actions}</View>;
  return <View style={styles.tableToolbar}>
    {title && <View style={styles.toolbarTitle}>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{title}</Text>
    </View>}
    <View style={[styles.toolbarControls, title && styles.titledControls]}>
      {title ? <>{commands}{filters}</> : <>{filters}{commands}</>}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  heading: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4, paddingHorizontal: 4 },
  title: { fontSize: 14, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  actions: { marginStart: 'auto', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  action: { minHeight: 28, borderRadius: 6, paddingHorizontal: 8, gap: 6, alignItems: 'center', justifyContent: 'center', flexDirection: 'row' },
  iconOnly: { width: 28, minHeight: 28, paddingHorizontal: 0 },
  toolbarAction: { minHeight: 44, minWidth: 44, maxWidth: '100%', paddingVertical: 4 },
  toolbarIcon: { width: 44 },
  toolbarItem: { maxWidth: '100%' },
  paginationAction: { minHeight: 20, paddingHorizontal: 6 },
  paginationIcon: { minHeight: 20, width: 20 },
  selectAction: { justifyContent: 'space-between', paddingHorizontal: 8 },
  label: { fontSize: 12, lineHeight: 16, flexShrink: 1 },
  badge: { fontSize: 10, lineHeight: 14, fontVariant: ['tabular-nums'] },
  menu: { gap: 5 },
  menuAction: { justifyContent: 'flex-start' },
  menuOption: { minHeight: 32, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 8, borderRadius: 6 },
  search: { minHeight: 44, width: 220, maxWidth: '100%', flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingVertical: 4, borderWidth: 1, borderRadius: 6 },
  searchInput: { flex: 1, minWidth: 0, fontSize: 12, padding: 0 },
  tableToolbar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', paddingHorizontal: 4, gap: 4 },
  toolbarTitle: { minHeight: 44, maxWidth: '100%', justifyContent: 'center' },
  toolbarControls: { flexBasis: 44, flexGrow: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  titledControls: { flexDirection: 'row-reverse', alignItems: 'flex-start' },
  toolbarGroup: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', maxWidth: '100%', gap: 4 },
  untitledCommands: { marginStart: 'auto' },
  tabs: { flexGrow: 0, maxWidth: '100%' },
  lineTabs: { flexDirection: 'row', gap: 4 },
  lineTab: { alignItems: 'center', justifyContent: 'center', height: 34, paddingHorizontal: 10, borderBottomWidth: 2 },
  segmented: { flexDirection: 'row', borderRadius: 7, padding: 3 },
  segment: { alignItems: 'center', justifyContent: 'center', minHeight: 27, paddingHorizontal: 10, borderRadius: 5 },
  separator: { marginHorizontal: 4, marginVertical: 22, height: StyleSheet.hairlineWidth },
  compactSeparator: { marginVertical: 4 },
});
