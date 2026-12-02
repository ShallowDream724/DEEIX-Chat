import { Check, ChevronDown, Minus, X } from 'lucide-react-native';
import { createContext, useContext, useRef, useState, type ComponentType, type ReactNode } from 'react';
import {
  KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  useWindowDimensions, type LayoutRectangle, type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ResourceState, useSettingsText, type SettingOption } from '../settings/controls';
import { colorOpacity, SettingsPopover } from '../settings/settings-layout';
import { AndroidSystemBars } from '../system/android-system-bars';
import { useMobileTheme } from '../theme/mobile-theme';
import { MobileSwitch } from '../theme/mobile-switch';

const configColumnsWidth = 720;
const configWideWidth = 880;
const ConfigWidth = createContext<number | undefined>(undefined);

function useConfigWidth() {
  const { width } = useWindowDimensions();
  return useContext(ConfigWidth) ?? width;
}

export function AdminConfigSectionFrame({ title, actions, accessory, children }: {
  title: string; actions?: ReactNode; accessory?: ReactNode; children: ReactNode;
}) {
  const fallbackWidth = useConfigWidth();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const width = measuredWidth || fallbackWidth;
  const { colors } = useMobileTheme();
  return <View style={[styles.section, width >= configColumnsWidth && styles.wideSection, width >= configWideWidth && styles.widestSection]}
    onLayout={({ nativeEvent }) => setMeasuredWidth(nativeEvent.layout.width)}>
    <View style={[styles.sectionHeader, width >= configColumnsWidth && styles.wideSectionHeader]}>
      <View style={styles.headingCopy}>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground }]}>{title}</Text>
        {accessory}
      </View>
      {actions ? <View style={styles.sectionActions}>{actions}</View> : null}
    </View>
    <ConfigWidth.Provider value={width}>{children}</ConfigWidth.Provider>
  </View>;
}

export function AdminConfigDivider() {
  const { colors } = useMobileTheme();
  const width = useConfigWidth();
  return <View style={[styles.divider, { backgroundColor: colors.border }, width >= configColumnsWidth && styles.wideDivider,
    width >= 1280 && styles.widestDivider]} />;
}

export function AdminConfigList({ children, inset }: { children: ReactNode; inset?: boolean }) {
  const { colors } = useMobileTheme();
  const width = useConfigWidth();
  const gap = width >= configColumnsWidth ? 16 : 12;
  return <View style={[{ gap }, inset && { borderStartWidth: StyleSheet.hairlineWidth, borderColor: colors.border, paddingStart: gap }]}>{children}</View>;
}

export function AdminConfigField({ label, detail, dirty, stacked, inlineControl, control, accessory, children }: {
  label: string; detail?: string; dirty?: boolean; stacked?: boolean; inlineControl?: boolean;
  control?: ReactNode; accessory?: ReactNode; children?: ReactNode;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const width = useConfigWidth();
  const wide = width >= configWideWidth;
  const columns = control != null && !stacked && (inlineControl || width >= configColumnsWidth);
  return <View style={styles.field}>
    <View style={[styles.field, columns && styles.fieldColumns, columns && inlineControl && styles.inlineField,
      columns && wide && styles.wideFieldColumns]}>
      <View style={[styles.fieldCopy, columns && { flex: 1 }]}>
        <View style={styles.labelLine}>
          <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>
          {accessory}
          {dirty && <AdminConfigBadge>{t('未保存', 'Unsaved')}</AdminConfigBadge>}
        </View>
        {!!detail && <AdminConfigHint>{detail}</AdminConfigHint>}
      </View>
      {control != null && <View style={columns ? [styles.columnControl, !inlineControl && { width: wide ? 208 : 176 }] : styles.stackedControl}>
        {control}
      </View>}
    </View>
    {children}
  </View>;
}

export function AdminConfigHint({ children, error }: { children: ReactNode; error?: boolean }) {
  const { colors } = useMobileTheme();
  return <Text accessibilityLiveRegion={error ? 'polite' : 'none'} style={[styles.hint, { color: error ? colors.danger : colors.muted }]}>{children}</Text>;
}

export function AdminConfigBadge({ children, filled }: { children: ReactNode; filled?: boolean }) {
  const { colors } = useMobileTheme();
  return <Text style={[styles.badge, { borderColor: filled ? 'transparent' : colors.border, backgroundColor: filled ? colors.surface : 'transparent',
    color: colors.foreground }]}>{children}</Text>;
}

export function AdminConfigSwitch({ label, value, disabled, small, onChange }: {
  label: string; value: boolean; disabled?: boolean; small?: boolean; onChange: (next: boolean) => void;
}) {
  return <MobileSwitch label={label} value={value} small={small} disabled={disabled} onChange={onChange} />;
}

export function AdminConfigCheckbox({ label, value, disabled, mixed, onChange }: {
  label: string; value: boolean; disabled?: boolean; mixed?: boolean; onChange: (next: boolean) => void;
}) {
  const { colors, input, primaryForeground } = useMobileTheme();
  const marked = value || mixed;
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: mixed ? 'mixed' : value, disabled }} disabled={disabled}
    onPress={() => onChange(!value)} style={({ pressed }) => [styles.checkboxRow, { opacity: disabled ? .5 : pressed ? .75 : 1 }]}>
    <View style={[styles.checkbox, { borderColor: marked ? colors.accent : input, backgroundColor: marked ? colors.accent : 'transparent' }]}>
      {mixed ? <Minus size={12} color={primaryForeground} /> : value && <Check size={12} color={primaryForeground} />}
    </View>
    <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>
  </Pressable>;
}

export function AdminConfigInput({ label, suffix, zeroLabel, dirty, right, ...props }: TextInputProps & {
  label: string; suffix?: string; zeroLabel?: string; dirty?: boolean; right?: boolean;
}) {
  const { colors, input, dark, focusRing } = useMobileTheme();
  const width = useConfigWidth();
  const [focused, setFocused] = useState(false);
  const showZero = props.value === '0' && Boolean(zeroLabel) && !focused && !dirty;
  const alignRight = !props.multiline && (right ?? width >= configColumnsWidth);
  return <View style={styles.inputWrap}>
    <TextInput {...props} accessibilityLabel={label} placeholderTextColor={colors.muted}
      value={showZero ? '' : props.value} placeholder={showZero ? zeroLabel : props.placeholder}
      onFocus={(event) => { setFocused(true); props.onFocus?.(event); }}
      onBlur={(event) => { setFocused(false); props.onBlur?.(event); }}
      style={[styles.input, { color: colors.foreground, backgroundColor: dark ? colorOpacity(input, .3) : 'transparent',
        borderColor: focused ? focusRing : colorOpacity(input, .6), textAlign: alignRight ? 'right' : 'left',
        opacity: props.editable === false && !props.readOnly ? .5 : 1 },
        props.multiline && styles.multiline, suffix ? { paddingEnd: 44 } : undefined, props.style]} />
    {!!suffix && <Text pointerEvents="none" style={[styles.suffix, { color: colors.muted }]}>{suffix}</Text>}
  </View>;
}

export function AdminConfigSelect({ label, value, options, disabled, search, onChange, loadState }: {
  label: string; value: string; options: readonly SettingOption[]; disabled?: boolean; search?: boolean; onChange: (value: string) => void;
  loadState?: { error?: string; retry: () => void };
}) {
  const t = useSettingsText();
  const { colors, input, dark, focusRing, mutedSurface } = useMobileTheme();
  const width = useConfigWidth();
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const selected = options.find((option) => option.value === value);
  const optionLabel = selected?.label ?? (value || t('请选择', 'Select'));
  const matching = query.trim() ? options.filter((option) => `${option.label} ${option.value}`.toLowerCase().includes(query.trim().toLowerCase())) : options;
  return <View style={styles.fullControl}>
    <Pressable ref={trigger} collapsable={false} accessibilityRole="combobox" accessibilityLabel={label} accessibilityValue={{ text: optionLabel }}
      accessibilityState={{ disabled, expanded: Boolean(anchor) }} disabled={disabled} onPress={() => {
        trigger.current?.measureInWindow((x, y, width, height) => {
          if (width <= 0 || height <= 0) return;
          setQuery('');
          setLimit(60);
          setAnchor({ x, y, width, height });
        });
      }} style={({ pressed }) => [styles.select, {
        borderColor: anchor ? focusRing : colorOpacity(input, .6),
        backgroundColor: pressed ? mutedSurface : dark ? colorOpacity(input, .3) : 'transparent', opacity: disabled ? .5 : 1,
      }]}>
      <Text numberOfLines={1} style={[styles.selectText, { color: selected || value ? colors.foreground : colors.muted,
        textAlign: width >= configColumnsWidth ? 'right' : 'left' }]}>{optionLabel}</Text>
      <ChevronDown size={14} strokeWidth={1.5} color={colors.muted} accessible={false} />
    </Pressable>
    {loadState && <ResourceState {...loadState} />}
    {anchor && <SettingsPopover anchor={anchor} minWidth={search ? 296 : undefined} onClose={() => setAnchor(undefined)}>
      {search && <AdminConfigInput label={t('搜索', 'Search')} placeholder={t('搜索', 'Search')} value={query} onChangeText={(next) => { setQuery(next); setLimit(60); }} autoCapitalize="none" />}
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={styles.optionList}>
        {matching.slice(0, limit).map((option) => <Pressable key={option.value} accessibilityRole="menuitem"
          accessibilityState={{ selected: option.value === value }} style={({ pressed }) => [styles.option, (pressed || option.value === value) && { backgroundColor: colors.bubble }]}
          onPress={() => { setAnchor(undefined); if (value !== option.value) onChange(option.value); }}>
          <Text numberOfLines={2} style={[styles.selectText, { color: colors.foreground }]}>{option.label}</Text>
          {option.value === value && <Check size={14} color={colors.foreground} />}
        </Pressable>)}
        {!matching.length && <View style={styles.emptyOption}><AdminConfigHint>{t('没有匹配的选项', 'No matching options')}</AdminConfigHint></View>}
        {matching.length > limit && <AdminConfigButton ghost label={t('显示更多选项', 'Show more options')} onPress={() => setLimit(limit + 60)} />}
      </ScrollView>
    </SettingsPopover>}
  </View>;
}

export function AdminConfigTabs<T extends string>({ label, value, options, disabled, onChange }: {
  label: string; value: T; options: readonly SettingOption<T>[]; disabled?: boolean; onChange: (value: T) => void;
}) {
  const { colors, mutedSurface } = useMobileTheme();
  return <View accessibilityLabel={label} accessibilityRole="tablist" style={[styles.tabs, { backgroundColor: mutedSurface, opacity: disabled ? .5 : 1 }]}>
    {options.map((option) => {
      const selected = value === option.value;
      return <Pressable key={option.value} accessibilityRole="tab" accessibilityState={{ selected, disabled }}
        disabled={disabled} onPress={() => onChange(option.value)} style={({ pressed }) => [styles.tab, {
          backgroundColor: selected ? colors.background : pressed ? colors.bubble : 'transparent', borderColor: selected ? colors.border : 'transparent',
        }]}>
        <Text numberOfLines={1} style={[styles.buttonText, { color: selected ? colors.foreground : colors.muted }]}>{option.label}</Text>
      </Pressable>;
    })}
  </View>;
}

export function AdminConfigButton({ label, disabled, primary, ghost, iconOnly, icon: Icon, onPress }: {
  label: string; disabled?: boolean; primary?: boolean; ghost?: boolean; iconOnly?: boolean;
  icon?: ComponentType<{ size: number; color: string; strokeWidth?: number; accessible?: boolean }>; onPress: () => void;
}) {
  const { colors, input, dark, primaryForeground, mutedSurface } = useMobileTheme();
  const color = primary ? primaryForeground : ghost ? colors.muted : colors.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} hitSlop={4} style={({ pressed }) => [styles.button, iconOnly && styles.iconButton, {
    borderColor: primary || ghost ? 'transparent' : colorOpacity(input, .6),
    backgroundColor: primary ? colors.accent : pressed ? mutedSurface : !ghost && dark ? colorOpacity(input, .3) : 'transparent',
    opacity: disabled ? .5 : pressed && primary ? .8 : 1,
  }]}>
    {Icon && <Icon size={14} strokeWidth={1.5} color={color} accessible={false} />}
    {!iconOnly && <Text style={[styles.buttonText, { color }]}>{label}</Text>}
  </Pressable>;
}

export function AdminConfigDialog({ title, detail, children, actions, onClose, maxWidth = 512 }: {
  title: string; detail?: string; children: ReactNode; actions?: ReactNode; onClose: () => void; maxWidth?: number;
}) {
  const t = useSettingsText();
  const { colors, dark } = useMobileTheme();
  const { width } = useWindowDimensions();
  return <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent
    supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}>
    <SafeAreaView style={styles.overlay}>
      <AndroidSystemBars dark={dark} />
      <Pressable accessible={false} style={[StyleSheet.absoluteFill, { backgroundColor: '#00000080' }]} onPress={onClose} />
      <KeyboardAvoidingView pointerEvents="box-none" behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.dialogPosition}>
        <View accessibilityViewIsModal style={[styles.dialog, { maxWidth, borderColor: colors.border, backgroundColor: colors.background }]}>
          <View style={styles.dialogHeader}>
            <Text accessibilityRole="header" style={[styles.dialogTitle, { color: colors.foreground }]}>{title}</Text>
            {!!detail && <AdminConfigHint>{detail}</AdminConfigHint>}
            <Pressable accessibilityRole="button" accessibilityLabel={t('关闭', 'Close')} onPress={onClose} hitSlop={7} style={styles.dialogClose}>
              <X size={16} color={colors.muted} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.dialogBody}>
            <ConfigWidth.Provider value={Math.min(maxWidth, width - 32) - 32}>{children}</ConfigWidth.Provider>
          </ScrollView>
          {actions != null && <View style={styles.dialogActions}>{actions}</View>}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  section: { paddingHorizontal: 2, gap: 12 },
  wideSection: { gap: 20 },
  widestSection: { gap: 24 },
  sectionHeader: { minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  wideSectionHeader: { minHeight: 40 },
  headingCopy: { flexGrow: 1, flexShrink: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  sectionActions: { marginStart: 'auto', maxWidth: '100%' },
  heading: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: '600', includeFontPadding: false },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 2, marginVertical: 24 },
  wideDivider: { marginVertical: 32 },
  widestDivider: { marginHorizontal: 4, marginVertical: 40 },
  field: { gap: 8, minWidth: 0 },
  fieldColumns: { flexDirection: 'row', alignItems: 'flex-start', gap: 16 },
  inlineField: { alignItems: 'center' },
  wideFieldColumns: { gap: 24 },
  fieldCopy: { minWidth: 0, gap: 2 },
  labelLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  label: { flexShrink: 1, fontSize: 14, lineHeight: 18, fontWeight: '500', includeFontPadding: false },
  hint: { fontSize: 11, lineHeight: 16, includeFontPadding: false },
  badge: { fontSize: 10, lineHeight: 13, includeFontPadding: false, borderWidth: 1, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 9 },
  stackedControl: { alignItems: 'flex-start' },
  columnControl: { minWidth: 0, flexShrink: 0, alignItems: 'flex-end' },
  fullControl: { alignSelf: 'stretch', gap: 6 },
  checkboxRow: { minHeight: 28, flexDirection: 'row', alignItems: 'center', gap: 8 },
  checkbox: { width: 16, height: 16, borderWidth: 1, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  inputWrap: { alignSelf: 'stretch', justifyContent: 'center', minWidth: 0 },
  input: { height: 32, borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 4, fontSize: 12, lineHeight: 16, includeFontPadding: false },
  multiline: { height: 112, paddingVertical: 8, textAlignVertical: 'top' },
  suffix: { position: 'absolute', end: 12, fontSize: 12, includeFontPadding: false },
  select: { flexDirection: 'row', gap: 8, alignItems: 'center', minHeight: 28, borderWidth: 1, borderRadius: 6, paddingHorizontal: 10 },
  selectText: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16, includeFontPadding: false },
  optionList: { paddingVertical: 2 },
  option: { minHeight: 30, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 8, borderRadius: 4 },
  emptyOption: { paddingHorizontal: 8, paddingVertical: 9 },
  tabs: { alignSelf: 'stretch', flexDirection: 'row', minHeight: 32, borderRadius: 6, padding: 3 },
  tab: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 4, borderWidth: 1, paddingHorizontal: 4, paddingVertical: 2 },
  button: { minHeight: 28, maxWidth: '100%', borderWidth: 1, alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 3,
    borderRadius: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  iconButton: { paddingHorizontal: 0, width: 32, minHeight: 32 },
  buttonText: { flexShrink: 1, fontSize: 12, lineHeight: 16, includeFontPadding: false, fontWeight: '500' },
  overlay: { flex: 1 },
  dialogPosition: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 },
  dialog: { width: '100%', maxHeight: '100%', borderRadius: 8, borderWidth: 1, overflow: 'hidden' },
  dialogHeader: { padding: 16, paddingEnd: 40, gap: 5 },
  dialogTitle: { fontSize: 16, fontWeight: '600', lineHeight: 20, includeFontPadding: false },
  dialogClose: { position: 'absolute', top: 16, right: 16 },
  dialogBody: { paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  dialogActions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', paddingHorizontal: 16, paddingBottom: 16, gap: 8 },
});
