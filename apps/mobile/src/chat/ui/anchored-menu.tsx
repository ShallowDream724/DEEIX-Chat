import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { placeAnchor } from '../../system/anchor-placement';
import { AnchoredOverlay } from '../../system/anchored-overlay';
import type { ChatTheme } from './theme';

export function AnchoredMenu({ getAnchor, stage, dark, colors, onClose, onBack, children, minTriggerWidth, preferredSide }: {
  getAnchor: () => View | null; stage: string; dark: boolean; colors: ChatTheme; onClose: () => void; onBack?: () => void;
  children: ReactNode; minTriggerWidth?: number; preferredSide?: 'above' | 'below';
}) {
  const { fontScale } = useWindowDimensions();
  const [content, setContent] = useState<{ stage: string; height: number }>();
  const measured = content?.stage === stage;

  return <AnchoredOverlay getAnchor={getAnchor} dark={dark} onClose={onClose} onBack={onBack}>
    {(frame, insets) => {
      const defaultWidth = Math.max(218, 175 * fontScale);
      const placement = placeAnchor(frame, insets, {
        width: minTriggerWidth === undefined ? defaultWidth : Math.max(frame.width, minTriggerWidth),
        preferredHeight: measured ? content.height : 218,
        preferredSide,
        allowBeside: minTriggerWidth === undefined,
      });
      // Sub-pixel rounding can leave a fitting menu a pixel short, which still shows Android's scrollbar.
      const scrollable = measured && placement !== undefined && content.height > placement.maxHeight + 1;
      return placement && <View accessibilityViewIsModal accessibilityRole="menu" accessibilityElementsHidden={!measured}
        importantForAccessibility={measured ? 'auto' : 'no-hide-descendants'} pointerEvents={measured ? 'auto' : 'none'}
        style={[styles.anchored, { backgroundColor: colors.surface, borderColor: colors.border, opacity: measured ? 1 : 0 }, placement]}>
        <ScrollView key={stage} bounces={false} keyboardShouldPersistTaps="handled" style={styles.menuScroll}
          showsVerticalScrollIndicator={scrollable} scrollEnabled={!measured || scrollable} contentContainerStyle={styles.menuContent}
          onContentSizeChange={(_, height) => setContent({ stage, height: height + 2 * StyleSheet.hairlineWidth })}>{children}</ScrollView>
      </View>;
    }}
  </AnchoredOverlay>;
}

const styles = StyleSheet.create({
  anchored: { position: 'absolute', borderWidth: StyleSheet.hairlineWidth, borderRadius: 13, elevation: 8, boxShadow: '0 4px 16px #1a161d24' },
  // The scrollbar is drawn by the ScrollView itself, so it must clip to the menu's inner corner.
  menuScroll: { borderRadius: 13 - StyleSheet.hairlineWidth, overflow: 'hidden' },
  menuContent: { padding: 4 },
});
