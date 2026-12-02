import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder } from 'react-native';

export type PaperPosition = 'reading' | 'split' | 'overview';
const positions: PaperPosition[] = ['reading', 'split', 'overview'];

export function useQuestionSheet(height: number, initial: PaperPosition) {
  const [position, setPosition] = useState(initial);
  const coordinate = useCallback((value: PaperPosition) => {
    const rail = Math.min(100, height * 0.25);
    if (value === 'reading') return rail;
    if (value === 'overview') return Math.max(rail, height - Math.max(100, height * 0.18));
    return Math.max(rail, height * 0.44);
  }, [height]);
  const top = useRef(new Animated.Value(coordinate(initial))).current;
  const current = useRef(coordinate(initial));
  const start = useRef(0);
  const target = useRef(position);
  const snap = useCallback((next: PaperPosition) => {
    target.current = next;
    setPosition(next);
    Animated.spring(top, { toValue: coordinate(next), damping: 27, stiffness: 270, mass: 0.8,
      overshootClamping: true, useNativeDriver: false }).start();
  }, [coordinate, top]);
  useEffect(() => {
    const value = coordinate(target.current);
    top.setValue(value);
    current.current = value;
    const listener = top.addListener(({ value }) => { current.current = value; });
    return () => { top.stopAnimation(); top.removeListener(listener); };
  }, [coordinate, top]);
  const gesture = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderGrant: () => { top.stopAnimation(); start.current = current.current; },
    onPanResponderMove: (_, g) => top.setValue(Math.min(coordinate('overview'), Math.max(coordinate('reading'), start.current + g.dy))),
    onPanResponderRelease: (_, g) => {
      const projected = current.current + Math.max(-140, Math.min(140, g.vy * 150));
      let nearest = positions.reduce((a, b) => Math.abs(coordinate(a) - projected) < Math.abs(coordinate(b) - projected) ? a : b);
      if (nearest === target.current && Math.abs(g.dy) > 44) {
        nearest = positions[Math.max(0, Math.min(positions.length - 1, positions.indexOf(target.current) + Math.sign(g.dy)))];
      }
      snap(nearest);
    },
    onPanResponderTerminate: () => snap(target.current),
  }), [coordinate, snap, top]);
  return { position, top, visible: coordinate(position), snap, gesture };
}
