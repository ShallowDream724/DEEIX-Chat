import { useMobileTheme } from "../theme/mobile-theme";

export function useComposerPalette() {
  const { colors, dark, input } = useMobileTheme();
  return {
    background: colors.background,
    ink: colors.foreground,
    quiet: colors.muted,
    muted: colors.subtle,
    surface: colors.surface,
    chip: colors.bubble,
    edge: input,
    line: colors.border,
    active: colors.accent,
    activeFill: colors.accentSurface,
    inverse: colors.inverse,
    danger: colors.danger,
    cancel: dark ? "#ff9d9c" : "#9e3643",
    dark,
  };
}

export type ComposerPalette = ReturnType<typeof useComposerPalette>;
