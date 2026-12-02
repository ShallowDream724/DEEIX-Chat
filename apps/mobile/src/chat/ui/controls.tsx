import { X, type LucideIcon } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type AccessibilityRole, type AccessibilityState, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSystemBars } from '../../system/android-system-bars';
import { useChatTheme, type ChatTheme } from './theme';

export function IconButton({ icon: Icon, label, onPress, colors, size = 40, iconSize = 19, disabled, accessibilityState, color, style, hitSlop }: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  colors: ChatTheme;
  size?: number;
  iconSize?: number;
  disabled?: boolean;
  accessibilityState?: AccessibilityState;
  color?: string;
  style?: ViewStyle;
  hitSlop?: number;
}) {
  return (
    <Pressable accessible accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
      accessibilityState={{ ...accessibilityState, disabled }} onPress={onPress} hitSlop={hitSlop}
      style={({ pressed }) => [styles.icon, { width: size, height: size, opacity: disabled ? 0.4 : 1, backgroundColor: pressed ? colors.bubble : 'transparent' }, style]}>
      <Icon color={color ?? colors.muted} size={iconSize} strokeWidth={1.75} accessible={false} />
    </Pressable>
  );
}

export function TextButton({ label, onPress, colors, disabled, primary, danger }: {
  label: string; onPress: () => void; colors: ChatTheme; disabled?: boolean; primary?: boolean; danger?: boolean;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.textButton, { backgroundColor: primary ? colors.foreground : pressed ? colors.bubble : 'transparent', opacity: disabled ? 0.44 : pressed && primary ? 0.82 : 1 }]}>
      <Text style={{ color: primary ? colors.inverse : danger ? colors.danger : colors.foreground, fontSize: 14, fontWeight: '500' }}>{label}</Text>
    </Pressable>
  );
}

export type PanelAnchor = { x: number; y: number; width: number; height: number };

export function Panel({ title, colors, onClose, children, anchor, anchorWidth = 340, align = 'start' }: {
  title: string; colors: ChatTheme; onClose: () => void; children: ReactNode; anchor?: PanelAnchor; anchorWidth?: number; align?: 'start' | 'end';
}) {
  const insets = useSafeAreaInsets();
  const { dark } = useChatTheme();
  const dimensions = useWindowDimensions();
  let placement: ViewStyle | undefined;
  if (anchor) {
    const edge = 9;
    const right = dimensions.width - Math.max(insets.right, edge);
    const bottom = dimensions.height - Math.max(insets.bottom, edge);
    const left = Math.max(insets.left, edge);
    const top = Math.max(insets.top, edge);
    const width = Math.min(anchorWidth, right - left);
    const above = Math.max(0, anchor.y - top - 4);
    const below = Math.max(0, bottom - anchor.y - anchor.height - 4);
    const opensBelow = below >= Math.min(above, anchorWidth < 280 ? 235 : 475);
    const x = align === 'start' ? anchor.x : anchor.x + anchor.width - width;
    if (Math.max(above, below) >= 155) placement = {
      position: 'absolute', width, left: Math.max(left, Math.min(x, right - width)), maxHeight: opensBelow ? below : above,
      ...(opensBelow ? { top: anchor.y + anchor.height + 4 } : { bottom: dimensions.height - anchor.y + 4 }),
    };
  }
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={[styles.modal, { backgroundColor: placement ? 'transparent' : colors.scrim, paddingBottom: Math.max(insets.bottom, 10), paddingTop: Math.max(insets.top, 10), paddingLeft: Math.max(insets.left, 14), paddingRight: Math.max(insets.right, 14) }]}>
        <AndroidSystemBars dark={dark} />
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <View accessibilityViewIsModal style={[styles.panel, { backgroundColor: colors.surface, borderColor: colors.border }, placement && styles.anchored, placement]}>
          <View style={styles.panelHeader}>
            <Text accessibilityRole="header" numberOfLines={2} style={[styles.panelTitle, { color: colors.foreground }]}>{title}</Text>
            <IconButton icon={X} label="关闭" colors={colors} size={40} onPress={onClose} />
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" bounces={false} contentContainerStyle={styles.panelContent}>{children}</ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function MenuRow({ icon: Icon, label, onPress, colors, danger = false, disabled, tail, accessibilityState, accessibilityRole = 'button', sidebar, iconBackground }: {
  icon?: LucideIcon; label: string; onPress: () => void; colors: ChatTheme; danger?: boolean; disabled?: boolean; tail?: ReactNode;
  accessibilityState?: AccessibilityState;
  accessibilityRole?: AccessibilityRole;
  sidebar?: 'navigation' | 'secondary';
  iconBackground?: string;
}) {
  const navigation = sidebar === 'navigation';
  const tint = danger ? colors.danger : sidebar === 'secondary' ? colors.subtle : colors.foreground;
  const icon = Icon && <Icon size={sidebar ? 16 : 17} strokeWidth={sidebar ? 1.6 : 1.7} color={tint} accessible={false} />;
  return (
    <Pressable accessibilityRole={accessibilityRole} onPress={onPress} disabled={disabled} accessibilityState={accessibilityState}
      style={({ pressed }) => [
        styles.menuRow, sidebar && styles.sidebarRow, navigation && styles.sidebarNavRow,
        { backgroundColor: pressed ? colors.bubble : 'transparent', opacity: disabled ? 0.4 : 1 },
      ]}>
      {navigation && icon ? <View style={styles.sidebarIconSlot}>
        {iconBackground ? <View style={[styles.sidebarIconBackground, { backgroundColor: iconBackground }]}>{icon}</View> : icon}
      </View> : icon}
      <Text numberOfLines={2} style={[styles.menuLabel, sidebar && styles.sidebarLabel,
        sidebar === 'secondary' && styles.sidebarSecondaryLabel, { color: tint }]}>{label}</Text>
      {navigation && tail ? <View style={styles.sidebarTail}>{tail}</View> : tail}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  icon: { alignItems: 'center', justifyContent: 'center', borderRadius: 8 },
  textButton: { minHeight: 40, paddingHorizontal: 12, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  modal: { flex: 1, justifyContent: 'flex-end', alignItems: 'center' },
  panel: { width: '100%', maxWidth: 450, maxHeight: '90%', borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, padding: 10 },
  anchored: { borderRadius: 13, elevation: 6, boxShadow: '0 4px 16px #1a161d24' },
  panelHeader: { flexDirection: 'row', alignItems: 'center', paddingLeft: 8 },
  panelTitle: { flex: 1, fontSize: 16, fontWeight: '600' },
  panelContent: { paddingVertical: 3 },
  menuRow: { minHeight: 45, paddingHorizontal: 10, alignItems: 'center', flexDirection: 'row', gap: 10, borderRadius: 8 },
  menuLabel: { flex: 1, fontSize: 14 },
  sidebarRow: { minHeight: 32, paddingHorizontal: 8, paddingVertical: 2, gap: 8, borderRadius: 6 },
  sidebarNavRow: { paddingHorizontal: 0, columnGap: 4 },
  sidebarLabel: { minWidth: 0, lineHeight: 20, includeFontPadding: false },
  sidebarSecondaryLabel: { fontSize: 12, lineHeight: 16 },
  sidebarIconSlot: { width: 32, alignItems: 'center', justifyContent: 'center' },
  sidebarIconBackground: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  sidebarTail: { width: 32, alignItems: 'center', justifyContent: 'center' },
});
