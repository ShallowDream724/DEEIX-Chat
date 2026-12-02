import { Check, ChevronDown, X } from 'lucide-react-native';
import { useRef, useState, type ComponentType, type ReactNode } from 'react';
import {
  KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  useWindowDimensions, type LayoutRectangle, type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ResourceState, useSettingsText, type SettingOption } from '../settings/controls';
import { SettingsPopover } from '../settings/settings-layout';
import { AndroidSystemBars } from '../system/android-system-bars';
import { useMobileTheme } from '../theme/mobile-theme';

export function AdminConfigSectionFrame({ title, actions, accessory, children }: {
  title: string; actions?: ReactNode; accessory?: ReactNode; children: ReactNode;
}) {
  const { width } = useWindowDimensions();
  const { colors } = useMobileTheme();
  return <View style={{ paddingHorizontal: 2, gap: width >= 1280 ? 24 : width >= 768 ? 20 : 16 }}>
    <View style={[styles.sectionHeader, { minHeight: width >= 768 ? 40 : 36 }]}>
      <View style={styles.headingCopy}>
        <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground }]}>{title}</Text>
        {accessory}
      </View>
      {actions}
    </View>
    {children}
  </View>;
}

export function AdminConfigDivider() {
  const { colors } = useMobileTheme();
  const { width } = useWindowDimensions();
  return <View style={{ height: 1, backgroundColor: colors.border, marginHorizontal: width >= 1280 ? 4 : 2,
    marginVertical: width >= 1280 ? 40 : width >= 768 ? 32 : 28 }} />;
}

export function AdminConfigList({ children, inset }: { children: ReactNode; inset?: boolean }) {
  const { colors } = useMobileTheme();
  const { width } = useWindowDimensions();
  const gap = width >= 768 ? 16 : 12;
  return <View style={[{ gap }, inset && { borderStartWidth: 1, borderColor: `${colors.border}b3`, paddingStart: gap }]}>{children}</View>;
}

export function AdminConfigField({ label, detail, dirty, stacked, control, accessory, children }: {
  label: string; detail?: string; dirty?: boolean; stacked?: boolean; control?: ReactNode; accessory?: ReactNode; children?: ReactNode;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const { width } = useWindowDimensions();
  const columns = !stacked && width >= 768;
  return <View style={styles.field}>
    <View style={[styles.field, columns && { flexDirection: 'row', alignItems: 'flex-start', gap: width >= 1280 ? 24 : 16 }]}>
      <View style={[styles.fieldCopy, columns && { flex: 1 }]}>
        <View style={styles.labelLine}>
          <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>
          {accessory}
          {dirty && <AdminConfigBadge>{t('未保存', 'Unsaved')}</AdminConfigBadge>}
        </View>
        {!!detail && <AdminConfigHint>{detail}</AdminConfigHint>}
      </View>
      {control != null && <View style={columns ? { width: width >= 1280 ? 208 : 176, alignItems: 'flex-end' } : styles.stackedControl}>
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
  const { colors, input, dark } = useMobileTheme();
  const thumb = small ? 12 : 16;
  const translate = small ? 10 : 14;
  return <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value, disabled }}
    disabled={disabled} hitSlop={9} onPress={() => onChange(!value)} style={[
      styles.switch, { width: small ? 24 : 32, height: small ? 14 : 18, opacity: disabled ? .5 : 1,
        backgroundColor: value ? colors.accent : input },
    ]}>
    <View style={[styles.thumb, { width: thumb, height: thumb, backgroundColor: dark && !value ? colors.foreground : colors.background,
      transform: [{ translateX: value ? translate : 0 }] }]} />
  </Pressable>;
}

export function AdminConfigCheckbox({ label, value, disabled, onChange }: {
  label: string; value: boolean; disabled?: boolean; onChange: (next: boolean) => void;
}) {
  const { colors, input } = useMobileTheme();
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: value, disabled }} disabled={disabled}
    onPress={() => onChange(!value)} style={[styles.checkboxRow, disabled && { opacity: .5 }]}>
    <View style={[styles.checkbox, { borderColor: value ? colors.accent : input, backgroundColor: value ? colors.accent : 'transparent' }]}>
      {value && <Check size={12} color={colors.background} />}
    </View>
    <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>
  </Pressable>;
}

export function AdminConfigInput({ label, suffix, zeroLabel, dirty, right, ...props }: TextInputProps & {
  label: string; suffix?: string; zeroLabel?: string; dirty?: boolean; right?: boolean;
}) {
  const { colors, input, dark } = useMobileTheme();
  const { width } = useWindowDimensions();
  const [focused, setFocused] = useState(false);
  const showZero = props.value === '0' && Boolean(zeroLabel) && !focused && !dirty;
  const alignRight = !props.multiline && (right || width >= 768);
  return <View style={styles.inputWrap}>
    <TextInput {...props} accessibilityLabel={label} placeholderTextColor={colors.muted}
      value={showZero ? '' : props.value} placeholder={showZero ? zeroLabel : props.placeholder}
      onFocus={(event) => { setFocused(true); props.onFocus?.(event); }}
      onBlur={(event) => { setFocused(false); props.onBlur?.(event); }}
      style={[styles.input, { color: colors.foreground, backgroundColor: dark ? `${input}4d` : 'transparent',
        borderColor: focused ? colors.accent : `${input}66`, textAlign: alignRight ? 'right' : 'left',
        opacity: props.editable === false ? .5 : 1 },
        props.multiline && styles.multiline, suffix ? { paddingRight: 44 } : undefined, props.style]} />
    {!!suffix && <Text pointerEvents="none" style={[styles.suffix, { color: colors.muted }]}>{suffix}</Text>}
  </View>;
}

export function AdminConfigSelect({ label, value, options, disabled, search, onChange, loadState }: {
  label: string; value: string; options: readonly SettingOption[]; disabled?: boolean; search?: boolean; onChange: (value: string) => void;
  loadState?: { error?: string; retry: () => void };
}) {
  const t = useSettingsText();
  const { colors, input, dark } = useMobileTheme();
  const { width } = useWindowDimensions();
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const optionLabel = options.find((option) => option.value === value)?.label ?? (value || t('请选择', 'Select'));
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
      }} style={[styles.select, {
        borderColor: `${input}66`, backgroundColor: dark ? `${input}4d` : 'transparent', opacity: disabled ? .5 : 1,
      }]}>
      <Text numberOfLines={1} style={[styles.selectText, { color: colors.foreground, textAlign: width >= 768 ? 'right' : 'left' }]}>{optionLabel}</Text>
      <ChevronDown size={14} color={colors.muted} />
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
  const { colors } = useMobileTheme();
  return <View accessibilityLabel={label} accessibilityRole="tablist" style={[styles.tabs, { backgroundColor: colors.surface }]}>
    {options.map((option) => {
      const selected = value === option.value;
      return <Pressable key={option.value} accessibilityRole="tab" accessibilityState={{ selected, disabled }}
        disabled={disabled} onPress={() => onChange(option.value)} style={[styles.tab, {
          backgroundColor: selected ? colors.background : 'transparent', borderColor: selected ? colors.border : 'transparent',
        }]}>
        <Text numberOfLines={1} style={[styles.buttonText, { color: selected ? colors.foreground : colors.muted }]}>{option.label}</Text>
      </Pressable>;
    })}
  </View>;
}

export function AdminConfigButton({ label, disabled, primary, ghost, iconOnly, icon: Icon, onPress }: {
  label: string; disabled?: boolean; primary?: boolean; ghost?: boolean; iconOnly?: boolean;
  icon?: ComponentType<{ size: number; color: string }>; onPress: () => void;
}) {
  const { colors, input, dark } = useMobileTheme();
  const color = primary ? colors.background : ghost ? colors.muted : colors.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} hitSlop={4} style={({ pressed }) => [styles.button, iconOnly && styles.iconButton, {
    borderColor: primary || ghost ? 'transparent' : `${input}66`,
    backgroundColor: primary ? colors.accent : !ghost && dark ? `${input}4d` : 'transparent', opacity: disabled ? .5 : pressed ? .8 : 1,
  }]}>
    {Icon && <Icon size={14} color={color} />}
    {!iconOnly && <Text style={[styles.buttonText, { color }]}>{label}</Text>}
  </Pressable>;
}

export function AdminConfigDialog({ title, detail, children, actions, onClose, maxWidth = 512 }: {
  title: string; detail?: string; children: ReactNode; actions?: ReactNode; onClose: () => void; maxWidth?: number;
}) {
  const t = useSettingsText();
  const { colors, dark } = useMobileTheme();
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
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.dialogBody}>{children}</ScrollView>
          {actions != null && <View style={styles.dialogActions}>{actions}</View>}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  headingCopy: { flex: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  heading: { fontSize: 14, lineHeight: 20, fontWeight: '600', includeFontPadding: false },
  field: { gap: 8, minWidth: 0 },
  fieldCopy: { minWidth: 0 },
  labelLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  label: { fontSize: 14, lineHeight: 16, fontWeight: '500', includeFontPadding: false },
  hint: { fontSize: 11, lineHeight: 16, includeFontPadding: false },
  badge: { fontSize: 10, lineHeight: 13, includeFontPadding: false, borderWidth: 1, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 9 },
  stackedControl: { alignItems: 'flex-start' },
  fullControl: { alignSelf: 'stretch', gap: 6 },
  switch: { borderRadius: 20, justifyContent: 'center', paddingHorizontal: 1 },
  thumb: { borderRadius: 20 },
  checkboxRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  checkbox: { width: 16, height: 16, borderWidth: 1, borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  inputWrap: { alignSelf: 'stretch', justifyContent: 'center', minWidth: 0 },
  input: { height: 32, borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 4, fontSize: 12, lineHeight: 16, includeFontPadding: false },
  multiline: { height: 112, paddingVertical: 8, textAlignVertical: 'top' },
  suffix: { position: 'absolute', right: 12, fontSize: 12, includeFontPadding: false },
  select: { flexDirection: 'row', gap: 8, alignItems: 'center', height: 28, borderWidth: 1, borderRadius: 6, paddingHorizontal: 10 },
  selectText: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 16, includeFontPadding: false },
  optionList: { paddingVertical: 2 },
  option: { minHeight: 30, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 8, borderRadius: 4 },
  emptyOption: { paddingHorizontal: 8, paddingVertical: 9 },
  tabs: { alignSelf: 'stretch', flexDirection: 'row', height: 32, borderRadius: 6, padding: 3 },
  tab: { flex: 1, minWidth: 0, alignItems: 'center', justifyContent: 'center', borderRadius: 4, borderWidth: 1, paddingHorizontal: 4 },
  button: { height: 28, borderWidth: 1, alignSelf: 'flex-start', paddingHorizontal: 10, borderRadius: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  iconButton: { paddingHorizontal: 0, width: 28 },
  buttonText: { fontSize: 12, lineHeight: 16, includeFontPadding: false, fontWeight: '500' },
  overlay: { flex: 1 },
  dialogPosition: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 },
  dialog: { width: '100%', maxHeight: '100%', borderRadius: 8, borderWidth: 1, overflow: 'hidden' },
  dialogHeader: { padding: 16, paddingEnd: 40, gap: 5 },
  dialogTitle: { fontSize: 16, fontWeight: '600', lineHeight: 20, includeFontPadding: false },
  dialogClose: { position: 'absolute', top: 16, right: 16 },
  dialogBody: { paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  dialogActions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', paddingHorizontal: 16, paddingBottom: 16, gap: 8 },
});
