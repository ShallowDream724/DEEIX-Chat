import { Check, Ellipsis, ListChecks, Search, X, type LucideIcon } from 'lucide-react-native';
import { useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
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
  const { colors, controlAccent, primaryForeground, mutedSurface } = useMobileTheme();
  const toolbar = variant === 'toolbar';
  const color = danger ? colors.danger : primary ? primaryForeground : active || variant === 'select' ? colors.foreground : colors.subtle;
  return <Pressable accessibilityRole={menuItem ? 'menuitem' : variant === 'select' ? 'combobox' : 'button'} accessibilityLabel={accessibilityLabel ?? label}
    accessibilityValue={variant === 'select' ? { text: label } : badge && !accessibilityLabel ? { text: String(badge) } : undefined}
    accessibilityState={{ disabled, selected: active, expanded }}
    onPress={onPress} disabled={disabled} hitSlop={variant === 'pagination' ? 4 : toolbar ? 2 : undefined} style={({ pressed }) => [
      styles.action, iconOnly && !badge && styles.iconOnly, menuItem && styles.menuAction, outline && { borderWidth: 1, borderColor: colors.border },
      toolbar && [styles.toolbarAction, iconOnly && styles.toolbarIcon],
      variant === 'pagination' && (iconOnly ? styles.paginationIcon : styles.paginationAction),
      variant === 'select' && styles.selectAction,
      { backgroundColor: primary ? colors.accent : active || pressed ? mutedSurface : 'transparent',
        opacity: disabled ? .45 : primary && pressed ? .8 : 1 },
    ]}>
    {Icon && variant !== 'select' && <Icon accessible={false} color={color} strokeWidth={toolbar ? 1.65 : 1.25} size={variant === 'pagination' || toolbar ? 16 : 14} />}
    {!iconOnly && <Text numberOfLines={1} style={[styles.label, toolbar && styles.toolbarLabel, { color }]}>{label}</Text>}
    {Icon && variant === 'select' && <Icon accessible={false} color={colors.subtle} strokeWidth={1.25} size={12} />}
    {!!badge && <Text accessible={false} style={[styles.badge, toolbar && [styles.toolbarBadge,
      iconOnly && styles.iconBadge, { color: colors.foreground, backgroundColor: controlAccent }], !toolbar && { color }]}>
      {toolbar && badge > 99 ? '99+' : badge}
    </Text>}
  </Pressable>;
}

export function AdminPopoverAction({ minWidth, align, children, ...trigger }: Omit<AdminActionProps, 'onPress' | 'expanded'> & {
  minWidth?: number; align?: 'start' | 'end'; children: (close: () => void) => ReactNode;
}) {
  const ref = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return <View ref={ref} collapsable={false} style={trigger.variant === 'toolbar' && styles.toolbarItem}>
    <AdminAction {...trigger} active={trigger.active || open} expanded={open}
      onPress={() => setOpen(true)} />
    {open && <SettingsPopover anchor={ref} minWidth={minWidth} align={align} onClose={close}>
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

type AdminToolbarSearch = { placeholder: string; value: string; onChange: (value: string) => void; onSubmit: () => void };

function AdminSearch({ placeholder, value, onChange, onSubmit, wide }: AdminToolbarSearch & { wide: boolean }) {
  const t = useSettingsText();
  const { colors, dark, focusRing, input } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  return <View style={[styles.search, wide && styles.wideSearch, { borderColor: focused ? focusRing : colorOpacity(input, .6),
    backgroundColor: dark ? colorOpacity(input, .3) : colors.background }]}>
    <Search size={14} strokeWidth={1.5} color={colors.subtle} accessible={false} />
    <TextInput accessibilityLabel={placeholder} placeholder={placeholder} placeholderTextColor={colors.subtle}
      value={value} onChangeText={onChange} onSubmitEditing={onSubmit} returnKeyType="search" onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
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
  return <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator fadingEdgeLength={12} accessibilityRole="tablist"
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
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap', paddingHorizontal: 2 },
});

export type AdminToolbarCommand = Pick<AdminActionProps, 'label' | 'accessibilityLabel' | 'icon' | 'onPress' | 'disabled' | 'active' | 'danger'> & {
  id: string;
};

type AdminToolbarPopover = Pick<AdminActionProps, 'label' | 'accessibilityLabel' | 'icon' | 'disabled' | 'active' | 'badge'> & {
  minWidth?: number;
  content: (close: () => void) => ReactNode;
};

type AdminToolbarBatch = {
  toggle: AdminToolbarCommand;
  commands: readonly AdminToolbarCommand[];
  count: number;
  disabled: boolean;
};

function ToolbarMenuItems({ commands, close }: { commands: readonly AdminToolbarCommand[]; close: () => void }) {
  return <>{commands.map((command) => <AdminAction key={command.id} {...command} menuItem
    onPress={() => { close(); command.onPress(); }} />)}</>;
}

export function AdminTableToolbar({ search, filter, sort, primary, secondary = [], batch }: {
  search?: AdminToolbarSearch;
  filter?: AdminToolbarPopover;
  sort?: AdminToolbarPopover;
  primary?: AdminToolbarCommand;
  secondary?: readonly AdminToolbarCommand[];
  batch?: AdminToolbarBatch;
}) {
  const t = useSettingsText();
  const [width, setWidth] = useState(0);
  const wide = width >= 680;
  const utilities = batch ? [...secondary, batch.toggle] : secondary;
  if (!search && !filter && !sort && !primary && !utilities.length) return null;
  const controls = [filter, sort].filter((control) => control !== undefined);

  return <View style={styles.tableToolbar} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
    <View style={[styles.toolbarGroup, styles.toolbarStart]}>
      {search && <AdminSearch {...search} wide={wide} />}
      {controls.map(({ content, ...control }) => <AdminPopoverAction key={control.label} {...control} iconOnly={!wide} outline
        variant="toolbar">{content}</AdminPopoverAction>)}
    </View>
    {!!(utilities.length || primary) && <View style={styles.toolbarGroup}>
      {wide && utilities.map((command) => <AdminAction key={command.id} {...command} variant="toolbar" />)}
      {!!batch?.count && <AdminPopoverAction label={t('批量操作', 'Batch actions')} icon={ListChecks} iconOnly={!wide}
        accessibilityLabel={t(`批量操作，已选 ${batch.count} 项`, `Batch actions, ${batch.count} selected`)}
        badge={batch.count} align="end" minWidth={220} disabled={batch.disabled} outline variant="toolbar">
        {(close) => <ToolbarMenuItems commands={batch.commands} close={close} />}
      </AdminPopoverAction>}
      {!wide && !!utilities.length && <AdminPopoverAction label={t('更多操作', 'More actions')} icon={Ellipsis} iconOnly outline align="end"
        minWidth={200} variant="toolbar" active={batch?.toggle.active}>
        {(close) => <ToolbarMenuItems commands={utilities} close={close} />}
      </AdminPopoverAction>}
      {primary && <AdminAction {...primary} primary variant="toolbar" />}
    </View>}
  </View>;
}

const toolbarGap = 6;
const styles = StyleSheet.create({
  heading: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4, paddingHorizontal: 4 },
  title: { fontSize: 14, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
  actions: { marginStart: 'auto', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4 },
  action: { minHeight: 28, borderRadius: 6, paddingHorizontal: 8, gap: 6, alignItems: 'center', justifyContent: 'center', flexDirection: 'row' },
  iconOnly: { width: 28, minHeight: 28, paddingHorizontal: 0 },
  toolbarAction: { height: 32, minHeight: 32, minWidth: 32, maxWidth: '100%' },
  toolbarIcon: { width: 32, paddingHorizontal: 0 },
  toolbarItem: { maxWidth: '100%' },
  toolbarLabel: { fontWeight: '500' },
  paginationAction: { minHeight: 20, paddingHorizontal: 6 },
  paginationIcon: { minHeight: 20, width: 20 },
  selectAction: { justifyContent: 'space-between', paddingHorizontal: 8 },
  label: { fontSize: 12, lineHeight: 16, flexShrink: 1 },
  badge: { fontSize: 10, lineHeight: 14, fontVariant: ['tabular-nums'] },
  toolbarBadge: { borderRadius: 7, minWidth: 14, paddingHorizontal: 3, textAlign: 'center', includeFontPadding: false },
  iconBadge: { position: 'absolute', top: -1, right: -1 },
  menu: { gap: 5 },
  menuAction: { justifyContent: 'flex-start' },
  menuOption: { minHeight: 32, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 8, borderRadius: 6 },
  search: { height: 32, flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, borderWidth: 1, borderRadius: 6 },
  wideSearch: { maxWidth: 320, gap: 8, paddingHorizontal: 8 },
  searchInput: { flex: 1, minWidth: 0, fontSize: 12, padding: 0 },
  tableToolbar: { flexDirection: 'row', alignItems: 'center', gap: toolbarGap },
  toolbarGroup: { flexDirection: 'row', alignItems: 'center', gap: toolbarGap },
  toolbarStart: { flex: 1, minWidth: 0 },
  tabs: { flexGrow: 0, maxWidth: '100%' },
  lineTabs: { flexDirection: 'row', gap: 4, paddingHorizontal: 4 },
  lineTab: { alignItems: 'center', justifyContent: 'center', height: 34, paddingHorizontal: 10, borderBottomWidth: 2 },
  segmented: { flexDirection: 'row', borderRadius: 7, padding: 3 },
  segment: { alignItems: 'center', justifyContent: 'center', minHeight: 27, paddingHorizontal: 10, borderRadius: 5 },
  separator: { marginHorizontal: 4, marginVertical: 22, height: StyleSheet.hairlineWidth },
  compactSeparator: { marginVertical: 4 },
});
