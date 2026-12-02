import { resolveIdentityProviderIconKey, resolveSafeIdentityProviderIconURL as safeURL } from "@deeix/core/auth/provider-icons";
export { resolveIdentityProviderIconKey, resolveIdentityProviderIconScale, shouldInvertIdentityProviderIcon } from "@deeix/core/auth/provider-icons";
import { resolveModelIconURL } from "@/entities/model";

const LOCAL_ICON_URLS: Record<string, string> = {
  discord: "/identity-providers/discord.svg",
  facebook: "/identity-providers/facebook.svg",
  linuxdo: "/identity-providers/linux-do.svg",
  x: "/identity-providers/x.svg",
};

export function resolveIdentityProviderIconURL(name: string, slug: string): string | null {
  const icon = resolveIdentityProviderIconKey(name, slug);
  if (!icon) return null;
  if (LOCAL_ICON_URLS[icon]) return LOCAL_ICON_URLS[icon];
  return resolveModelIconURL(icon);
}

export function resolveSafeIdentityProviderIconURL(value: string | null | undefined) {
  return safeURL(value, URL);
}
