import type { BrandingResponse } from "@deeix/api-contract";
import { ADMIN_SECTIONS, DEFAULT_ADMIN_SECTION, DEFAULT_SETTINGS_SECTION, SETTINGS_SECTIONS, type AdminSection, type CapabilityFlags, type Feature } from "@deeix/core";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { NativeAdminSection } from "../admin/NativeAdminSection";
import { TextButton } from "../chat/ui/controls";
import type { SessionHost } from "../session/host";
import { useSessionRead } from "../session/session-data";
import { sessionReadStore } from "../session/session-read-cache";
import { useMobileCapabilities } from "../session/use-mobile-capabilities";
import { NativeUserSettingsSection } from "../settings/NativeUserSettingsSection";
import { useNativePersonalProviderAccess } from "../settings/api";
import { settingsMessages } from "../settings/messages";
import { useMobileTheme } from "../theme/mobile-theme";
import { WorkspacePanelLayout } from "./workspace-layout";
import type { NativeSectionRoute } from "./workspaceRoutes";

const adminLabels = {
  statistics: ["统计", "Statistics"],
  users: ["账户", "Accounts"],
  groups: ["权限组", "Permission Groups"],
  upstreams: ["上游", "Upstreams"],
  models: ["模型", "Models"],
  tools: ["工具", "Tools"],
  speech: ["语音", "Speech"],
  vision: ["图像理解", "Image understanding"],
  billing: ["计费", "Billing"],
  announcements: ["公告", "Announcements"],
  logs: ["日志", "Logs"],
  "content-moderation": ["内容审核", "Content moderation"],
  login: ["登录认证", "Sign-in & auth"],
  conversation: ["会话配置", "Conversation"],
  files: ["文件与检索", "Files & retrieval"],
  "knowledge-bases": ["知识库", "Knowledge bases"],
  "user-keys": ["BYOK", "BYOK"],
  about: ["关于", "About"],
} satisfies Record<AdminSection, [string, string]>;

type Props = { route: NativeSectionRoute; session: SessionHost; onSection: (route: NativeSectionRoute) => void };
type PanelProps = Props & { flags: CapabilityFlags; customBrand: boolean };

function sectionAvailable(item: { id: string; feature?: Feature }, flags: CapabilityFlags) {
  return item.feature === undefined || flags[item.feature];
}

function SettingsWorkspace({ route, session, flags, customBrand, onSection }: PanelProps & {
  route: Extract<NativeSectionRoute, { area: "settings" }>;
}) {
  const { colors } = useMobileTheme();
  const access = useNativePersonalProviderAccess(session, flags.multiUser);
  const english = session.user.locale === "en-US";
  const messages = settingsMessages(session.user.locale);
  const pendingModels = route.section === "models" && flags.multiUser && !access.loaded && access.error === undefined;
  const modelAccessFailed = route.section === "models" && flags.multiUser && access.error !== undefined;
  const rows = SETTINGS_SECTIONS.filter((entry) => sectionAvailable(entry, flags)
    && entry.id !== "network" && (entry.id !== "models" || access.enabled)).map(({ id }) => ({
    id,
    title: messages[id],
    open: () => onSection({ area: "settings", section: id }),
  }));
  const selected = rows.find(({ id }) => id === route.section)?.id ?? DEFAULT_SETTINGS_SECTION;
  return (
    <WorkspacePanelLayout title={messages.title} navigationLabel={messages.navigation} rows={rows}
      attributionLocale={customBrand ? session.user.locale : undefined}
      selected={pendingModels || modelAccessFailed ? route.section ?? undefined : selected}>
      {pendingModels ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.accent} accessibilityLabel={english ? "Loading" : "正在加载"} />
          </View>
        ) : modelAccessFailed ? (
          <View style={styles.center}>
            <Text accessibilityRole="alert" style={{ color: colors.danger }}>
              {english ? "Unable to check access to model providers." : "暂时无法读取模型服务权限。"}
            </Text>
            <TextButton colors={colors} label={english ? "Retry" : "重试"} onPress={() => void access.reload()} />
          </View>
        ) : <NativeUserSettingsSection section={selected} session={session} openPlans={route.openPlans} />}
    </WorkspacePanelLayout>
  );
}

function AdminWorkspace({ route, session, flags, customBrand, onSection }: PanelProps & {
  route: Extract<NativeSectionRoute, { area: "admin" }>;
}) {
  const { colors } = useMobileTheme();
  const english = session.user.locale === "en-US";
  const role = session.user.role;
  const allowed = role === "admin" || role === "superadmin";
  const rows = ADMIN_SECTIONS.filter((entry) => allowed && sectionAvailable(entry, flags)
    && (entry.id !== "content-moderation" || role === "superadmin")).map(({ id }) => ({
    id,
    title: adminLabels[id][english ? 1 : 0],
    open: () => onSection({ area: "admin", section: id }),
  }));
  const selected = rows.find(({ id }) => id === route.section)?.id ?? rows.find(({ id }) => id === DEFAULT_ADMIN_SECTION)?.id ?? rows[0]?.id;
  const title = english ? "Admin" : "管理";
  return (
    <WorkspacePanelLayout title={title} navigationLabel={title} rows={rows} selected={selected}
      attributionLocale={customBrand ? session.user.locale : undefined} admin>
      {selected ? <NativeAdminSection key={selected} section={selected} session={session}
        onNavigate={(section: "models" | "upstreams") => onSection({ area: "admin", section })} /> : !allowed ? (
        <View style={styles.center}>
          <Text style={{ color: colors.muted }}>{english ? "You don’t have access to this page." : "您无权访问此页面"}</Text>
        </View>
      ) : null}
    </WorkspacePanelLayout>
  );
}

export function NativeWorkspaceScreen({ route, ...props }: Props) {
  const flags = useMobileCapabilities(props.session);
  const brandStore = sessionReadStore(props.session, "branding", (signal) =>
    props.session.publicJSON<BrandingResponse>("/branding", undefined, signal), { ttl: 60_000 });
  const customBrand = Boolean(useSessionRead(brandStore).value?.logoURL);
  return route.area === "settings"
    ? <SettingsWorkspace route={route} flags={flags} customBrand={customBrand} {...props} />
    : <AdminWorkspace route={route} flags={flags} customBrand={customBrand} {...props} />;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 18 },
});
