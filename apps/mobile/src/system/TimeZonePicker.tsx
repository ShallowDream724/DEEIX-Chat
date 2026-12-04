import { Check, ChevronDown, X } from "lucide-react-native";
import { useMemo, useRef, useState } from "react";
import {
  FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { resolveTimeZoneOptions } from "../../../web/shared/lib/time-zone";
import { useMobileTheme } from "../theme/mobile-theme";
import { AndroidSystemBars } from "./android-system-bars";

type Props = {
  value: string;
  deviceZone: string;
  onChange: (zone: string) => void;
  disabled?: boolean;
  labels: { title: string; search: string; empty: string; close: string };
};

export function TimeZonePicker({ value, deviceZone, onChange, disabled, labels }: Props) {
  const { colors, controlAccent, dark, focusRing } = useMobileTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState("");
  const [keyboardInset, setKeyboardInset] = useState(0);
  const list = useRef<FlatList<string>>(null);
  const zones = useMemo(() => [...new Set([value, deviceZone, ...resolveTimeZoneOptions()])], [value, deviceZone]);
  const matches = useMemo(() => {
    const search = query.trim().toLowerCase().replaceAll("_", " ");
    const terms = search.split(/\s+/);
    return search ? zones.filter((zone) => {
      const name = zone.toLowerCase().replaceAll("_", " ");
      return terms.every((term) => name.includes(term));
    }) : zones;
  }, [query, zones]);
  function close() {
    Keyboard.dismiss();
    setOpen(false);
  }

  return (
    <>
      <Pressable accessibilityRole="combobox" accessibilityLabel={labels.title}
        accessibilityValue={{ text: value }} accessibilityState={{ disabled, expanded: open }}
        disabled={disabled} onFocus={() => setFocused("trigger")} onBlur={() => setFocused("")}
        onPress={() => { setQuery(""); setFocused(""); setKeyboardInset(0); setOpen(true); }}
        style={({ pressed }) => [styles.trigger, {
          borderColor: focused === "trigger" ? focusRing : colors.border,
          backgroundColor: pressed ? controlAccent : colors.surface, opacity: disabled ? .6 : 1,
        }]}>
        <Text numberOfLines={1} style={[styles.value, { color: colors.foreground }]}>{value}</Text>
        <ChevronDown accessible={false} size={16} color={colors.subtle} strokeWidth={1.7} />
      </Pressable>
      {open && (
        <Modal animationType="fade" onRequestClose={close} statusBarTranslucent navigationBarTranslucent supportedOrientations={["portrait", "landscape"]}>
          <SafeAreaView style={[styles.screen, { backgroundColor: colors.background }]}>
            <AndroidSystemBars dark={dark} backgroundColor={colors.background} onKeyboardInset={setKeyboardInset} />
            <KeyboardAvoidingView style={[styles.viewport, { marginBottom: keyboardInset }]}
              behavior={Platform.OS === "ios" ? "padding" : undefined}>
              <View accessibilityViewIsModal style={styles.content}>
                <View style={styles.header}>
                  <Text accessibilityRole="header" style={[styles.title, { color: colors.foreground }]}>{labels.title}</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel={labels.close} onPress={close}
                    onFocus={() => setFocused("close")} onBlur={() => setFocused("")}
                    style={({ pressed }) => [styles.close, (pressed || focused === "close") && { backgroundColor: controlAccent }]}>
                    <X accessible={false} size={19} strokeWidth={1.7} color={colors.subtle} />
                  </Pressable>
                </View>
                <TextInput accessibilityLabel={labels.search} placeholder={labels.search} value={query}
                  onChangeText={(text) => { setQuery(text); list.current?.scrollToOffset({ offset: 0, animated: false }); }}
                  autoCapitalize="none" autoCorrect={false} placeholderTextColor={colors.subtle} selectionColor={focusRing}
                  onFocus={() => setFocused("search")} onBlur={() => setFocused("")} underlineColorAndroid="transparent"
                  style={[styles.search, { color: colors.foreground, backgroundColor: colors.surface,
                    borderColor: focused === "search" ? focusRing : colors.border }]} />
                <FlatList
                  ref={list}
                  accessibilityRole="radiogroup"
                  accessibilityLabel={labels.title}
                  style={styles.list}
                  data={matches}
                  keyExtractor={(zone) => zone}
                  keyboardShouldPersistTaps="handled"
                  ListEmptyComponent={<Text style={[styles.empty, { color: colors.subtle }]}>{labels.empty}</Text>}
                  renderItem={({ item }) => {
                    const checked = item === value;
                    return (
                      <Pressable accessibilityRole="radio" accessibilityState={{ checked }}
                        onPress={() => { close(); if (!checked) onChange(item); }}
                        onFocus={() => setFocused(item)} onBlur={() => setFocused("")}
                        style={({ pressed }) => [styles.option,
                          (checked || pressed || focused === item) && { backgroundColor: controlAccent }]}>
                        <Text style={[styles.value, { color: colors.foreground }]}>{item}</Text>
                        {checked && <Check accessible={false} size={16} strokeWidth={1.8} color={colors.foreground} />}
                      </Pressable>
                    );
                  }}
                />
              </View>
            </KeyboardAvoidingView>
          </SafeAreaView>
        </Modal>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  viewport: { flex: 1, alignItems: "center", paddingHorizontal: 24 },
  content: { flex: 1, width: "100%", maxWidth: 420, gap: 8, paddingBottom: 8 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  title: { flexShrink: 1, fontSize: 20, fontWeight: "600" },
  close: { width: 44, height: 44, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  trigger: { minHeight: 44, alignSelf: "stretch", flexDirection: "row", alignItems: "center",
    gap: 8, borderWidth: 1, borderRadius: 8, paddingHorizontal: 11 },
  search: { minHeight: 44, borderWidth: 1, borderRadius: 8, paddingHorizontal: 11, fontSize: 15 },
  list: { flex: 1 },
  option: { minHeight: 44, borderRadius: 8, flexDirection: "row", alignItems: "center", gap: 8, padding: 10 },
  value: { flex: 1, minWidth: 0, fontSize: 14 },
  empty: { fontSize: 14, paddingVertical: 12 },
});
