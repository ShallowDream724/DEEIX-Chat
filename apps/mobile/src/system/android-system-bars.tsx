import { requireNativeView } from "expo";
import { useCallback } from "react";
import { Platform, StyleSheet, type NativeSyntheticEvent, type ViewProps } from "react-native";

type KeyboardInsetEvent = NativeSyntheticEvent<{ height: number }>;
type NativeProps = ViewProps & {
  dark: boolean;
  reportKeyboardInset: boolean;
  onKeyboardInsetChange?: (event: KeyboardInsetEvent) => void;
};

const NativeSystemBars = Platform.OS === "android" ? requireNativeView<NativeProps>("DeeixSystemBars") : null;

export function AndroidSystemBars({ dark, onKeyboardInset }: {
  dark: boolean;
  onKeyboardInset?: (height: number) => void;
}) {
  const onChange = useCallback(({ nativeEvent }: KeyboardInsetEvent) => {
    onKeyboardInset?.(nativeEvent.height);
  }, [onKeyboardInset]);

  if (!NativeSystemBars) return null;
  return <NativeSystemBars
    dark={dark}
    reportKeyboardInset={Boolean(onKeyboardInset)}
    onKeyboardInsetChange={onKeyboardInset ? onChange : undefined}
    pointerEvents="none"
    style={styles.marker}
  />;
}

const styles = StyleSheet.create({
  marker: { position: "absolute", width: 0, height: 0 },
});
