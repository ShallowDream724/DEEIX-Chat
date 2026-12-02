import { X } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSettingsText } from '../settings/controls';
import { AndroidSystemBars } from '../system/android-system-bars';
import { useMobileTheme } from '../theme/mobile-theme';

export function AdminEditorOverlay({ title, children, footer, onClose, side = false, width = 480, disabled }: {
  title: string; children: ReactNode; footer?: ReactNode; onClose: () => void; side?: boolean; width?: number; disabled?: boolean;
}) {
  const t = useSettingsText();
  const { colors, dark } = useMobileTheme();
  const dismiss = () => { if (!disabled) onClose(); };
  return <Modal visible transparent animationType="fade" onRequestClose={dismiss} statusBarTranslucent navigationBarTranslucent>
    <SafeAreaView style={styles.viewport}>
      <AndroidSystemBars dark={dark} />
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]} onPress={dismiss} accessible={false} />
      <KeyboardAvoidingView pointerEvents="box-none" behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.position, side && styles.side]}>
        <View accessibilityViewIsModal style={[styles.panel, side && styles.sheet,
          { backgroundColor: colors.background, borderColor: colors.border, maxWidth: width }]}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('关闭', 'Close')} onPress={dismiss} disabled={disabled} hitSlop={6}
              style={({ pressed }) => [styles.close, { backgroundColor: pressed ? colors.bubble : 'transparent', opacity: disabled ? .45 : 1 }]}>
              <X size={16} strokeWidth={1.6} color={colors.subtle} />
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled showsVerticalScrollIndicator={false}
            style={!side && styles.dialogContents} contentContainerStyle={styles.content}>{children}</ScrollView>
          {footer && <View style={[styles.footer, { borderColor: side ? colors.border : 'transparent' }]}>{footer}</View>}
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  </Modal>;
}

const styles = StyleSheet.create({
  viewport: { flex: 1 },
  position: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 12 },
  side: { alignItems: 'flex-end' },
  panel: { width: '100%', maxHeight: '86%', minHeight: 0, borderRadius: 10, borderWidth: 1, overflow: 'hidden' },
  sheet: { height: '100%', maxHeight: '100%', borderRadius: 24 },
  header: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 16, paddingVertical: 12 },
  title: { flex: 1, minWidth: 0, fontSize: 16, lineHeight: 22, fontWeight: '600' },
  close: { width: 26, height: 26, alignItems: 'center', justifyContent: 'center', borderRadius: 5 },
  dialogContents: { flexGrow: 0 },
  content: { gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center',
    gap: 8, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 12 },
});
