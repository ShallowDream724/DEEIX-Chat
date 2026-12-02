import { ExternalLink, Globe, Mail, Newspaper, type LucideIcon } from "lucide-react-native";
import { useCallback, type ReactNode } from "react";
import { Image, Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import packageInfo from "../../package.json";
import { serviceFetch, type SessionHost } from "../session/host";
import { useMobileTheme } from "../theme/mobile-theme";
import { useSettingsResource } from "./api";
import { ResourceState, SettingNote, useSettingAction, useSettingsText } from "./controls";
import { useSettingsMessages } from "./messages";
import { SettingsSection, colorOpacity } from "./settings-layout";

type ServerVersion = { product?: string; version?: string; buildID?: string; commit?: string };

export function AboutSettings({ session, admin, versionActions, children }: {
  session: SessionHost; admin?: boolean; versionActions?: ReactNode; children?: ReactNode;
}) {
  const t = useSettingsText();
  const labels = useSettingsMessages().aboutPage;
  const { colors, dark } = useMobileTheme();
  const { width } = useWindowDimensions();
  const action = useSettingAction();
  const version = useSettingsResource(useCallback(async (signal: AbortSignal) => {
    const response = await serviceFetch(session.origin, "/api/v1/version", { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result: ServerVersion & { data?: ServerVersion } = await response.json();
    return result.data ?? result;
  }, [session]));
  const github = require("../../assets/identity-providers/github.png");
  const links: { label: string; value: string; url: string; icon?: LucideIcon; asset?: number }[] = [
    { label: labels.website, value: "deeix.com", url: "https://deeix.com", icon: Globe },
    { label: labels.official, value: "DEEIX", url: "https://github.com/DEEIX-AI", asset: github },
    { label: labels.social, value: "@DEEIX_AI", url: "https://x.com/DEEIX_AI", asset: require("../../assets/identity-providers/x.png") },
    { label: labels.repository, value: "DEEIX-Chat", url: "https://github.com/DEEIX-AI/DEEIX-Chat", asset: github },
    { label: labels.blog, value: "blog.cheny.me", url: "https://blog.cheny.me/", icon: Newspaper },
    { label: labels.contact, value: "support@deeix.com", url: "mailto:support@deeix.com", icon: Mail },
  ];
  const open = (url: string) => void action.run(() => Linking.openURL(url));
  const details = [version.value?.product, version.value?.version, version.value?.buildID || version.value?.commit].filter(Boolean).join(" · ");
  return (
    <View style={styles.page}>
      <SettingsSection title={labels.title}>
        <View style={styles.hero}>
          <View style={styles.brand}>
            <View style={styles.brandFrame}>
              <Image source={require("../../assets/login-logo.png")} resizeMode="contain" accessibilityLabel="DEEIX Chat"
                style={{ width: width >= 640 ? 176 : 144, height: 56, tintColor: dark ? "#ffffff" : undefined }} />
            </View>
            <View style={styles.version}>
              <Text style={[styles.small, { color: colors.muted }]}>{admin ? t("管理端", "Admin console") : labels.userConsole}</Text>
              <Text style={[styles.badge, { color: colors.foreground, backgroundColor: colorOpacity(colors.bubble, .8) }]}>
                v{packageInfo.version} <Text style={{ color: colors.muted }}>· {packageInfo.version.includes("-") ? t("预览版", "Prerelease") : t("稳定版", "Stable")}</Text>
              </Text>
              {versionActions}
            </View>
            {version.error ? <ResourceState error={version.error} retry={version.retry} /> : details ? (
              <View style={styles.version}>
                <Text style={[styles.small, { color: colors.muted }]}>{t("服务版本", "Server version")}</Text>
                <Text style={[styles.small, { color: colors.muted, flexShrink: 1 }]}>{details} · {session.origin}</Text>
              </View>
            ) : null}
          </View>
          <Text style={[styles.description, { color: colors.muted }]}>{labels.description}</Text>
        </View>
      </SettingsSection>
      <SettingsSection title={labels.details}>
        <View style={[styles.links, width >= 768 && styles.linksTablet]}>
          {links.map(({ label, value, url, icon: Icon, asset }) => (
            <Pressable key={label} accessibilityRole="link" accessibilityLabel={label + ", " + value}
              style={({ pressed }) => [styles.link, width >= 768 && styles.linkTablet,
                { borderColor: colorOpacity(colors.border, .6) }, pressed && { backgroundColor: colors.bubble }]}
              onPress={() => open(url)} disabled={action.busy}>
              <View style={styles.linkLabel}>
                {Icon ? <Icon color={colors.muted} size={14} strokeWidth={1.5} /> :
                  <Image source={asset} resizeMode="contain" style={{ width: 14, height: 14, tintColor: colors.muted }} />}
                <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 14, flexShrink: 1 }}>{label}</Text>
              </View>
              <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 14, fontWeight: "500", flexShrink: 1 }}>{value}</Text>
            </Pressable>
          ))}
        </View>
        <View style={styles.footer}>
          <Text style={[styles.small, { color: colors.muted }]}>{labels.copyright}</Text>
          <Pressable accessibilityRole="link" onPress={() => open("https://www.apache.org/licenses/LICENSE-2.0")} style={styles.license}>
            <Text style={[styles.small, { fontWeight: "500", color: colors.foreground }]}>{labels.license}</Text>
            <ExternalLink color={colors.muted} size={12} strokeWidth={1.5} />
          </Pressable>
          {action.error && <SettingNote error>{action.error}</SettingNote>}
        </View>
      </SettingsSection>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 24 },
  hero: { paddingHorizontal: 2, gap: 20 },
  brand: { gap: 10 },
  brandFrame: { height: 56, justifyContent: "center" },
  version: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  small: { fontSize: 12, lineHeight: 16 },
  badge: { fontSize: 12, lineHeight: 16, fontWeight: "500", paddingHorizontal: 8, paddingVertical: 1, borderRadius: 6, overflow: "hidden" },
  description: { maxWidth: 760, fontSize: 14, lineHeight: 24 },
  links: { paddingHorizontal: 2 },
  linksTablet: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between" },
  link: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 16, borderBottomWidth: 1, paddingHorizontal: 10, paddingVertical: 12, minWidth: 0 },
  linkTablet: { width: "48%" },
  linkLabel: { flexDirection: "row", alignItems: "center", minWidth: 0, flexShrink: 1, gap: 10 },
  footer: { paddingHorizontal: 2, paddingTop: 16, gap: 4 },
  license: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 4 },
});
