import { useState, type ReactNode, type Ref } from "react";
import {
  ActivityIndicator, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView,
  StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useMobileTheme } from "../theme/mobile-theme";

export function AuthScreen({ children, maxWidth, screenKey }: {
  children: ReactNode; maxWidth: number; screenKey: string;
}) {
  const { colors } = useMobileTheme();
  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: colors.background }]}>
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView key={screenKey} style={styles.fill} keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.scrollContent}>
          <View style={[styles.column, { maxWidth }]}>{children}</View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function AuthBrand({ compact = false }: { compact?: boolean }) {
  const { colors } = useMobileTheme();
  return (
    <Image accessible accessibilityLabel="DEEIX Chat" resizeMode="contain"
      source={require("../../assets/login-logo.png")}
      style={[compact ? styles.compactLogo : styles.logo, { tintColor: colors.foreground }]} />
  );
}

export function AuthField({ label, labelAction, accessory, inputRef, readOnly, ...props }: TextInputProps & {
  label: string;
  labelAction?: ReactNode;
  accessory?: ReactNode;
  inputRef?: Ref<TextInput>;
}) {
  const { colors, focusRing } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  const { editable = true, onFocus, onBlur, style, ...inputProps } = props;
  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>
        {labelAction}
      </View>
      <View style={[styles.inputFrame, { backgroundColor: readOnly ? colors.background : colors.surface }]}>
        <TextInput
          {...inputProps}
          ref={inputRef}
          accessibilityLabel={label}
          autoCapitalize={inputProps.autoCapitalize ?? "none"}
          autoCorrect={inputProps.autoCorrect ?? false}
          editable={editable && !readOnly}
          readOnly={readOnly}
          onFocus={(event) => { setFocused(true); onFocus?.(event); }}
          onBlur={(event) => { setFocused(false); onBlur?.(event); }}
          placeholderTextColor={colors.subtle}
          selectionColor={focusRing}
          underlineColorAndroid="transparent"
          style={[styles.input, { color: readOnly ? colors.subtle : colors.foreground }, style]}
        />
        {accessory}
        <View pointerEvents="none" style={[styles.inputOutline, { borderColor: focused ? focusRing : colors.border }]} />
      </View>
    </View>
  );
}

export function AuthPrimary({ label, busyLabel, busy, disabled, onPress }: {
  label: string; busyLabel?: string; busy?: boolean; disabled?: boolean; onPress: () => void;
}) {
  const { colors, controlAccent } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  const unavailable = disabled || busy;
  const inactive = disabled && !busy;
  const foreground = inactive ? colors.subtle : colors.background;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ busy, disabled: unavailable }}
      disabled={unavailable} onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={({ pressed }) => [styles.primary, {
        backgroundColor: inactive ? controlAccent : colors.foreground,
        opacity: pressed ? .85 : 1,
        borderColor: focused ? colors.accent : colors.foreground,
        borderWidth: focused ? 2 : 0,
      }]}>
      {busy && <ActivityIndicator accessible={false} size="small" color={foreground} />}
      <Text style={[styles.primaryText, { color: foreground }]}>{busy && busyLabel ? busyLabel : label}</Text>
    </Pressable>
  );
}

export function AuthTextAction({ label, onPress, disabled, emphasized, style }: {
  label: string; onPress: () => void; disabled?: boolean; emphasized?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={({ pressed }) => [styles.textAction, { opacity: disabled ? .5 : pressed ? .7 : 1 }, style]}>
      <Text style={[styles.actionLabel, { color: emphasized || focused ? colors.foreground : colors.subtle,
        textDecorationLine: focused ? "underline" : "none" }]}>{label}</Text>
    </Pressable>
  );
}

export function AuthIconAction({ label, onPress, disabled, children }: {
  label: string; onPress: () => void; disabled?: boolean; children: ReactNode;
}) {
  const { controlAccent } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      disabled={disabled} onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={({ pressed }) => [styles.iconAction, {
        opacity: disabled ? .45 : 1, backgroundColor: pressed || focused ? controlAccent : undefined,
      }]}>{children}</Pressable>
  );
}

export function AuthFeedback({ children, error = false }: { children: ReactNode; error?: boolean }) {
  const { colors } = useMobileTheme();
  return (
    <Text accessibilityRole={error ? "alert" : undefined} accessibilityLiveRegion={error ? "assertive" : "polite"}
      style={[styles.feedback, { color: error ? colors.danger : colors.subtle }]}>{children}</Text>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scrollContent: {
    flexGrow: 1, justifyContent: "center", alignItems: "center",
    paddingHorizontal: 24, paddingVertical: 20,
  },
  column: { width: "100%", flexShrink: 0 },
  logo: { width: 120, height: 36, alignSelf: "center" },
  compactLogo: { width: 86, height: 24 },
  field: { gap: 5 },
  labelRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  label: { flexShrink: 1, fontSize: 13, fontWeight: "500" },
  inputFrame: {
    minHeight: 44, borderRadius: 8, flexDirection: "row", alignItems: "center",
  },
  inputOutline: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0, borderWidth: 1, borderRadius: 8 },
  input: {
    flex: 1, minWidth: 0, minHeight: 44, alignSelf: "stretch", fontSize: 15,
    paddingHorizontal: 11, paddingVertical: 9, includeFontPadding: false,
  },
  primary: {
    minHeight: 44, borderRadius: 8, flexDirection: "row", alignItems: "center", justifyContent: "center",
    gap: 8, paddingVertical: 8, paddingHorizontal: 12,
  },
  primaryText: { flexShrink: 1, textAlign: "center", fontSize: 14, fontWeight: "600" },
  textAction: { minHeight: 44, minWidth: 44, justifyContent: "center", paddingHorizontal: 6 },
  actionLabel: { fontSize: 13, fontWeight: "500", textAlign: "center" },
  iconAction: { width: 44, height: 44, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  feedback: { fontSize: 13, lineHeight: 19 },
});
