import { resolveIdentityProviderIconKey, resolveIdentityProviderIconScale, resolveSafeIdentityProviderIconURL, shouldInvertIdentityProviderIcon } from "@deeix/core/auth/provider-icons";
import { useState } from "react";
import { Image, Pressable, StyleSheet, Text, View, type ImageSourcePropType } from "react-native";
import { SvgUri } from "react-native-svg";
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

export function ProviderButton({ provider, origin, register, disabled, onPress }: {
  provider: Provider; origin: string; register: boolean; disabled: boolean; onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const label = `使用 ${provider.name} ${register ? "注册" : "登录"}`;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
    style={({ pressed }) => [styles.button, { backgroundColor: colors.bubble, opacity: disabled ? 0.55 : pressed ? 0.78 : 1 }]} onPress={onPress}>
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={styles.icon}>
      <ProviderIcon provider={provider} origin={origin} color={colors.foreground} />
    </View>
    <Text style={[styles.label, { color: colors.foreground }]}>{label}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  button: { minHeight: 46, marginTop: 9, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 10, flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "center" },
  icon: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  label: { flexShrink: 1, fontSize: 15, lineHeight: 23, fontWeight: "600", textAlign: "center", paddingHorizontal: 2 },
  initial: { fontSize: 14, fontWeight: "600" },
});
