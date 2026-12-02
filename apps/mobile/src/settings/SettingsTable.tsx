import type { ReactNode } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../theme/mobile-theme";
import { colorOpacity } from "./settings-layout";

type Column = { title: string; width: number; center?: boolean };
type Row = { id: string | number; cells: ReactNode[]; action?: ReactNode; muted?: boolean };

export function SettingsTable({ columns, rows, actionWidth = 56, rowHeight = 40, empty, loading }: {
  columns: Column[];
  rows: Row[];
  actionWidth?: number;
  rowHeight?: number;
  empty: string;
  loading?: boolean;
}) {
  const { colors } = useMobileTheme();
  const borderColor = colorOpacity(colors.border, .6);
  const minWidth = columns.reduce((sum, column) => sum + column.width, 0);
  const headerStyle = [styles.header, { backgroundColor: colorOpacity(colors.bubble, .3), borderColor }];
  function background(muted?: boolean) {
    return muted ? colorOpacity(colors.bubble, .24) : colors.background;
  }
  return (
    <View style={[styles.shell, { borderColor }]}>
      <View style={[styles.row, { height: styles.header.height + rows.length * rowHeight }]}>
        <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          style={styles.viewport} contentContainerStyle={styles.scrollContent}>
          <View style={{ minWidth, flex: 1 }}>
            <View style={headerStyle}>
              {columns.map(({ title, width, center }) => (
                <View key={title} style={[styles.cell, styles.headerCell, { flexBasis: width }, center && styles.center]}>
                  <Text numberOfLines={1} style={[styles.headerText, { color: colors.muted }]}>{title}</Text>
                </View>
              ))}
            </View>
            {rows.map(({ id, cells, muted }, index) => (
              <View key={id} style={[styles.row, {
                height: rowHeight, backgroundColor: background(muted), borderColor,
                borderBottomWidth: index === rows.length - 1 ? 0 : StyleSheet.hairlineWidth,
              }]}>
                {columns.map(({ title, width, center }, column) => (
                  <View key={title} style={[styles.cell, { flexBasis: width }, center && styles.center]}>
                    {cells[column]}
                  </View>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
        {actionWidth > 0 && <View style={[styles.actions, { width: actionWidth }]}>
          <View style={headerStyle} />
          {rows.map(({ id, action, muted }, index) => (
            <View key={id} style={[styles.action, {
              height: rowHeight, backgroundColor: background(muted), borderColor,
              borderBottomWidth: index === rows.length - 1 ? 0 : StyleSheet.hairlineWidth,
            }]}>{action}</View>
          ))}
        </View>}
      </View>
      {!rows.length && (
        <View style={styles.empty}>
          {loading ? <ActivityIndicator color={colors.muted} /> : <Text style={{ color: colors.muted, fontSize: 12 }}>{empty}</Text>}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  shell: { overflow: "hidden", borderWidth: 1, borderRadius: 8 },
  row: { flexDirection: "row", minWidth: 0 },
  viewport: { flex: 1, minWidth: 0 },
  scrollContent: { flexGrow: 1 },
  header: { flexDirection: "row", height: 34, borderBottomWidth: StyleSheet.hairlineWidth },
  headerText: { fontSize: 12, fontWeight: "500" },
  headerCell: { alignItems: "flex-start" },
  cell: { flexGrow: 1, flexShrink: 0, justifyContent: "center", overflow: "hidden", paddingHorizontal: 12 },
  center: { alignItems: "center" },
  actions: { flexShrink: 0 },
  action: { justifyContent: "center", alignItems: "flex-end", paddingHorizontal: 8 },
  empty: { minHeight: 52, alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
});
