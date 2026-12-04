import { X } from 'lucide-react-native';
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { AccessibilityInfo, Animated, Easing, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSettingsText } from '../settings/controls';
import { AndroidSystemBars } from '../system/android-system-bars';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminRefreshScrollView } from './AdminRefreshScrollView';

export type AdminEditorOverlayHandle = { close: (afterClose?: () => void) => void };

export function AdminEditorOverlay({ ref, title, children, footer, onClose, side = false, width = 480, disabled }: {
  ref?: Ref<AdminEditorOverlayHandle>; title: string; children: ReactNode; footer?: ReactNode; onClose: () => void;
  side?: boolean; width?: number; disabled?: boolean;
}) {
  const t = useSettingsText();
  const { colors, dark } = useMobileTheme();
  const { width: viewport } = useWindowDimensions();
  const maxWidth = side && viewport < 640 ? undefined : width;
  const travel = Math.min(viewport - 24, maxWidth ?? viewport) + 12;
  const progress = useRef(new Animated.Value(side ? 0 : 1)).current;
  const closing = useRef(false);
  const [exiting, setExiting] = useState(false);
  const reduced = useRef(false);
  useEffect(() => {
    if (!side) return;
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (active) reduced.current = value; }, () => {});
    const listener = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => { reduced.current = value; });
    return () => { active = false; listener.remove(); progress.stopAnimation(); };
  }, [side, progress]);
  const slide = useCallback((open: boolean, complete?: () => void) => {
    Animated.timing(progress, { toValue: open ? 1 : 0, duration: reduced.current ? 0 : open ? 500 : 300,
      easing: Easing.bezier(.42, 0, .58, 1), useNativeDriver: true, isInteraction: false,
    }).start(({ finished }) => { if (finished) complete?.(); });
  }, [progress]);
  const close = (afterClose = onClose) => {
    if (closing.current) return;
    closing.current = true;
    if (side) {
      setExiting(true);
      slide(false, afterClose);
    }
    else afterClose();
  };
  useImperativeHandle(ref, () => ({ close }));
  const dismiss = () => { if (!disabled) close(); };
  return <Modal visible transparent animationType={side ? 'none' : 'fade'} onShow={() => { if (side && !closing.current) slide(true); }}
    onRequestClose={dismiss} statusBarTranslucent navigationBarTranslucent>
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim, opacity: progress }]} />
    <SafeAreaView style={styles.viewport}>
      <AndroidSystemBars dark={dark} />
      <Pressable style={StyleSheet.absoluteFill} onPress={dismiss} accessible={false} />
      <KeyboardAvoidingView pointerEvents="box-none" behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.position, side && styles.side]}>
        <Animated.View pointerEvents={exiting ? 'none' : 'auto'} accessibilityElementsHidden={exiting}
          importantForAccessibility={exiting ? 'no-hide-descendants' : 'auto'} accessibilityViewIsModal style={[styles.panel, side && styles.sheet,
          { backgroundColor: colors.background, borderColor: colors.border, maxWidth },
          side && { transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [travel, 0] }) }] }]}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{title}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('关闭', 'Close')} onPress={dismiss} disabled={disabled} hitSlop={6}
              style={({ pressed }) => [styles.close, { backgroundColor: pressed ? colors.bubble : 'transparent', opacity: disabled ? .45 : 1 }]}>
              <X size={16} strokeWidth={1.6} color={colors.subtle} />
            </Pressable>
          </View>
          <AdminRefreshScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled showsVerticalScrollIndicator={side}
            style={side ? styles.sheetContents : styles.dialogContents} contentContainerStyle={styles.content}>{children}</AdminRefreshScrollView>
          {footer && <View style={[styles.footer, { borderColor: side ? colors.border : 'transparent' }]}>{footer}</View>}
        </Animated.View>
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
  sheetContents: { flex: 1, minHeight: 0 },
  content: { gap: 12, paddingHorizontal: 16, paddingVertical: 8 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center',
    gap: 8, borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 12 },
});
