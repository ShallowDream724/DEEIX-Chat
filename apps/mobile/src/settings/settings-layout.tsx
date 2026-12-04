import { Check, ChevronDown, type LucideIcon } from "lucide-react-native";
import { Children, Fragment, useRef, useState, type ReactNode } from "react";
import {
  Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions,
  type LayoutRectangle, type StyleProp, type TextInputProps, type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AndroidSystemBars } from "../system/android-system-bars";
import { useMobileTheme } from "../theme/mobile-theme";
import { MobileSwitch } from "../theme/mobile-switch";
import { type SettingOption, useSettingsText } from "./controls";

export function colorOpacity(color: string, opacity: number) {
  return color + Math.round(255 * opacity).toString(16).padStart(2, "0");
}

export function SettingsSection({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const { width } = useWindowDimensions();
  return (
    <View style={[styles.section, { gap: width >= 1280 ? 24 : width >= 768 ? 20 : 16 }]}>
      <SettingsSectionHeader title={title} actions={actions} />
      {children}
    </View>
  );
}

export function SettingsSectionHeader({ title, actions, style }: { title: string; actions?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { colors } = useMobileTheme();
  const { width } = useWindowDimensions();
  return (
    <View style={[styles.sectionHeader, width >= 768 && styles.sectionHeaderTablet, style]}>
      <Text accessibilityRole="header" style={[styles.sectionTitle, { color: colors.foreground }]}>{title}</Text>
      {actions ? <View style={styles.actions}>{actions}</View> : null}
    </View>
  );
}

export function SettingsSeparator() {
  const { colors } = useMobileTheme();
  const { width } = useWindowDimensions();
  return <View style={{ backgroundColor: colors.border, height: 1, marginHorizontal: width >= 1280 ? 4 : 2, marginVertical: width >= 1280 ? 40 : width >= 768 ? 32 : 28 }} />;
}

export function MenuSeparator() {
  const { colors } = useMobileTheme();
  return <View accessibilityElementsHidden importantForAccessibility="no" style={{ height: 1, marginVertical: 4, backgroundColor: colors.border }} />;
}

export function SettingsFields({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { width } = useWindowDimensions();
  return <View style={[{ gap: width >= 768 ? 16 : 12 }, style]}>{children}</View>;
}

export function SettingsField({ label, detail, compact, children }: { label: string; detail?: string; compact?: boolean; children: ReactNode }) {
  const { colors } = useMobileTheme();
  return (
    <View style={[styles.field, compact && styles.compactField]}>
      <Text style={[styles.label, { color: colorOpacity(colors.foreground, .8) }]}>{label}</Text>
      {detail ? <Text style={[styles.detail, { color: colors.muted }]}>{detail}</Text> : null}
      {children}
    </View>
  );
}

export function SettingsFieldRow({ label, detail, children, inlineControl }: { label: string; detail?: string; children: ReactNode; inlineControl?: boolean }) {
  const { colors } = useMobileTheme();
  const { width } = useWindowDimensions();
  const tablet = width >= 768;
  return (
    <View style={[styles.fieldRow, (tablet || inlineControl) && { flexDirection: "row", gap: tablet ? width >= 1280 ? 24 : 16 : 8 },
      inlineControl && { alignItems: "center", justifyContent: "space-between" }]}>
      <View style={[styles.fieldCopy, (tablet || inlineControl) && { flex: 1 }]}>
        <Text style={[styles.label, { color: colorOpacity(colors.foreground, .8) }]}>{label}</Text>
        {detail ? <Text style={[styles.detail, { color: colors.muted }]}>{detail}</Text> : null}
      </View>
      <View style={tablet && !inlineControl ? { width: width >= 1280 ? 208 : 176, alignItems: "flex-end" } : styles.fieldControl}>{children}</View>
    </View>
  );
}

export function SettingsTextInput({ accessibilityLabel, style, onFocus, onBlur, ...props }: TextInputProps) {
  const { colors, dark, input, focusRing } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  return (
    <TextInput {...props} accessibilityLabel={accessibilityLabel} placeholderTextColor={colors.muted}
      onFocus={(event) => { setFocused(true); onFocus?.(event); }}
      onBlur={(event) => { setFocused(false); onBlur?.(event); }}
      style={[styles.input, {
        color: colors.foreground,
        borderColor: focused ? colorOpacity(focusRing, .6) : colorOpacity(input, .4),
        backgroundColor: dark ? colorOpacity(input, .3) : "transparent",
      },
        props.multiline && styles.multiline, props.editable === false && styles.disabled, style]} />
  );
}

export function SettingsSwitch({ label, detail, value, onChange, disabled, accessibilityLabel }: {
  label: string; detail?: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean; accessibilityLabel?: string;
}) {
  return (
    <SettingsFieldRow label={label} detail={detail} inlineControl>
      <MobileSwitch label={accessibilityLabel ?? label} value={value} onChange={onChange} disabled={disabled} />
    </SettingsFieldRow>
  );
}

export function SettingsButton({ label, icon: Icon, onPress, disabled, variant = "outline", small, extraSmall, iconOnly, style }: {
  label: string;
  icon?: LucideIcon;
  onPress: () => void;
  disabled?: boolean;
  variant?: "outline" | "primary" | "secondary" | "ghost" | "danger";
  small?: boolean;
  extraSmall?: boolean;
  iconOnly?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, dark, input, primaryForeground, secondaryForeground, dangerForeground, controlAccent } = useMobileTheme();
  const background = variant === "primary" ? colors.accent : variant === "secondary" ? colors.bubble : variant === "danger" ? dark ? colorOpacity(colors.danger, .6) : colors.danger :
    variant === "outline" && dark ? colorOpacity(input, .3) : "transparent";
  const foreground = variant === "primary" ? primaryForeground : variant === "secondary" ? secondaryForeground
    : variant === "danger" ? dangerForeground : variant === "ghost" && iconOnly ? colors.muted : colors.foreground;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} onPress={onPress} disabled={disabled} hitSlop={6}
      style={({ pressed }) => [styles.button, Icon && styles.buttonWithIcon, small && styles.smallButton, iconOnly && styles.iconButton,
        extraSmall && styles.extraSmallButton, iconOnly && (small || extraSmall) && styles.smallIconButton, {
        backgroundColor: pressed && (variant === "ghost" || variant === "outline") ? controlAccent : background,
        borderColor: variant === "outline" ? colorOpacity(input, .4) : "transparent",
        opacity: disabled ? .5 : pressed && (variant === "primary" || variant === "danger") ? .9 : 1,
      }, style]}>
      {Icon ? <Icon size={14} strokeWidth={1.5} color={foreground} /> : null}
      {!iconOnly && <Text numberOfLines={1} style={{ flexShrink: 1, color: foreground, fontSize: extraSmall ? 11 : 12, fontWeight: "500" }}>{label}</Text>}
    </Pressable>
  );
}

export function SettingsPopover({ anchor, minWidth, preferredHeight, align = "start", style, onClose, children }: {
  anchor: LayoutRectangle; minWidth?: number; preferredHeight?: number; align?: "start" | "end";
  style?: StyleProp<ViewStyle>; onClose: () => void; children: ReactNode;
}) {
  const { colors, dark } = useMobileTheme();
  const { width, height } = useWindowDimensions();
  const { top, bottom } = useSafeAreaInsets();
  const menuWidth = Math.min(width - 16, Math.max(anchor.width, minWidth ?? 128));
  const below = height - bottom - anchor.y - anchor.height - 12;
  const above = anchor.y - top - 8;
  const openBelow = below >= Math.min(above, preferredHeight ?? 220);
  const maxHeight = Math.min(preferredHeight ?? 320, Math.max(64, openBelow ? below : above));
  const left = align === "end" ? anchor.x + anchor.width - menuWidth : anchor.x;
  return (
    <Modal transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={styles.popoverLayer}>
        <AndroidSystemBars dark={dark} />
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View accessibilityViewIsModal style={[styles.popover, {
          left: Math.max(8, Math.min(left, width - menuWidth - 8)),
          ...(openBelow ? { top: anchor.y + anchor.height + 4 } : { bottom: height - anchor.y + 4 }),
          maxHeight, width: menuWidth, backgroundColor: dark ? colors.surface : colors.background, borderColor: colors.border,
        }, style]}>
          {children}
        </View>
      </View>
    </Modal>
  );
}

export function SettingsDropdown({ label, icon, iconOnly, options, disabled, variant }: {
  label: string; icon?: LucideIcon; iconOnly?: boolean; disabled?: boolean; variant?: "outline" | "ghost";
  options: { label: string; action: () => void; danger?: boolean; disabled?: boolean; icon?: LucideIcon; leading?: ReactNode; separatorBefore?: boolean }[];
}) {
  const { colors } = useMobileTheme();
  const ref = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  return (
    <View ref={ref} collapsable={false}>
      <SettingsButton label={label} icon={icon} iconOnly={iconOnly} variant={variant ?? (iconOnly ? "ghost" : "outline")} disabled={disabled}
        onPress={() => ref.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }))} />
      {anchor && <SettingsPopover anchor={anchor} align="end" minWidth={160} onClose={() => setAnchor(undefined)}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.popoverOptions}>
          {options.map(({ label, action, danger, disabled, icon: Icon, leading, separatorBefore }, index) => (<Fragment key={label}>
            {separatorBefore && index > 0 && <MenuSeparator />}
            <Pressable accessibilityRole="menuitem" disabled={disabled} onPress={() => { setAnchor(undefined); action(); }}
              style={({ pressed }) => [styles.option, pressed && { backgroundColor: colors.bubble }, disabled && styles.disabled]}>
              {leading ?? (Icon && <Icon size={14} strokeWidth={1.5} color={danger ? colors.danger : colors.muted} />)}
              <Text style={[styles.optionLabel, { color: danger ? colors.danger : colors.foreground }]}>{label}</Text>
            </Pressable>
          </Fragment>
          ))}
        </ScrollView>
      </SettingsPopover>}
    </View>
  );
}

export function SettingsSelect<T extends string>({ label, value, options, onChange, disabled, search, renderOption, searchPlaceholder,
  onSearch, whenEmpty, valueAlign, minMenuWidth, popoverAlign }: {
  label: string;
  value: T;
  options: readonly SettingOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  search?: boolean;
  searchPlaceholder?: string;
  onSearch?: (query: string | undefined) => void;
  whenEmpty?: ReactNode;
  valueAlign?: 'start' | 'responsive-end';
  minMenuWidth?: number;
  popoverAlign?: 'start' | 'end';
  renderOption?: (option: SettingOption<T>) => ReactNode;
}) {
  const t = useSettingsText();
  const { colors, input, dark } = useMobileTheme();
  const { width: viewport } = useWindowDimensions();
  const ref = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(60);
  const current = options.find((option) => option.value === value);
  const filter = query.trim().toLowerCase();
  const visible = filter ? options.filter((option) => (option.label + option.value).toLowerCase().includes(filter)) : options;
  const close = () => { setAnchor(undefined); onSearch?.(undefined); };
  return (
    <View ref={ref} collapsable={false} style={styles.selectContainer}>
      <Pressable accessibilityRole="combobox" accessibilityLabel={label} accessibilityValue={{ text: current?.label ?? value }}
        accessibilityState={{ expanded: !!anchor, disabled }} disabled={disabled} onPress={() => {
          setQuery("");
          setLimit(60);
          onSearch?.("");
          ref.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }));
        }}
        style={[styles.select, { borderColor: colorOpacity(input, .4), backgroundColor: dark ? colorOpacity(input, .3) : "transparent" }, disabled && styles.disabled]}>
        <View style={[styles.selectedValue, valueAlign === "responsive-end" && viewport >= 768 && { justifyContent: "flex-end" }]}>
          {current && renderOption?.(current)}
          <Text numberOfLines={1} style={[styles.selectedLabel, { color: current ? colors.foreground : colors.muted }]}>
            {current?.label ?? (value || "—")}
          </Text>
        </View>
        <ChevronDown color={colors.muted} size={12} opacity={.5} />
      </Pressable>
      {anchor && <SettingsPopover anchor={anchor} align={popoverAlign} minWidth={minMenuWidth ?? (search ? 320 : undefined)} onClose={close}>
        {search && <SettingsTextInput accessibilityLabel={searchPlaceholder ?? t("搜索", "Search")} placeholder={searchPlaceholder ?? t("搜索", "Search")} value={query}
          onChangeText={(next) => { setQuery(next); setLimit(60); onSearch?.(next); }} autoCapitalize="none" autoCorrect={false} />}
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} contentContainerStyle={styles.popoverOptions}>
          {visible.slice(0, limit).map((option) => {
            const active = option.value === value;
            return (
              <Pressable key={option.value} accessibilityRole="menuitem" accessibilityState={{ selected: active }}
                style={({ pressed }) => [styles.option, (pressed || active) && { backgroundColor: colors.bubble }]}
                onPress={() => { close(); if (!active) onChange(option.value); }}>
                {renderOption?.(option)}
                <Text style={[styles.optionLabel, { color: colors.foreground }]} numberOfLines={1}>{option.label}</Text>
                {active && <Check size={14} color={colors.foreground} />}
              </Pressable>
            );
          })}
          {!visible.length && (whenEmpty ?? <Text style={[styles.emptyOption, { color: colors.muted }]}>{t("没有匹配的选项", "No matching options")}</Text>)}
          {visible.length > limit && <SettingsButton label={t("显示更多选项", "Show more options")} small variant="ghost" onPress={() => setLimit(limit + 60)} />}
        </ScrollView>
      </SettingsPopover>}
    </View>
  );
}

export function SettingsPreviewGrid({ children, toast }: { children: ReactNode; toast?: boolean }) {
  const { width } = useWindowDimensions();
  const count = toast ? 3 : width >= 640 ? 4 : 2;
  const gap = width >= 1280 ? 16 : width >= 768 ? 12 : 8;
  const items = Children.toArray(children);
  return (
    <View style={{ gap, width: toast && width >= 640 ? "75%" : "100%", paddingRight: toast && width >= 640 ? gap / 4 : 0 }}>
      {Array.from({ length: Math.ceil(items.length / count) }, (_, row) => (
        <View key={row} style={[styles.gridRow, { gap }]}>
          {Array.from({ length: count }, (_, column) => (
            <View key={column} style={styles.gridCell}>{items[row * count + column]}</View>
          ))}
        </View>
      ))}
    </View>
  );
}

export function SettingsPreview({ label, selected, disabled, onPress, style, children }: {
  label: string; selected: boolean; disabled?: boolean; onPress: () => void; style?: StyleProp<ViewStyle>; children: ReactNode;
}) {
  const { colors } = useMobileTheme();
  return (
    <Pressable accessibilityLabel={label} accessibilityRole="button" accessibilityState={{ selected, disabled }} disabled={disabled}
      onPress={onPress} style={({ pressed }) => [styles.preview, {
        borderColor: selected || pressed ? colorOpacity(colors.accent, .6) : colorOpacity(colors.border, .5),
        backgroundColor: colors.background, opacity: disabled ? .6 : 1,
      }, style]}>
      {children}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: { paddingHorizontal: 2 },
  sectionHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, minHeight: 36 },
  sectionHeaderTablet: { minHeight: 40, gap: 12 },
  sectionTitle: { flexShrink: 1, fontSize: 14, fontWeight: "600", lineHeight: 20 },
  actions: { flexDirection: "row", flexWrap: "wrap", maxWidth: "100%", alignItems: "center", justifyContent: "flex-end", marginStart: "auto", gap: 8 },
  field: { gap: 12 },
  compactField: { gap: 4 },
  fieldRow: { gap: 8, alignItems: "stretch" },
  fieldCopy: { minWidth: 0 },
  fieldControl: { alignItems: "flex-start" },
  label: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
  detail: { fontSize: 11, lineHeight: 17 },
  input: { width: "100%", borderWidth: 1, borderRadius: 6, height: 32, paddingHorizontal: 12, paddingVertical: 4, fontSize: 12 },
  multiline: { height: 96, textAlignVertical: "top", paddingVertical: 8 },
  disabled: { opacity: .5 },
  button: { height: 32, paddingHorizontal: 16, borderWidth: 1, borderRadius: 6, gap: 8, flexDirection: "row", alignItems: "center", justifyContent: "center" },
  buttonWithIcon: { paddingHorizontal: 12 },
  smallButton: { height: 28, paddingHorizontal: 10, gap: 6 },
  extraSmallButton: { height: 24, paddingHorizontal: 8, gap: 4 },
  iconButton: { width: 32, height: 32, paddingHorizontal: 0 },
  smallIconButton: { width: 24, height: 24 },
  selectContainer: { width: "100%", minWidth: 0 },
  selectedValue: { minWidth: 0, flex: 1, flexDirection: "row", gap: 8, alignItems: "center" },
  selectedLabel: { flexShrink: 1, fontSize: 12, lineHeight: 18 },
  select: { flexDirection: "row", alignItems: "center", gap: 8, height: 32, paddingHorizontal: 12, borderWidth: 1, borderRadius: 6 },
  popoverLayer: { flex: 1 },
  popover: { position: "absolute", borderWidth: StyleSheet.hairlineWidth, borderRadius: 6, padding: 4, elevation: 4 },
  popoverOptions: { paddingVertical: 2 },
  option: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 32, paddingHorizontal: 8, borderRadius: 4 },
  optionLabel: { flex: 1, fontSize: 12, lineHeight: 18 },
  emptyOption: { paddingHorizontal: 8, paddingVertical: 10, fontSize: 12 },
  gridRow: { flexDirection: "row" },
  gridCell: { flex: 1, minWidth: 0 },
  preview: { height: 96, borderRadius: 12, borderWidth: 1, alignItems: "center", justifyContent: "center", overflow: "hidden", paddingHorizontal: 4 },
});
