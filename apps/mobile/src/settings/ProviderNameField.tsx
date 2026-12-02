import { ImagePlus, Search, WandSparkles } from "lucide-react-native";
import { useMemo, useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View, type LayoutRectangle } from "react-native";
import { LOBEHUB_ICON_SLUGS } from "../../../web/shared/generated/lobehub-icons";
import { useMobileTheme } from "../theme/mobile-theme";
import { useSettingsMessages } from "./messages";
import { SettingsModelIcon } from "./SettingsModelIcon";
import { colorOpacity, SettingsPopover, SettingsTextInput } from "./settings-layout";

const columns = 7;
const maxResults = 120;
const variants = /-(?:brand|brand-color|color|text|text-cn)$/u;
const iconChoices = LOBEHUB_ICON_SLUGS.split(",").filter((id) => id && !variants.test(id)).map((id) => ({
  id,
  label: id.split("-").filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" "),
}));

export function ProviderNameField({ label, name, placeholder, icon, automaticIcon, origin, disabled, onNameChange, onIconChange }: {
  label: string;
  name: string;
  placeholder: string;
  icon: string;
  automaticIcon?: string;
  origin: string;
  disabled?: boolean;
  onNameChange: (name: string) => void;
  onIconChange: (icon: string) => void;
}) {
  const text = useSettingsMessages().modelsPage.iconPicker;
  const { colors, mutedSurface, dark, input, focusRing } = useMobileTheme();
  const button = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const preview = icon || automaticIcon;
  const filtered = query.trim().toLowerCase();
  const { grid, hasMore } = useMemo(() => {
    const matching = filtered ? iconChoices.filter(({ id, label }) => id.includes(filtered) || label.toLowerCase().includes(filtered)) : iconChoices;
    const choices = matching.slice(0, maxResults);
    if (!filtered) choices.unshift({ id: "", label: text.auto });
    const padding = Array.from({ length: (columns - choices.length % columns) % columns }, (_, index) => ({ id: "#" + index, label: "" }));
    return { grid: [...choices, ...padding], hasMore: matching.length >= maxResults };
  }, [filtered, text.auto]);
  const close = () => setAnchor(undefined);
  function pick(value: string) {
    onIconChange(value);
    close();
  }

  return (
    <View style={[styles.field, {
      borderColor: focused ? colorOpacity(focusRing, .6) : colorOpacity(input, .4),
      backgroundColor: dark ? colorOpacity(input, .3) : "transparent",
      opacity: disabled ? .5 : 1,
    }]}>
      <View style={[styles.preview, { backgroundColor: colorOpacity(mutedSurface, .7) }]} accessible={false}>
        {preview ? <SettingsModelIcon origin={origin} icon={preview} /> : (
          <WandSparkles size={14} strokeWidth={1.5} color={colors.muted} />
        )}
      </View>
      <View style={styles.name}>
        <SettingsTextInput accessibilityLabel={label} value={name} placeholder={placeholder} maxLength={64} editable={!disabled}
          style={styles.nameInput} onChangeText={onNameChange} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} />
      </View>
      <View ref={button} collapsable={false}>
        <Pressable accessibilityRole="button" accessibilityLabel={text.choose} accessibilityState={{ expanded: !!anchor, disabled }}
          disabled={disabled} hitSlop={8} style={({ pressed }) => [styles.trigger, { backgroundColor: colorOpacity(mutedSurface, pressed ? 1 : .6) }]}
          onPress={() => button.current?.measureInWindow((x, y, width, height) => {
            setQuery("");
            setAnchor({ x, y, width, height });
          })}>
          <ImagePlus size={14} strokeWidth={1.5} color={colors.muted} />
        </Pressable>
      </View>
      {anchor && <SettingsPopover anchor={anchor} minWidth={320} preferredHeight={344} align="end" style={styles.popover} onClose={close}>
        <View style={styles.search}>
          <SettingsTextInput accessibilityLabel={text.search} placeholder={text.search} value={query}
            onChangeText={setQuery} style={styles.searchInput} autoCapitalize="none" autoCorrect={false} />
          <View pointerEvents="none" style={styles.searchGlyph}><Search size={14} strokeWidth={1.5} color={colors.muted} /></View>
        </View>
        <FlatList data={grid} key={filtered} keyExtractor={({ id }) => id} numColumns={columns}
          initialNumToRender={6} maxToRenderPerBatch={4} windowSize={3}
          keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={styles.grid} columnWrapperStyle={styles.gridRow}
          ListEmptyComponent={<Text style={[styles.empty, { color: colors.muted }]}>{text.empty}</Text>}
          ListFooterComponent={hasMore ? <Text style={[styles.refine, { color: colors.muted }]}>{text.refine}</Text> : null}
          renderItem={({ item }) => item.label ? (
            <Pressable accessibilityRole="button" accessibilityLabel={item.label} accessibilityState={{ selected: icon === item.id }}
              onPress={() => pick(item.id)} style={({ pressed }) => [styles.tile, (pressed || icon === item.id) && { backgroundColor: mutedSurface }]}>
              {item.id ? <SettingsModelIcon origin={origin} icon={item.id} size={20} /> : <WandSparkles size={16} strokeWidth={1.5} color={colors.muted} />}
            </Pressable>
          ) : <View style={styles.tile} />}
        />
      </SettingsPopover>}
    </View>
  );
}

const styles = StyleSheet.create({
  field: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, height: 32, borderWidth: 1, borderRadius: 6 },
  preview: { width: 24, height: 24, borderRadius: 4, alignItems: "center", justifyContent: "center" },
  name: { flex: 1, minWidth: 0 },
  nameInput: { borderWidth: 0, backgroundColor: "transparent", height: 30, paddingHorizontal: 0, opacity: 1 },
  trigger: { width: 20, height: 20, borderRadius: 4, alignItems: "center", justifyContent: "center" },
  popover: { padding: 8 },
  search: { marginBottom: 8 },
  searchInput: { paddingLeft: 31 },
  searchGlyph: { position: "absolute", top: 9, left: 10 },
  grid: { flexGrow: 0, flexShrink: 1, minHeight: 0, maxHeight: 288 },
  gridRow: { gap: 4, marginBottom: 4 },
  tile: { flex: 1, aspectRatio: 1, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  empty: { textAlign: "center", paddingVertical: 24, fontSize: 12 },
  refine: { textAlign: "center", paddingVertical: 8, fontSize: 11 },
});
