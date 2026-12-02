import * as SecureStore from 'expo-secure-store';
import { Check, ChevronDown, X } from 'lucide-react-native';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View,
  type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AndroidSystemBars } from '../system/android-system-bars';
import { useMobileTheme } from '../theme/mobile-theme';
import { MobileSwitch } from '../theme/mobile-switch';
import { messageFor } from './api';

export const SettingsLocale = createContext(false);
export const toastPositions = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'] as const;
type ToastPosition = typeof toastPositions[number];
const toastPositionKey = 'deeix.mobile.toast-position';
const ToastContext = createContext({
  position: 'top-right' as ToastPosition,
  show: (_message: string) => {},
  save: async (_value: ToastPosition) => {},
});

export function useSettingsToast() {
  return useContext(ToastContext);
}

export function SettingsToastProvider({ children }: { children: ReactNode }) {
  const { colors } = useMobileTheme();
  const [position, setPosition] = useState<ToastPosition>('top-right');
  const [message, setMessage] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const saved = useRef(false);
  useEffect(() => {
    let active = true;
    void SecureStore.getItemAsync(toastPositionKey).then((value) => {
      const restored = toastPositions.find((entry) => entry === value);
      if (active && !saved.current && restored) setPosition(restored);
    }).catch(() => {});
    return () => { active = false; clearTimeout(timer.current); };
  }, []);
  const show = useCallback((value: string) => {
    clearTimeout(timer.current);
    setMessage(value);
    timer.current = setTimeout(() => setMessage(''), 2400);
  }, []);
  const save = useCallback(async (value: ToastPosition) => {
    saved.current = true;
    await SecureStore.setItemAsync(toastPositionKey, value);
    setPosition(value);
  }, []);
  const context = useMemo(() => ({ position, show, save }), [position, show, save]);
  const center = position.endsWith('center');
  return <ToastContext.Provider value={context}>
    <View style={{ flex: 1 }}>
      {children}
      {!!message && <View pointerEvents="none" style={[styles.toastPosition, position.startsWith('top') ? { top: 10 } : { bottom: 12 },
        center ? { left: 12, right: 12, alignItems: 'center' } : position.endsWith('left') ? { left: 12 } : { right: 12 }]}>
        <View accessibilityLiveRegion="polite" style={[styles.toast, { backgroundColor: colors.surface, borderColor: colors.border }]}>
          <Check size={16} color={colors.accent} />
          <Text style={[styles.label, { color: colors.foreground }]}>{message}</Text>
        </View>
      </View>}
    </View>
  </ToastContext.Provider>;
}

export function useSettingsText() {
  const english = useContext(SettingsLocale);
  return (zh: string, en: string) => english ? en : zh;
}

export function SettingGroup({ title, children }: { title: string; children: ReactNode }) {
  const { colors } = useMobileTheme();
  return <View style={[styles.group, { borderColor: colors.border }]}>
    <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground }]}>{title}</Text>
    {children}
  </View>;
}

export function SettingNote({ children, error = false }: { children: ReactNode; error?: boolean }) {
  const { colors } = useMobileTheme();
  return <Text accessibilityLiveRegion={error ? 'polite' : 'none'} style={{ color: error ? colors.danger : colors.subtle, fontSize: 13, lineHeight: 19 }}>{children}</Text>;
}

export function SettingItem({ title, detail, children }: { title: string; detail?: string; children?: ReactNode }) {
  const { colors } = useMobileTheme();
  return <View style={[styles.item, { borderColor: colors.border }]}>
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text style={[styles.label, { color: colors.foreground }]}>{title}</Text>
      {!!detail && <SettingNote>{detail}</SettingNote>}
    </View>
    {children}
  </View>;
}

export function SettingActions({ children }: { children: ReactNode }) {
  return <View style={styles.actions}>{children}</View>;
}

export function SettingButton({ label, onPress, disabled, primary, danger }: {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean; danger?: boolean;
}) {
  const { colors } = useMobileTheme();
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [
    styles.button, { borderColor: danger ? colors.danger : colors.border,
      backgroundColor: primary ? colors.accentSurface : colors.surface, opacity: disabled ? .45 : pressed ? .65 : 1 },
  ]}>
    <Text style={{ color: danger ? colors.danger : colors.foreground, fontSize: 13, fontWeight: '600' }}>{label}</Text>
  </Pressable>;
}

export function SettingInput({ label, ...props }: TextInputProps & { label: string }) {
  const { colors } = useMobileTheme();
  return <View style={{ gap: 5 }}>
    <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>
    <TextInput {...props} accessibilityLabel={label} placeholderTextColor={colors.muted} style={[
      styles.input, { color: colors.foreground, backgroundColor: colors.surface, borderColor: colors.border },
      props.multiline && styles.multiline, props.style,
    ]} />
  </View>;
}

export function SettingSwitch({ label, detail, value, onChange, disabled }: {
  label: string; detail?: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean;
}) {
  return <SettingItem title={label} detail={detail}>
    <MobileSwitch label={label} value={value} onChange={onChange} disabled={disabled} />
  </SettingItem>;
}

export function SettingDialog({ title, children, onClose, maxWidth, workspace, description, footer }: {
  title: string; children: ReactNode; onClose: () => void; maxWidth?: number; workspace?: boolean; description?: string; footer?: ReactNode;
}) {
  const t = useSettingsText();
  const { colors, dark } = useMobileTheme();
  return <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
    <SafeAreaView style={[styles.overlay, { backgroundColor: workspace ? '#00000080' : colors.scrim }]}>
      <AndroidSystemBars dark={dark} />
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalPosition}>
        {workspace && <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />}
        <View accessibilityViewIsModal style={[styles.modal, workspace && styles.workspaceModal,
          { backgroundColor: colors.background, borderColor: workspace ? colors.border + '99' : colors.border }, maxWidth !== undefined && { maxWidth }]}>
          {workspace ? (
            <ScrollView style={styles.modalScroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.workspaceModalContent}>
              <View style={styles.workspaceModalHeader}>
                <Text accessibilityRole="header" style={[styles.workspaceModalTitle, { color: colors.foreground }]}>{title}</Text>
                {description && <Text style={[styles.workspaceModalDescription, { color: colors.muted }]}>{description}</Text>}
              </View>
              {children}
            </ScrollView>
          ) : (
            <>
              <View style={styles.modalHeader}>
                <Text accessibilityRole="header" style={[styles.heading, { color: colors.foreground, flex: 1 }]}>{title}</Text>
                <Pressable accessibilityRole="button" accessibilityLabel={t('关闭', 'Close')} onPress={onClose} hitSlop={8}>
                  <X size={21} color={colors.subtle} />
                </Pressable>
              </View>
              <ScrollView style={styles.modalScroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.modalContent}>{children}</ScrollView>
            </>
          )}
          {footer && <View style={styles.dialogFooter}>{footer}</View>}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

export type SettingOption<T extends string = string> = { value: T; label: string };

export function SettingPicker<T extends string>({ label, value, options, onChange, disabled, search }: {
  label: string; value: T; options: readonly SettingOption<T>[]; onChange: (value: T) => void; disabled?: boolean; search?: boolean;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(60);
  const current = options.find((option) => option.value === value);
  const filtered = query.trim() ? options.filter((option) => (option.label + option.value).toLowerCase().includes(query.trim().toLowerCase())) : options;
  return <SettingItem title={label}>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityValue={{ text: current?.label ?? value }}
      disabled={disabled} onPress={() => { setQuery(''); setLimit(60); setOpen(true); }}
      style={[styles.picker, { borderColor: colors.border, backgroundColor: colors.surface, opacity: disabled ? .45 : 1 }]}>
      <Text numberOfLines={1} style={{ color: colors.foreground, flexShrink: 1 }}>{current?.label ?? (value || '—')}</Text>
      <ChevronDown size={15} color={colors.subtle} />
    </Pressable>
    {open && <SettingDialog title={label} onClose={() => setOpen(false)}>
      {search && <SettingInput label={t('搜索', 'Search')} value={query} onChangeText={(value) => { setQuery(value); setLimit(60); }} autoCapitalize="none" />}
      {!filtered.length && <SettingNote>{t('没有匹配的选项', 'No matching options')}</SettingNote>}
      {filtered.slice(0, limit).map((option) => <Pressable key={option.value} accessibilityRole="button" accessibilityState={{ selected: option.value === value }}
        style={[styles.item, { borderColor: colors.border }]} onPress={() => { setOpen(false); onChange(option.value); }}>
        <Text style={{ flex: 1, color: colors.foreground }}>{option.label}</Text>
        {option.value === value && <Check size={17} color={colors.accent} />}
      </Pressable>)}
      {filtered.length > limit && <SettingButton label={t('显示更多选项', 'Show more options')} onPress={() => setLimit(limit + 60)} />}
    </SettingDialog>}
  </SettingItem>;
}

export function ResourceState({ error, retry }: { error?: string; retry: () => void }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  return error ? <View style={{ gap: 8, alignItems: 'flex-start' }}>
    <SettingNote error>{error}</SettingNote><SettingButton label={t('重试', 'Retry')} onPress={retry} />
  </View> : <ActivityIndicator color={colors.accent} style={{ alignSelf: 'flex-start', paddingVertical: 10 }} />;
}

export function useSettingAction() {
  const active = useRef(false);
  const [state, setState] = useState<{ busy: boolean; error?: string; success?: string }>({ busy: false });
  const run = async (action: () => Promise<unknown>, success?: string) => {
    if (active.current) return;
    active.current = true;
    setState({ busy: true });
    try {
      await action();
      setState({ busy: false, success });
    } catch (error) {
      setState({ busy: false, error: messageFor(error) });
    } finally {
      active.current = false;
    }
  };
  return { ...state, run };
}

export function ActionState({ state }: { state: ReturnType<typeof useSettingAction> }) {
  const t = useSettingsText();
  if (state.busy) return <SettingNote>{t('正在处理…', 'Working…')}</SettingNote>;
  return state.error ? <SettingNote error>{state.error}</SettingNote> : state.success ? <SettingNote>{state.success}</SettingNote> : null;
}

export function confirmSetting(title: string, detail: string, labels: { cancel: string; confirm: string }, onConfirm: () => void) {
  Alert.alert(title, detail, [{ text: labels.cancel, style: 'cancel' }, { text: labels.confirm, style: 'destructive', onPress: onConfirm }]);
}

const styles = StyleSheet.create({
  group: { gap: 10, paddingTop: 15, paddingBottom: 20, borderBottomWidth: StyleSheet.hairlineWidth },
  heading: { fontSize: 17, fontWeight: '600', paddingBottom: 3 },
  label: { fontSize: 14, fontWeight: '500' },
  item: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 46, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 6 },
  input: { borderWidth: 1, borderRadius: 8, minHeight: 42, paddingVertical: 9, paddingHorizontal: 12, fontSize: 14 },
  multiline: { minHeight: 85, textAlignVertical: 'top' },
  button: { minHeight: 42, paddingHorizontal: 12, paddingVertical: 7, borderWidth: 1, borderRadius: 8, justifyContent: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingVertical: 4 },
  picker: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, minHeight: 42, maxWidth: '63%' },
  overlay: { flex: 1 },
  modalPosition: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 22 },
  modal: { width: '100%', maxWidth: 560, maxHeight: '100%', borderWidth: 1, borderRadius: 13, overflow: 'hidden' },
  modalHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 15, paddingBottom: 8, gap: 8 },
  modalContent: { padding: 16, paddingTop: 4, gap: 10 },
  modalScroll: { flexShrink: 1, minHeight: 0 },
  workspaceModal: { borderRadius: 8 },
  workspaceModalContent: { padding: 20, gap: 16 },
  workspaceModalHeader: { gap: 6 },
  workspaceModalTitle: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  workspaceModalDescription: { fontSize: 12, lineHeight: 20 },
  dialogFooter: { flexShrink: 0, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center',
    paddingHorizontal: 20, paddingBottom: 16, paddingTop: 4, gap: 8 },
  toastPosition: { position: 'absolute', maxWidth: '94%' },
  toast: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 10,
    borderRadius: 8, borderWidth: 1, elevation: 2 },
});
