import { requireNativeModule } from 'expo';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { findNodeHandle, Keyboard, Modal, Platform, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets, type EdgeInsets } from 'react-native-safe-area-context';
import type { AnchorFrame, AnchorRect } from './anchor-placement';
import { AndroidSystemBars } from './android-system-bars';

const android = Platform.OS === 'android' ? requireNativeModule<{
  measureOverlayAnchor(anchorTag: number, overlayTag: number): Promise<AnchorRect | null>;
}>('DeeixSystemBars') : null;

async function measureAnchor(anchor: View, overlay: View): Promise<AnchorRect | null> {
  if (android) {
    const anchorTag = findNodeHandle(anchor);
    const overlayTag = findNodeHandle(overlay);
    if (anchorTag === null || overlayTag === null) return null;
    return android.measureOverlayAnchor(anchorTag, overlayTag);
  }
  const frame = overlay.getBoundingClientRect();
  const rect = anchor.getBoundingClientRect();
  if (!frame.width || !frame.height || !rect.width || !rect.height) return null;
  return { x: rect.x - frame.x, y: rect.y - frame.y, width: rect.width, height: rect.height };
}

export function AnchoredOverlay({ getAnchor, dark, onClose, onBack = onClose, animationType = 'none', children }: {
  getAnchor: () => View | null; dark: boolean; onClose: () => void; onBack?: () => void;
  animationType?: 'none' | 'fade'; children: (frame: AnchorFrame, insets: EdgeInsets) => ReactNode;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const root = useRef<View>(null);
  const generation = useRef(0);
  const [frame, setFrame] = useState<AnchorRect>();
  const [viewport, setViewport] = useState<{ viewportWidth: number; viewportHeight: number }>();
  const [keyboardInset, setKeyboardInset] = useState(0);
  const measure = useCallback(() => {
    const overlay = root.current;
    const anchor = getAnchor();
    const revision = ++generation.current;
    if (!overlay || !anchor) return;
    void measureAnchor(anchor, overlay).then((next) => {
      if (next && revision === generation.current && root.current === overlay && getAnchor() === anchor) setFrame(next);
    }, () => {});
  }, [getAnchor]);
  useEffect(() => {
    const task = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(task);
  }, [height, width, insets.left, insets.right, insets.top, insets.bottom, keyboardInset, measure, viewport]);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', measure);
    const hide = Keyboard.addListener('keyboardDidHide', measure);
    return () => { show.remove(); hide.remove(); };
  }, [measure]);

  return <Modal transparent visible animationType={animationType} onShow={measure} onRequestClose={onBack}
    statusBarTranslucent navigationBarTranslucent supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}>
    <View ref={root} collapsable={false} style={styles.layer} onLayout={({ nativeEvent: { layout } }) => {
      // Absolute positioning uses Yoga's layout height, which can update before Android relayouts the dialog.
      setViewport((previous) => previous?.viewportWidth === layout.width && previous?.viewportHeight === layout.height
        ? previous : { viewportWidth: layout.width, viewportHeight: layout.height });
    }}>
      <AndroidSystemBars dark={dark} onKeyboardInset={setKeyboardInset} />
      <Pressable accessible={false} importantForAccessibility="no" onPress={onClose} style={StyleSheet.absoluteFill} />
      {frame && viewport && children({ ...frame, ...viewport }, { ...insets, bottom: insets.bottom + keyboardInset })}
    </View>
  </Modal>;
}

const styles = StyleSheet.create({ layer: { flex: 1 } });
