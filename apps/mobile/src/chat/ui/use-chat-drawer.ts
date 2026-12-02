import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing } from 'react-native';

type DrawerPhase = 'closed' | 'moving' | 'open';

export type ChatDrawerPanel = {
  width: number;
  visible: boolean;
  interactive: boolean;
  translateX: Animated.AnimatedInterpolation<number>;
};

const drawerEasing = Easing.bezier(0.2, 0.7, 0.25, 1);

export function useChatDrawer(enabled: boolean, open: boolean, width: number) {
  const [progress] = useState(() => new Animated.Value(0));
  const [reduceMotion, setReduceMotion] = useState(true);
  const [phase, setPhase] = useState<DrawerPhase>('closed');
  const currentPhase = useRef<DrawerPhase>('closed');

  useEffect(() => {
    let awaitingSetting = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (awaitingSetting) setReduceMotion(value);
    }, () => {});
    const listener = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      awaitingSetting = false;
      setReduceMotion(value);
    });
    return () => { awaitingSetting = false; listener.remove(); };
  }, []);

  useLayoutEffect(() => {
    const destination = enabled && open ? 'open' : 'closed';
    const toValue = destination === 'open' ? 1 : 0;
    const updatePhase = (next: DrawerPhase) => {
      currentPhase.current = next;
      setPhase(next);
    };
    if (!enabled || reduceMotion) {
      progress.setValue(toValue);
      updatePhase(destination);
      return;
    }
    if (currentPhase.current === destination) return;

    updatePhase('moving');
    const motion = Animated.timing(progress, { toValue, duration: 250, easing: drawerEasing, useNativeDriver: true, isInteraction: false });
    let current = true;
    motion.start(({ finished }) => { if (finished && current) updatePhase(destination); });
    return () => { current = false; motion.stop(); };
  }, [enabled, open, progress, reduceMotion]);

  const translateX = useMemo(() => progress.interpolate({ inputRange: [0, 1], outputRange: [-width, 0] }), [progress, width]);
  const mainX = useMemo(() => progress.interpolate({ inputRange: [0, 1], outputRange: [0, width] }), [progress, width]);
  const panel: ChatDrawerPanel = {
    width, translateX,
    visible: enabled && (open || phase !== 'closed'),
    interactive: enabled && open && phase === 'open',
  };
  return { panel, progress, mainX };
}
