import type { Token, Tokens } from 'marked';
import { useMemo, useState, type ReactNode } from 'react';
import { I18nManager, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View, type LayoutChangeEvent, type TextStyle } from 'react-native';
import { prepareMarkdownTable, resolveMarkdownTableWidths, tableCellPaddingEnd } from './message-markdown-table-layout';
import type { ChatTheme } from './theme';

type Props = {
  table: Tokens.Table;
  colors: ChatTheme;
  capture?: boolean;
  fontDelta: number;
  fontFamily?: string;
  fontWeight?: TextStyle['fontWeight'];
  renderInline: (tokens: Token[], equationWidth: number, fontSize: number) => ReactNode;
};

const monospace = Platform.OS === 'ios' ? 'Menlo' : 'monospace';

export function MessageMarkdownTable({ table, colors, capture, fontDelta, fontFamily, fontWeight, renderInline }: Props) {
  const { width: screenWidth, fontScale } = useWindowDimensions();
  const [availableWidth, setAvailableWidth] = useState(0);
  const model = useMemo(() => prepareMarkdownTable(table), [table]);
  const { rows, columns } = model;
  const fontSize = (capture ? 12 : 14) * (1 + fontDelta / 15);
  const layout = useMemo(() => capture ? undefined : resolveMarkdownTableWidths(model, {
    availableWidth,
    narrowScreen: screenWidth <= 480,
    scaledFontSize: fontSize * fontScale,
    monospace: fontFamily === monospace,
  }), [availableWidth, capture, fontFamily, fontScale, fontSize, model, screenWidth]);
  const onLayout = (event: LayoutChangeEvent) =>
    setAvailableWidth(Math.floor(event.nativeEvent.layout.width));

  const tableRows = rows.map((row, rowIndex) => (
    <View key={rowIndex} style={[
      styles.row,
      (rowIndex < rows.length - 1 || capture) && styles.separator,
      { borderBottomColor: colors.border },
      capture && { backgroundColor: row.length > 0 && row.every((cell) => cell.header) ? colors.bubble : colors.surface },
    ]}>
      {columns.map((type, cellIndex) => {
        const cell = row[cellIndex];
        const header = cell?.header;
        const lineHeight = capture ? 17 + fontDelta : Math.round(fontSize * (header ? 1.7 : 1.6));
        const breakGap = header ? 0 : Math.max(0, ((capture ? 26 : 32) - lineHeight) * fontScale);
        const cellWidth = layout?.widths[cellIndex];
        const inlineWidth = cellWidth === undefined
          ? (availableWidth ? Math.min(90, availableWidth / columns.length - 8) : 90)
          : cellWidth - tableCellPaddingEnd;
        const alignment = type === 'numeric' ? 'end' : cell?.align ?? 'start';
        const textAlign = alignment === 'start' ? (I18nManager.isRTL ? 'right' : 'left')
          : alignment === 'end' ? (I18nManager.isRTL ? 'left' : 'right') : alignment;

        return <View key={cellIndex} style={[
          styles.cell, header && styles.headerCell,
          capture ? styles.captureCell : { width: cellWidth },
          { gap: breakGap },
        ]}>
          {(cell?.lines ?? [[]]).map((line, lineIndex) => (
            <Text key={lineIndex} selectable={!capture} accessibilityRole={header ? 'header' : undefined}
              textBreakStrategy="simple" style={[
                styles.text, type === 'numeric' && styles.numeric,
                {
                  color: colors.foreground, textAlign, fontSize, lineHeight, minHeight: lineHeight * fontScale,
                  fontFamily: type === 'code' ? monospace : fontFamily,
                  fontWeight: header ? (capture ? '700' : fontWeight ?? '600') : fontWeight,
                },
              ]}>
              {line.length ? renderInline(line, Math.max(1, inlineWidth), fontSize) : '\u00a0'}
            </Text>
          ))}
        </View>;
      })}
    </View>
  ));

  if (!layout) return <View onLayout={onLayout} style={[styles.capture, { borderColor: colors.border }]}>{tableRows}</View>;
  return <ScrollView onLayout={onLayout} horizontal nestedScrollEnabled directionalLockEnabled
    scrollEnabled={layout.canScroll} showsHorizontalScrollIndicator={layout.canScroll} alwaysBounceHorizontal={false}
    overScrollMode="auto" style={styles.table}>
    <View>{tableRows}</View>
  </ScrollView>;
}

const styles = StyleSheet.create({
  table: { flexGrow: 0, maxWidth: '100%', marginVertical: 8 },
  row: { flexDirection: 'row' },
  separator: { borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { paddingEnd: tableCellPaddingEnd, paddingVertical: 8, justifyContent: 'center' },
  headerCell: { justifyContent: 'flex-end' },
  text: { includeFontPadding: false },
  numeric: { fontVariant: ['tabular-nums'] },
  capture: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 7 },
  captureCell: { flex: 1, flexBasis: 0, paddingHorizontal: 4, paddingEnd: 4, paddingVertical: 7 },
});
