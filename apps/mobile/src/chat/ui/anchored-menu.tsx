import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSystemBars } from '../../system/android-system-bars';
import type { PanelAnchor } from './controls';
import type { ChatTheme } from './theme';

type Bounds = { left: number; right: number; top: number; bottom: number };

export function placeAnchoredMenu(anchor: PanelAnchor, bounds: Bounds, preferredWidth: number, requiredHeight: number) {
  const gap = 4;
  const { left, right, top, bottom } = bounds;
  const width = Math.min(preferredWidth, right - left);
  const rowTop = Math.min(bottom, Math.max(top, anchor.y));
  const rowBottom = Math.min(bottom, Math.max(rowTop, anchor.y + anchor.height));
  const below = Math.max(0, bottom - rowBottom - gap);
  const above = Math.max(0, rowTop - top - gap);
  const start = anchor.x + 9;
  const edgeAligned = start + width <= right ? start : anchor.x + anchor.width - width;
  const alignedX = Math.min(Math.max(left, edgeAligned), right - width);

  if (below >= requiredHeight) return { width, left: alignedX, top: rowBottom + gap, maxHeight: below };
  if (above >= requiredHeight) return { width, left: alignedX, bottom: rowTop - gap, maxHeight: above };

  const sideRight = anchor.x + anchor.width + gap;
  const sideLeft = anchor.x - gap - width;
  const side = sideRight >= left && sideRight + width <= right ? sideRight : sideLeft >= left && sideLeft + width <= right ? sideLeft : undefined;
  const fullHeight = bottom - top;
  const fullHeightTop = Math.min(rowTop, bottom - Math.min(fullHeight, requiredHeight));
  if (side !== undefined) return { width, left: side, top: fullHeightTop, maxHeight: bottom - fullHeightTop };
  if (Math.max(above, below) < Math.min(112, requiredHeight)) return { width, left: alignedX, top: fullHeightTop, maxHeight: bottom - fullHeightTop };
  return below >= above
    ? { width, left: alignedX, top: rowBottom + gap, maxHeight: below }
    : { width, left: alignedX, bottom: rowTop - gap, maxHeight: above };
}

export function AnchoredMenu({ getAnchor, stage, dark, colors, onClose, onBack, children }: {
  getAnchor: () => View | null; stage: string; dark: boolean; colors: ChatTheme; onClose: () => void; onBack?: () => void; children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const dimensions = useWindowDimensions();
  const overlay = useRef<View>(null);
  const [frame, setFrame] = useState<PanelAnchor>();
  const [content, setContent] = useState<{ stage: string; height: number }>();
  const measure = useCallback(() => {
    const root = overlay.current;
    const row = getAnchor();
    if (!root || !row) return;
    root.measureInWindow((left, top, width, height) => {
      row.measureInWindow((x, y, rowWidth, rowHeight) => {
        if (width > 0 && height > 0 && rowWidth > 0 && rowHeight > 0 && row === getAnchor() && root === overlay.current) {
          setFrame({ x: x - left, y: y - top, width: rowWidth, height: rowHeight });
        }
      });
    });
  }, [getAnchor]);
  useEffect(() => {
    const task = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(task);
  }, [dimensions.width, dimensions.height, insets.top, insets.bottom, insets.left, insets.right, measure]);
  useEffect(() => {
    const listener = Keyboard.addListener('keyboardDidHide', measure);
    return () => listener.remove();
  }, [measure]);

  const [viewport, setViewport] = useState({ width: dimensions.width, height: dimensions.height });
  const edge = 8;
  const left = insets.left + edge;
  const right = Math.max(left, viewport.width - insets.right - edge);
  const top = insets.top + edge;
  const bottom = Math.max(top, viewport.height - insets.bottom - edge);
  const placement = frame && placeAnchoredMenu(frame, { left, right, top, bottom }, Math.max(218, 175 * dimensions.fontScale),
    content?.stage === stage ? content.height : 218);
  const { bottom: aboveAnchor, ...otherPosition } = placement || {};
  const position = aboveAnchor === undefined ? otherPosition : { ...otherPosition, bottom: viewport.height - aboveAnchor };
  return <Modal transparent visible animationType="none" onShow={measure} onRequestClose={onBack ?? onClose} statusBarTranslucent navigationBarTranslucent
    supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}>
    <View ref={overlay} collapsable={false} style={styles.overlay} onLayout={({ nativeEvent }) => {
      setViewport({ width: nativeEvent.layout.width, height: nativeEvent.layout.height });
      measure();
    }}>
      <AndroidSystemBars dark={dark} />
      <Pressable accessible={false} importantForAccessibility="no" onPress={onClose} style={StyleSheet.absoluteFill} />
      {placement && <View accessibilityViewIsModal accessibilityRole="menu" style={[styles.anchored, {
        backgroundColor: colors.surface, borderColor: colors.border,
      }, position]}>
        <ScrollView key={stage} bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.menuContent}
          onContentSizeChange={(_, height) => setContent({ stage, height })}>{children}</ScrollView>
      </View>}
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1 },
  anchored: { position: 'absolute', borderWidth: StyleSheet.hairlineWidth, borderRadius: 13, elevation: 8, boxShadow: '0 4px 16px #1a161d24' },
  menuContent: { padding: 4 },
});
