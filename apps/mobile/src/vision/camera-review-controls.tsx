import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { ChatTheme } from '../theme/mobile-theme';

export function ReviewButton({ label, icon, onPress, colors, kind = 'quiet', disabled }: {
  label: string;
  icon?: ReactNode;
  onPress: () => void;
  colors: ChatTheme;
  kind?: 'quiet' | 'outline' | 'primary' | 'selected';
  disabled?: boolean;
}) {
  const standalone = Boolean(icon);
  const textColor = kind === 'primary' ? colors.inverse : kind === 'selected' ? colors.accent : colors.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected: kind === 'selected' }}
    disabled={disabled} onPress={onPress} hitSlop={standalone ? 4 : undefined}
    style={({ pressed }) => [styles.button, standalone && styles.iconButton, {
      backgroundColor: kind === 'primary' ? colors.foreground : kind === 'selected' ? colors.accentSurface : pressed ? colors.bubble : 'transparent',
      borderColor: kind === 'outline' ? colors.border : 'transparent', opacity: disabled ? 0.38 : pressed ? 0.74 : 1,
    }]}>
    {icon ?? <Text numberOfLines={1} style={[styles.label, { color: textColor }]}>{label}</Text>}
  </Pressable>;
}

export function ReviewPager({ index, count, colors, onPage }: { index: number; count: number; colors: ChatTheme; onPage: (page: number) => void }) {
  if (count < 2) return null;
  return <View style={styles.pager}>
    <ReviewButton label="上一页" colors={colors} onPress={() => onPage(index - 1)} disabled={index === 0} />
    <Text accessibilityLabel={`第 ${index + 1} 页，共 ${count} 页`} style={[styles.position, { color: colors.muted }]}>{index + 1} / {count}</Text>
    <ReviewButton label="下一页" colors={colors} onPress={() => onPage(index + 1)} disabled={index === count - 1} />
  </View>;
}

const styles = StyleSheet.create({
  button: { minHeight: 40, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  iconButton: { width: 44, height: 44, paddingHorizontal: 0 },
  label: { fontWeight: '600', fontSize: 13 },
  pager: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  position: { textAlign: 'center', fontSize: 13, fontVariant: ['tabular-nums'] },
});
