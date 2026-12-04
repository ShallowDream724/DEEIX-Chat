import * as SecureStore from "expo-secure-store";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useColorScheme } from "react-native";
import type { MobileSession } from "../session/types";
import { webPalette } from "./web-palette";

type ThemeMode = "light" | "dark" | "system";
type ThemePreset = keyof typeof webPalette;
type Preferences = { mode: ThemeMode; preset: ThemePreset };
type ThemeReport = { mode?: string; preset?: string };
type Connection = { key: string; state: Preferences; hydrated: boolean; reported: Partial<Preferences> };

export interface ChatTheme {
  background: string;
  surface: string;
  foreground: string;
  muted: string;
  subtle: string;
  border: string;
  bubble: string;
  accent: string;
  accentSurface: string;
  danger: string;
  scrim: string;
  inverse: string;
}

function isMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

function isPreset(value: unknown): value is ThemePreset {
  return typeof value === "string" && Object.hasOwn(webPalette, value);
}

function parsePreferences(raw: string | null | undefined): Partial<Preferences> {
  if (!raw) return {};
  try {
    const decoded = JSON.parse(raw) as { mode?: unknown; preset?: unknown } | null;
    return {
      ...(isMode(decoded?.mode) ? { mode: decoded.mode } : {}),
      ...(isPreset(decoded?.preset) ? { preset: decoded.preset } : {}),
    };
  } catch {
    return {};
  }
}

function mix(base: string, tint: string, weight: number) {
  const from = Number.parseInt(base.slice(1), 16);
  const to = Number.parseInt(tint.slice(1), 16);
  const hex = [16, 8, 0].map((shift) => Math.round(((from >> shift) & 255) * (1 - weight) + ((to >> shift) & 255) * weight)
    .toString(16).padStart(2, "0")).join("");
  return `#${hex}`;
}

function resolvePalette(preset: ThemePreset, dark: boolean) {
  const {
    input, mutedSurface, pure, pureForeground, primaryForeground, secondaryForeground, dangerForeground, controlAccent, focusRing, chart1, chart2,
    sidebarForeground, sidebarAccent, sidebarAccentForeground, ...source
  } = webPalette[preset][dark ? "dark" : "light"];
  const colors: ChatTheme = {
    ...source,
    subtle: mix(source.background, source.foreground, dark ? 0.63 : 0.62),
    accentSurface: mix(source.surface, source.accent, dark ? 0.22 : 0.13),
    scrim: dark ? "#00000091" : "#251f195c",
    inverse: source.surface,
  };
  return {
    colors, input, mutedSurface, pure, pureForeground, primaryForeground, secondaryForeground, dangerForeground, controlAccent, focusRing, chart1, chart2,
    sidebar: {
      foreground: sidebarForeground,
      accentForeground: sidebarAccentForeground,
      accent: sidebarAccent,
      settingsAccent: mix(sidebarAccent, sidebarForeground, 0.01),
    },
  };
}

function keyFor(session: MobileSession | null) {
  if (!session) return "";
  const input = JSON.stringify([session.origin, session.user.publicID]);
  return "deeix.mobile.theme." + Array.from(input, (point) => point.codePointAt(0)!.toString(16)).join("_");
}

type ThemeConfiguration = {
  preferences: Preferences;
  updatePreferences: (report: ThemeReport) => void;
  presetSaving: boolean;
  savePreset: (preset: ThemePreset, save: () => Promise<unknown>) => Promise<void>;
};
const defaults: Preferences = { mode: "system", preset: "default" };
const ThemeContext = createContext<ThemeConfiguration>({
  preferences: defaults, updatePreferences: () => {}, presetSaving: false, savePreset: async () => {},
});

export function MobileThemeProvider({ session, children }: { session: MobileSession | null; children: ReactNode }) {
  const accountPreset = parsePreferences(session?.user.appearancePreferences).preset;
  const key = keyFor(session);
  const initial = useMemo<Preferences>(() => ({ ...defaults, preset: accountPreset ?? defaults.preset }), [accountPreset]);
  const current = useRef<Connection>({ key, state: initial, hydrated: false, reported: {} });
  const pendingWrites = useRef(Promise.resolve());
  const [snapshot, setSnapshot] = useState({ key, preferences: initial });
  const [preview, setPreview] = useState<{ key: string; preset: ThemePreset }>();
  const pendingPreset = useRef<typeof preview>(undefined);
  const store = useCallback((key: string, preferences: Preferences) => {
    pendingWrites.current = pendingWrites.current
      .catch(() => {})
      .then(() => SecureStore.setItemAsync(key, JSON.stringify(preferences)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    const previous = current.current;
    const sameAccount = previous.key === key;
    if (!sameAccount && pendingPreset.current) {
      pendingPreset.current = undefined;
      setPreview(undefined);
    }
    const reported = sameAccount ? previous.reported : {};
    const opening = sameAccount ? { ...initial, mode: previous.state.mode, ...reported } : initial;
    const connection: Connection = { key, state: opening, hydrated: false, reported };
    current.current = connection;
    setSnapshot({ key, preferences: opening });
    if (!key) return;
    void pendingWrites.current.then(() => SecureStore.getItemAsync(key)).catch(() => null).then((raw) => {
      if (current.current !== connection) return;
      const stored = parsePreferences(raw);
      connection.hydrated = true;
      connection.state = { ...opening, ...stored, ...(accountPreset ? { preset: accountPreset } : {}), ...connection.reported };
      setSnapshot({ key, preferences: connection.state });
      if (Object.keys(connection.reported).length) store(key, connection.state);
      connection.reported = {};
    });
  }, [accountPreset, initial, key, store]);

  const updatePreferences = useCallback((report: ThemeReport) => {
    const connection = current.current;
    if (!key || connection.key !== key) return;
    const valid: Partial<Preferences> = {
      ...(isMode(report.mode) ? { mode: report.mode } : {}),
      ...(isPreset(report.preset) ? { preset: report.preset } : {}),
    };
    if (!connection.hydrated) connection.reported = { ...connection.reported, ...valid };
    const { mode, preset } = { ...connection.state, ...valid };
    if (mode === connection.state.mode && preset === connection.state.preset) return;
    const preferences = { mode, preset };
    connection.state = preferences;
    setSnapshot({ key, preferences });
    if (connection.hydrated) store(key, preferences);
  }, [key, store]);
  const savePreset = useCallback(async (preset: ThemePreset, save: () => Promise<unknown>) => {
    if (!key || current.current.key !== key || pendingPreset.current) return;
    const selection = { key, preset };
    pendingPreset.current = selection;
    setPreview(selection);
    try {
      await save();
      if (pendingPreset.current === selection) updatePreferences({ preset });
    } finally {
      if (pendingPreset.current === selection) {
        pendingPreset.current = undefined;
        setPreview(undefined);
      }
    }
  }, [key, updatePreferences]);
  const presetPreview = preview?.key === key ? preview.preset : undefined;
  const base = snapshot.key === key ? snapshot.preferences : initial;
  const value = useMemo(() => ({
    preferences: presetPreview ? { ...base, preset: presetPreview } : base,
    updatePreferences, presetSaving: Boolean(presetPreview), savePreset,
  }), [base, presetPreview, savePreset, updatePreferences]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useMobileTheme() {
  const config = useContext(ThemeContext);
  const { preferences } = config;
  const system = useColorScheme();
  const dark = preferences.mode === "dark" || (preferences.mode === "system" && system === "dark");
  const palette = useMemo(() => resolvePalette(preferences.preset, dark), [preferences.preset, dark]);
  return { ...palette, dark, ...config };
}
