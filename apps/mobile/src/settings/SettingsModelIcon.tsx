import { Bot } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import { Image } from "react-native";
import { SvgUri } from "react-native-svg";
import { LOBEHUB_ICON_BASE_PATH, LOBEHUB_ICON_SLUGS } from "../../../web/shared/generated/lobehub-icons";
import { useMobileTheme } from "../theme/mobile-theme";

const bundledIcons = new Set(LOBEHUB_ICON_SLUGS.split(","));

function iconPath(value: string | undefined) {
  const icon = value?.trim().toLowerCase() ?? "";
  if (icon === "chat01" || icon === "/icons/chat01.jpg") return "/icons/chat01.jpg";
  const managed = /^asset:(ico_[a-f0-9]{32})$/u.exec(icon)?.[1];
  if (managed) return "/api/v1/llm/icon-assets/" + managed;
  const slug = icon.startsWith("/vendor/lobehub-icons/") && icon.endsWith(".svg") ? icon.split("/").at(-1)?.slice(0, -4) : icon;
  return slug && bundledIcons.has(slug) ? LOBEHUB_ICON_BASE_PATH + "/" + slug + ".svg" : undefined;
}

export function SettingsModelIcon({ origin, icon, size = 16, fallback, allowExternal }: {
  origin: string; icon?: string; size?: number; fallback?: ReactNode; allowExternal?: boolean;
}) {
  const { colors } = useMobileTheme();
  const [failed, setFailed] = useState<string>();
  const path = iconPath(icon);
  const raw = icon?.trim();
  const uri = path ? origin + path : allowExternal && raw && (/^https?:\/\//iu.test(raw) ? raw : /^\/(?!\/)/u.test(raw) ? origin + raw : undefined);
  if (!uri || failed === uri) return fallback ?? <Bot size={size} strokeWidth={1.6} color={colors.muted} />;
  if (/\.svg(?:[?#]|$)/iu.test(uri)) {
    return <SvgUri width={size} height={size} uri={uri} color={colors.foreground} onError={() => setFailed(uri)} />;
  }
  return <Image accessible={false} source={{ uri }} resizeMode="contain" style={{ width: size, height: size, borderRadius: 2 }}
    onError={() => setFailed(uri)} />;
}
