import { ADMIN_SECTIONS, SETTINGS_SECTIONS, type AdminSection, type CapabilityFlags, type Feature, type SettingsSection } from "@deeix/core";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { NativeAdminSection } from "../admin/NativeAdminSection";
import { TextButton } from "../chat/ui/controls";
import type { SessionHost } from "../session/host";
import { useMobileCapabilities } from "../session/use-mobile-capabilities";
import { NativeUserSettingsSection } from "../settings/NativeUserSettingsSection";
import { useNativePersonalProviderAccess } from "../settings/api";
import { useMobileTheme } from "../theme/mobile-theme";
import { WorkspaceLayout } from "./workspace-layout";
import type { NativeSectionRoute } from "./workspaceRoutes";

const settingsLabels = {
  general: ["通用", "General"],
  chat: ["对话", "Chat"],
  models: ["模型", "Models"],
  subscription: ["订阅", "Subscription"],
  account: ["账户", "Account"],
  network: ["网络", "Network"],
  about: ["关于", "About"],
} satisfies Record<SettingsSection, readonly [string, string]>;

const adminLabels = {
  statistics: "统计",
  users: "账户",
  groups: "权限组",
  upstreams: "上游",
  models: "模型",
  tools: "工具",
  speech: "语音",
  vision: "图像理解",
  billing: "计费",
  announcements: "公告",
  logs: "日志",
  "content-moderation": "内容审核",
  login: "登录认证",
  conversation: "会话配置",
  files: "文件与检索",
  "knowledge-bases": "知识库",
  "user-keys": "BYOK",
  about: "关于",
} satisfies Record<AdminSection, string>;

type Props = {
  route: NativeSectionRoute;
  session: SessionHost;
  onBack: () => void;
  onSection: (route: NativeSectionRoute) => void;
};

function sectionAvailable(item: { id: string; feature?: Feature }, flags: CapabilityFlags) {
  return item.feature === undefined || flags[item.feature];
}

function SettingsWorkspace({ route, session, flags, onBack, onSection }: Props & {
  route: Extract<NativeSectionRoute, { area: "settings" }>;
  flags: CapabilityFlags;
}) {
  const { colors } = useMobileTheme();
  const access = useNativePersonalProviderAccess(session, flags.multiUser);
  const english = session.user.locale === "en-US";
  const pendingModels = route.section === "models" && flags.multiUser && !access.loaded;
  const modelAccessFailed = route.section === "models" && flags.multiUser && access.error !== undefined;
  const rows = SETTINGS_SECTIONS.filter((entry) => sectionAvailable(entry, flags)
    && entry.id !== "network" && (entry.id !== "models" || access.enabled)).map(({ id }) => ({
    id,
    title: settingsLabels[id][english ? 1 : 0],
    open: () => onSection({ area: "settings", section: id }),
  }));
  const selected = rows.find(({ id }) => id === route.section);
  return (
    <WorkspaceLayout
      title={selected?.title ?? (english ? "Settings" : "设置")}
      english={english}
      onBack={onBack}
      rows={selected || pendingModels || modelAccessFailed ? undefined : rows}
    >
      {selected ? <NativeUserSettingsSection key={selected.id} section={selected.id} session={session} />
        : pendingModels ? (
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
        ) : null}
    </WorkspaceLayout>
  );
}

function AdminWorkspace({ route, session, flags, onBack, onSection }: Props & {
  route: Extract<NativeSectionRoute, { area: "admin" }>;
  flags: CapabilityFlags;
}) {
  const { colors } = useMobileTheme();
  const english = session.user.locale === "en-US";
  const role = session.user.role;
  const allowed = role === "admin" || role === "superadmin";
  const rows = ADMIN_SECTIONS.filter((entry) => allowed && sectionAvailable(entry, flags)
    && (entry.id !== "content-moderation" || role === "superadmin")).map(({ id, label }) => ({
    id,
    title: english ? label : adminLabels[id],
    open: () => onSection({ area: "admin", section: id }),
  }));
  const selected = rows.find(({ id }) => id === route.section);
  return (
    <WorkspaceLayout
      title={selected?.title ?? (english ? "Administration" : "管理后台")}
      english={english}
      onBack={onBack}
      rows={allowed && !selected ? rows : undefined}
    >
      {selected ? <NativeAdminSection key={selected.id} section={selected.id} session={session} /> : !allowed ? (
        <View style={styles.center}>
          <Text style={{ color: colors.muted }}>{english ? "You don’t have access to this page." : "您无权访问此页面"}</Text>
        </View>
      ) : null}
    </WorkspaceLayout>
  );
}

export function NativeWorkspaceScreen({ route, ...props }: Props) {
  const flags = useMobileCapabilities(props.session);
  return route.area === "settings"
    ? <SettingsWorkspace route={route} flags={flags} {...props} />
    : <AdminWorkspace route={route} flags={flags} {...props} />;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 18 },
});
