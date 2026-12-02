import type { SettingsSection } from "@deeix/core";
import { useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, useWindowDimensions } from "react-native";
import type { SessionHost } from "../session/host";
import { useMobileCapabilities } from "../session/use-mobile-capabilities";
import { AboutSettings } from "./AboutSettings";
import { AccountSettings } from "./AccountSettings";
import { ChatSettings } from "./ChatSettings";
import { GeneralSettings } from "./GeneralSettings";
import { ModelSettings } from "./ModelSettings";
import { SubscriptionSettings } from "./SubscriptionSettings";
import { SettingNote, SettingsLocale, SettingsToastProvider, useSettingsText } from "./controls";

type Props = { section: SettingsSection; session: SessionHost; openPlans?: boolean };

function SettingsContent({ section, session, openPlans }: Props) {
  const flags = useMobileCapabilities(session);
  const t = useSettingsText();
  const unavailable = <SettingNote>{t("当前服务未启用此功能。", "This feature is unavailable on this server.")}</SettingNote>;
  switch (section) {
    case "general": return <GeneralSettings session={session} />;
    case "chat": return <ChatSettings session={session} />;
    case "account": return <AccountSettings session={session} />;
    case "models": return flags.multiUser ? <ModelSettings session={session} /> : unavailable;
    case "subscription": return flags.billingGating ? <SubscriptionSettings session={session} openPlans={openPlans} /> : unavailable;
    case "about": return <AboutSettings session={session} />;
    case "network": return unavailable;
  }
}

export function NativeUserSettingsSection({ section, session, openPlans }: Props) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const { width } = useWindowDimensions();
  return (
    <SettingsLocale.Provider value={session.user.locale === "en-US"}>
      <SettingsToastProvider>
        <ScrollView key={section} style={styles.scroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: width >= 1280 ? 40 : 32 }}>
          <SettingsContent section={section} session={session} openPlans={openPlans} />
        </ScrollView>
      </SettingsToastProvider>
    </SettingsLocale.Provider>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1, minHeight: 0, minWidth: 0 },
});
