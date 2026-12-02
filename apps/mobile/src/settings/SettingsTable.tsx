import { useState, type ReactNode } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../theme/mobile-theme";
import { colorOpacity } from "./settings-layout";

type Column = { title: string; width: number; center?: boolean; grow?: boolean; header?: ReactNode };
type Row = { id: string | number; cells: ReactNode[]; action?: ReactNode; muted?: boolean; selected?: boolean };

export function SettingsTable({ columns, rows, actionWidth = 56, rowHeight = 40, empty, loading, loadingLabel }: {
  columns: Column[];
  rows: Row[];
  actionWidth?: number;
  rowHeight?: number;
  empty: string;
  loading?: boolean;
  loadingLabel?: string;
}) {
  const { colors } = useMobileTheme();
  const [viewportWidth, setViewportWidth] = useState(0);
  const borderColor = colorOpacity(colors.border, .6);
  const minWidth = columns.reduce((sum, column) => sum + column.width, 0);
  const flexibleByDefault = !columns.some((column) => column.grow);
  const headerStyle = [styles.header, { backgroundColor: colorOpacity(colors.bubble, .3), borderColor }];
  function background(muted?: boolean, selected?: boolean) {
    return selected ? colorOpacity(colors.bubble, .55) : muted ? colorOpacity(colors.bubble, .24) : colors.background;
  }
  function columnLayout({ width, grow }: Column) {
    return { flexBasis: width, flexGrow: (grow || flexibleByDefault) ? 1 : 0 };
  }
  return (
    <View style={[styles.shell, { borderColor }]}>
      <View style={[styles.row, { height: styles.header.height + rows.length * rowHeight }]}>
        <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator keyboardShouldPersistTaps="handled"
          onLayout={({ nativeEvent }) => setViewportWidth(nativeEvent.layout.width)}
          style={styles.viewport} contentContainerStyle={styles.scrollContent}>
          <View style={{ minWidth, flex: 1 }}>
            <View style={headerStyle}>
              {columns.map((column) => (
                <View key={column.title} style={[styles.cell, columnLayout(column), column.center && styles.center]}>
                  {column.header ?? <Text accessibilityRole="header" numberOfLines={1} style={[styles.headerText, { color: colors.muted }]}>{column.title}</Text>}
                </View>
              ))}
            </View>
            {rows.map(({ id, cells, muted, selected }, index) => (
              <View key={id} style={[styles.row, {
                height: rowHeight, backgroundColor: background(muted, selected), borderColor,
                borderBottomWidth: index === rows.length - 1 ? 0 : StyleSheet.hairlineWidth,
              }]}>
                {columns.map((column, index) => (
                  <View key={column.title} style={[styles.cell, columnLayout(column), column.center && styles.center]}>
                    {cells[index]}
                  </View>
                ))}
              </View>
            ))}
          </View>
        </ScrollView>
        {actionWidth > 0 && <View style={[styles.actions, { width: actionWidth }, viewportWidth > 0 && viewportWidth < minWidth && {
          borderLeftWidth: StyleSheet.hairlineWidth, borderColor,
        }]}>
          <View style={headerStyle} />
          {rows.map(({ id, action, muted, selected }, index) => (
            <View key={id} style={[styles.action, {
              height: rowHeight, backgroundColor: background(muted, selected), borderColor,
              borderBottomWidth: index === rows.length - 1 ? 0 : StyleSheet.hairlineWidth,
            }]}>{action}</View>
          ))}
        </View>}
      </View>
      {!rows.length && (
        <View style={styles.empty}>
          {loading && <ActivityIndicator color={colors.muted} />}
          {(loading ? loadingLabel : empty) ? <Text style={{ color: colors.muted, fontSize: 12 }}>{loading ? loadingLabel : empty}</Text> : null}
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
  header: { flexDirection: "row", height: 32, borderBottomWidth: StyleSheet.hairlineWidth },
  headerText: { fontSize: 11, fontWeight: "500" },
  cell: { flexShrink: 0, justifyContent: "center", overflow: "hidden", paddingHorizontal: 10 },
  center: { alignItems: "center" },
  actions: { flexShrink: 0 },
  action: { justifyContent: "center", alignItems: "center" },
  empty: { minHeight: 48, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center", paddingHorizontal: 10 },
});
