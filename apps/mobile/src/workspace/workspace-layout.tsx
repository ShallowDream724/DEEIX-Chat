import { ArrowLeft, ChevronRight } from "lucide-react-native";
import { useEffect, useRef, type ReactNode } from "react";
import { BackHandler, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { IconButton, MenuRow } from "../chat/ui/controls";
import { useMobileTheme } from "../theme/mobile-theme";

type NavigationRow = { id: string; title: string; open: () => void };

export function WorkspaceLayout({ title, english, rows, onBack, backEnabled = true, children }: {
  title: string; english: boolean; rows?: NavigationRow[]; onBack: () => void; backEnabled?: boolean; children?: ReactNode;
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
        <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, !backEnabled && styles.noBack, { color: colors.foreground }]}>
          {title}
        </Text>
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

const styles = StyleSheet.create({
  screen: { flex: 1, minHeight: 0 },
  toolbar: { alignItems: "center", borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", minHeight: 51, paddingHorizontal: 4 },
  title: { flex: 1, fontSize: 16, fontWeight: "600", paddingRight: 13 },
  noBack: { paddingLeft: 12 },
  index: { alignItems: "center", paddingHorizontal: 16, paddingVertical: 9 },
  list: { width: "100%", maxWidth: 700 },
  separator: { borderTopWidth: StyleSheet.hairlineWidth },
});
