import { ArrowLeft, ChevronRight } from "lucide-react-native";
import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { BackHandler, Image, Linking, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { AdminRefreshScrollView } from "../admin/AdminRefreshScrollView";
import { IconButton, MenuRow } from "../chat/ui/controls";
import { useMobileTheme } from "../theme/mobile-theme";

type NavigationRow = { id: string; title: string; open: () => void };

export function WorkspaceLayout({ title, english, rows, onBack, backEnabled = true, showTitle = true, children }: {
  title: string; english: boolean; rows?: NavigationRow[]; onBack: () => void; backEnabled?: boolean; showTitle?: boolean; children?: ReactNode;
}) {
  const { colors } = useMobileTheme();
  const offset = useRef(0);

  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (backEnabled) onBack();
      return true;
    });
    return () => listener.remove();
  }, [backEnabled, onBack]);

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: colors.background }]}>
      <View style={[styles.toolbar, { borderBottomColor: colors.border }]}>
        {backEnabled && <IconButton icon={ArrowLeft} label={english ? "Back" : "返回"} colors={colors} size={48} onPress={onBack} />}
        {showTitle && <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, !backEnabled && styles.noBack, { color: colors.foreground }]}>
          {title}
        </Text>}
      </View>
      {rows ? (
        <ScrollView style={styles.screen} contentContainerStyle={styles.index}
          contentOffset={{ x: 0, y: offset.current }} keyboardShouldPersistTaps="handled"
          onScroll={(event) => { offset.current = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={32}>
          <View style={styles.list}>
            {rows.map((row, index) => (
              <View key={row.id} style={index ? [styles.separator, { borderTopColor: colors.border }] : undefined}>
                <MenuRow colors={colors} label={row.title} onPress={row.open}
                  tail={<ChevronRight size={17} strokeWidth={1.6} color={colors.subtle} accessible={false} />} />
              </View>
            ))}
          </View>
        </ScrollView>
      ) : <View style={styles.screen}>{children}</View>}
    </SafeAreaView>
  );
}

export function WorkspacePanelLayout({ title, navigationLabel, rows, selected, admin, attributionLocale, children }: {
  title: string;
  navigationLabel: string;
  rows: NavigationRow[];
  selected?: string;
  admin?: boolean;
  attributionLocale?: string;
  children: ReactNode;
}) {
  const { colors, dark, sidebar } = useMobileTheme();
  const { width } = useWindowDimensions();
  const wide = width >= 1280;
  const tabs = useRef<ScrollView>(null);
  const bounds = useRef(new Map<string, { x: number; width: number }>());
  const viewport = useRef(0);
  const scrollOffset = useRef(0);
  const revealSelectedTab = useCallback(() => {
    const target = selected && bounds.current.get(selected);
    if (wide || !target || !viewport.current) return;
    const { x, width } = target;
    const inset = admin ? adminTabInset : 0;
    const end = x + width + inset - viewport.current;
    const next = Math.max(0, Math.min(x - inset, Math.max(end, scrollOffset.current)));
    if (next !== scrollOffset.current) tabs.current?.scrollTo({ x: next, animated: false });
  }, [admin, selected, wide]);

  useEffect(revealSelectedTab, [revealSelectedTab]);

  const entries = rows.map((row) => {
    const active = row.id === selected;
    return (
      <Pressable key={row.id} accessibilityRole="tab" accessibilityState={{ selected: active }}
        onLayout={({ nativeEvent }) => {
          bounds.current.set(row.id, nativeEvent.layout);
          if (active) revealSelectedTab();
        }}
        onPress={row.open}
        style={({ pressed }) => [panelStyles.tab, wide && panelStyles.wideTab, (active || pressed) && {
          backgroundColor: admin ? sidebar.accent : sidebar.settingsAccent,
        }]}>
        {({ pressed }) => (
          <Text numberOfLines={1} style={[panelStyles.tabText, { color: active || pressed ? sidebar.accentForeground : sidebar.foreground }]}>{row.title}</Text>
        )}
      </Pressable>
    );
  });
  const shell = [
    panelStyles.shell,
    { backgroundColor: colors.background, paddingHorizontal: wide ? 0 : width >= 768 ? 24 : 12 },
    wide && panelStyles.wideShell,
  ];
  const navigation = (
    <View style={[panelStyles.navigation, wide && panelStyles.wideNavigation]}>
      <View style={[panelStyles.heading, wide && panelStyles.wideHeading]}>
        <Text accessibilityRole="header" style={[panelStyles.headingText, { color: colors.foreground }, wide && panelStyles.wideHeadingText]}>{title}</Text>
      </View>
      {!!rows.length && (wide ? (
        <View accessibilityRole="tablist" accessibilityLabel={navigationLabel} style={panelStyles.verticalTabs}>{entries}</View>
      ) : (
        <ScrollView ref={tabs} horizontal showsHorizontalScrollIndicator={Boolean(admin)} accessibilityRole="tablist"
          fadingEdgeLength={admin ? 12 : undefined}
          accessibilityLabel={navigationLabel} style={panelStyles.tabsViewport}
          contentContainerStyle={[panelStyles.horizontalTabs, admin && panelStyles.adminTabs]}
          onLayout={({ nativeEvent }) => { viewport.current = nativeEvent.layout.width; revealSelectedTab(); }}
          onContentSizeChange={admin ? revealSelectedTab : undefined}
          onScroll={({ nativeEvent }) => { scrollOffset.current = nativeEvent.contentOffset.x; }} scrollEventThrottle={32}>
          {entries}
        </ScrollView>
      ))}
    </View>
  );

  return (
    <View style={[panelStyles.screen, { backgroundColor: colors.background }]}>
      {admin ? (
        <AdminRefreshScrollView key={wide ? "wide" : "mobile"} style={panelStyles.screen} showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled" contentContainerStyle={shell}>
          {navigation}
          <View style={[panelStyles.content, wide && panelStyles.wideContent]}>{children}</View>
        </AdminRefreshScrollView>
      ) : (
        <View style={[panelStyles.screen, shell]}>
          {navigation}
          <View style={[panelStyles.screen, panelStyles.content, wide && panelStyles.wideContent]}>{children}</View>
        </View>
      )}
      {attributionLocale !== undefined && (
        <View style={panelStyles.attribution}>
          <Text style={[panelStyles.attributionText, { color: colors.muted }]}>
            {attributionLocale === "en-US" ? "Powered by" : "技术支持"}
          </Text>
          <Pressable accessibilityRole="link" accessibilityLabel={attributionLocale === "en-US" ? "DEEIX Chat on GitHub" : "GitHub 上的 DEEIX Chat"}
            hitSlop={8} onPress={() => { void Linking.openURL("https://github.com/DEEIX-AI/DEEIX-Chat").catch(() => {}); }}>
            <Image source={require("../../assets/login-logo.png")} resizeMode="contain" accessible={false}
              style={[panelStyles.attributionLogo, dark && { tintColor: "#ffffff" }]} />
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, minHeight: 0 },
  toolbar: { alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", minHeight: 51, paddingHorizontal: 4 },
  title: { flex: 1, fontSize: 16, fontWeight: "600", paddingRight: 13 },
  noBack: { paddingLeft: 12 },
  index: { alignItems: "center", paddingHorizontal: 16, paddingVertical: 9 },
  list: { width: "100%", maxWidth: 700 },
  separator: { borderTopWidth: StyleSheet.hairlineWidth },
});

const adminTabInset = 4;
const panelStyles = StyleSheet.create({
  screen: { flex: 1, minHeight: 0, minWidth: 0 },
  shell: { width: "100%", maxWidth: 1230, alignSelf: "center", gap: 16, paddingVertical: 16 },
  wideShell: { flexDirection: "row", gap: 32, paddingVertical: 24 },
  navigation: { flexShrink: 0, gap: 12 },
  wideNavigation: { width: 256, gap: 20 },
  heading: { height: 36, justifyContent: "center", paddingHorizontal: 4 },
  wideHeading: { height: 40 },
  headingText: { fontSize: 20, fontWeight: "600", lineHeight: 28 },
  wideHeadingText: { fontSize: 24, lineHeight: 32 },
  tabsViewport: { flexGrow: 0 },
  horizontalTabs: { flexDirection: "row", gap: 6, paddingBottom: 4 },
  adminTabs: { paddingHorizontal: adminTabInset },
  verticalTabs: { gap: 4 },
  tab: { height: 32, borderRadius: 6, paddingHorizontal: 12, flexShrink: 0, justifyContent: "center" },
  wideTab: { height: 36, paddingHorizontal: 14 },
  tabText: { fontSize: 14, fontWeight: "500", lineHeight: 20 },
  content: { width: "100%", maxWidth: 1080, minWidth: 0, alignSelf: "center" },
  wideContent: { width: "auto", flex: 1, alignSelf: "stretch", paddingTop: 80 },
  attribution: { position: "absolute", bottom: 16, right: 16, flexDirection: "row", alignItems: "center", gap: 6 },
  attributionText: { fontSize: 11, lineHeight: 12, fontWeight: "500", opacity: .7 },
  attributionLogo: { width: 46, height: 14, opacity: .65 },
});
