import { useEffect, useRef } from "react";
import { Animated, Easing, Pressable, StyleSheet, View } from "react-native";
import { useMobileTheme } from "./mobile-theme";

export function SwitchIndicator({ value, small = false }: { value: boolean; small?: boolean }) {
  const { colors, dark, input, primaryForeground } = useMobileTheme();
  const thumb = small ? 12 : 16;
  const position = useRef(new Animated.Value(value ? 1 : 0)).current;
  const previous = useRef(value);
  useEffect(() => {
    if (previous.current === value) return;
    previous.current = value;
    const motion = Animated.timing(position, {
      toValue: value ? 1 : 0, duration: 140, easing: Easing.out(Easing.ease), useNativeDriver: true, isInteraction: false,
    });
    motion.start();
    return () => motion.stop();
  }, [position, value]);
  return <View pointerEvents="none" style={[styles.track, {
    width: small ? 24 : 32, height: thumb + 2,
    backgroundColor: value ? colors.accent : dark ? input + "cc" : input,
  }]}>
    <Animated.View style={[styles.thumb, {
      width: thumb, height: thumb, backgroundColor: dark ? (value ? primaryForeground : colors.foreground) : colors.background,
      transform: [{ translateX: position.interpolate({ inputRange: [0, 1], outputRange: [0, small ? 10 : 14] }) }],
    }]} />
  </View>;
}

export function MobileSwitch({ label, value, disabled, small, onChange }: {
  label: string; value: boolean; onChange: (next: boolean) => void; disabled?: boolean; small?: boolean;
}) {
  return <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value, disabled }}
    disabled={disabled} onPress={() => onChange(!value)} hitSlop={4}
    style={({ pressed }) => [styles.target, { opacity: disabled ? .5 : pressed ? .84 : 1 }]}>
    <SwitchIndicator value={value} small={small} />
  </Pressable>;
}

const styles = StyleSheet.create({
  target: { minHeight: 32, minWidth: 32, alignItems: "center", justifyContent: "center", flexShrink: 0 },
  track: { borderRadius: 12, justifyContent: "center", paddingHorizontal: 1 },
  thumb: { borderRadius: 10 },
});
