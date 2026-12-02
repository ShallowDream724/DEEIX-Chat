import { Bot } from "lucide-react-native";
import { useState } from "react";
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

export function SettingsModelIcon({ origin, icon, size = 16 }: { origin: string; icon?: string; size?: number }) {
  const { colors } = useMobileTheme();
  const [failed, setFailed] = useState<string>();
  const path = iconPath(icon);
  if (!path || failed === path) return <Bot size={size} strokeWidth={1.6} color={colors.muted} />;
  if (path.endsWith(".svg")) {
    return <SvgUri width={size} height={size} uri={origin + path} color={colors.foreground} onError={() => setFailed(path)} />;
  }
  return <Image accessible={false} source={{ uri: origin + path }} resizeMode="contain" style={{ width: size, height: size, borderRadius: 2 }}
    onError={() => setFailed(path)} />;
}
