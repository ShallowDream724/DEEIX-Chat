import { resolveIdentityProviderIconKey, resolveIdentityProviderIconScale, resolveSafeIdentityProviderIconURL, shouldInvertIdentityProviderIcon } from "@deeix/core/auth/provider-icons";
import { useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, type ImageSourcePropType } from "react-native";
import { SvgUri } from "react-native-svg";
import copy from "../../../web/i18n/messages/zh-CN/login.json";
import { useMobileTheme } from "../theme/mobile-theme";

const icons: Record<string, ImageSourcePropType> = {
  apple: require("../../assets/identity-providers/apple.png"),
  discord: require("../../assets/identity-providers/discord.png"),
  facebook: require("../../assets/identity-providers/facebook.png"),
  github: require("../../assets/identity-providers/github.png"),
  google: require("../../assets/identity-providers/google.png"),
  huggingface: require("../../assets/identity-providers/huggingface.png"),
  linuxdo: require("../../assets/identity-providers/linuxdo.png"),
  microsoft: require("../../assets/identity-providers/microsoft.png"),
  vercel: require("../../assets/identity-providers/vercel.png"),
  x: require("../../assets/identity-providers/x.png"),
};

type Provider = { name: string; slug: string; logoURL?: string };

export function ProviderIcon({ provider, origin, color }: { provider: Provider; origin: string; color: string }) {
  const { name, slug } = provider;
  const path = resolveSafeIdentityProviderIconURL(provider.logoURL, URL);
  const uri = path.startsWith("/") ? origin + path : path;
  const [failed, setFailed] = useState<string>();
  if (uri && failed !== uri) {
    return /\.svg(?:$|[?#])/i.test(uri)
      ? <SvgUri width={20} height={20} uri={uri} onError={() => setFailed(uri)} />
      : <Image source={{ uri }} style={styles.icon} resizeMode="contain" onError={() => setFailed(uri)} />;
  }
  const source = icons[resolveIdentityProviderIconKey(name, slug)];
  if (!source) return <Text style={[styles.initial, { color }]}>{Array.from(name.trim() || slug)[0]?.toUpperCase()}</Text>;
  const size = 20 * resolveIdentityProviderIconScale(name, slug);
  return <Image source={source} style={{ width: size, height: size, tintColor: shouldInvertIdentityProviderIcon(name, slug) ? color : undefined }} resizeMode="contain" />;
}

export function ProviderButton({ provider, origin, register, disabled, busy, onPress }: {
  provider: Provider; origin: string; register: boolean; disabled: boolean; busy: boolean; onPress: () => void;
}) {
  const { colors, controlAccent, focusRing } = useMobileTheme();
  const [focused, setFocused] = useState(false);
  const label = register ? `使用 ${provider.name} 注册` : copy.providerLogin.replace("{provider}", () => provider.name);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, busy }}
      disabled={disabled} onPress={onPress} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={styles.button}>
      {({ pressed }) => (
        <View style={[styles.face, {
          backgroundColor: controlAccent, borderColor: focused ? focusRing : "transparent",
          opacity: disabled && !busy ? .55 : pressed ? .78 : 1,
        }]}>
          <View accessible={false} importantForAccessibility="no-hide-descendants" style={styles.icon}>
            {busy ? <ActivityIndicator size="small" color={colors.foreground} />
              : <ProviderIcon provider={provider} origin={origin} color={colors.foreground} />}
          </View>
          <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 44, paddingVertical: 4, justifyContent: "center" },
  face: { minHeight: 36, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 8, borderWidth: 1,
    flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center" },
  icon: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  label: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: "600", textAlign: "center" },
  initial: { fontSize: 14, fontWeight: "600" },
});
