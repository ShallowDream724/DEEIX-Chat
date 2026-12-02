import { formatBillingDisplayAmountFromUSD, type BillingDisplayOptions } from '@deeix/core/billing/billing-display';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Rect, Stop, Text as SvgText } from 'react-native-svg';
import { useSettingsText } from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { asRows } from './admin-resource-data';
import type { AdminRow } from './admin-types';

export type StatisticsMetric = 'tokens' | 'calls' | 'cost';
export type ModerationMetric = 'checks' | 'hits' | 'failures';
const metricKeys = { tokens: 'totalTokens', calls: 'callCount', cost: 'billedUSD', checks: 'checkCount', hits: 'hitCount', failures: 'failureCount' } as const;
const stackColors = ['#2563eb', '#06b6d4', '#f97316', '#7c3aed', '#22c55e', '#eab308', '#ec4899', '#4f46e5', '#14b8a6', '#ef4444'];
const chartHeight = 320;
const baseline = 286;
const inset = 16;
type Series = { id: string; name: string; color: string; byDate?: ReadonlyMap<string, number> };

export function statisticsValue(row: AdminRow, key: string) {
  const value = Number(row[key] ?? 0);
  return Number.isFinite(value) ? value : 0;
}

export function statisticsCost(value: number, billing: BillingDisplayOptions) {
  return formatBillingDisplayAmountFromUSD(value, billing, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function statisticsLatency(value: number, locale: string) {
  if (value <= 0) return '0';
  return value < 1000 ? `${Math.round(value).toLocaleString(locale)}ms`
    : `${(value / 1000).toLocaleString(locale, { maximumFractionDigits: 2 })}s`;
}

export function AdminStatisticsChart({ periods, ranking, titleKey, metric, billing, locale, loading }: {
  periods: readonly AdminRow[];
  ranking?: readonly AdminRow[];
  titleKey?: string;
  metric: StatisticsMetric | ModerationMetric;
  billing: BillingDisplayOptions;
  locale: string;
  loading?: boolean;
}) {
  const t = useSettingsText();
  const { colors, chart1, chart2, mutedSurface } = useMobileTheme();
  const [width, setWidth] = useState(0);
  const [hovered, setHovered] = useState<number>();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const formatting = { notation: 'compact', maximumFractionDigits: 1 } as const;
  const format = (value: number) => metric === 'cost' ? statisticsCost(value, billing)
    : value.toLocaleString(locale, formatting);
  const metricLabels = {
    tokens: t('Token 数', 'Tokens'), calls: t('调用数', 'Calls'), cost: t('费用', 'Cost'),
    checks: t('审核次数', 'Checks'), hits: t('命中次数', 'Hits'), failures: t('失败次数', 'Failures'),
  };
  const metricLabel = metricLabels[metric];
  const latencyLabel = t('平均耗时', 'Average latency');
  const key = metricKeys[metric];
  const rank = ranking !== undefined;
  const periodKey = (row: AdminRow) => String(row.periodStart ?? '').slice(0, 10);
  const legend: Series[] = ranking ? ranking.map((item, index) => {
    const name = String(item[titleKey ?? ''] || item.username || item.vendor || item.id || '—');
    return { id: String(item.platformModelName || item.userID || item.userPublicID || name), name, color: stackColors[index % stackColors.length],
      byDate: new Map(asRows(item.trend).map((point) => [periodKey(point), statisticsValue(point, key)])) };
  }) : [{ id: 'metric', name: metricLabel, color: chart1 }, { id: 'latency', name: latencyLabel, color: chart2 }];
  const segments = periods.map((row) => legend.map((item) => hidden.has(item.id) ? 0
    : (item.byDate ? item.byDate.get(periodKey(row)) ?? 0 : item.id === 'metric' ? statisticsValue(row, key) : 0)));
  const totals = segments.map((values) => values.reduce((total, value) => total + value, 0));
  const max = Math.max(.000001, ...totals);
  const maxLatency = Math.max(1, ...periods.map((row) => statisticsValue(row, 'avgLatencyMS')));
  const hasData = rank ? legend.some((item) => [...(item.byDate?.values() ?? [])].some((value) => value > 0))
    : periods.some((row) => ['recordCount', ...Object.values(metricKeys)].some((field) => statisticsValue(row, field) > 0));
  const left = width < 420 ? 48 : 64;
  const right = rank ? 12 : width < 420 ? 34 : 52;
  const drawWidth = Math.max(1, width - left - right);
  const space = drawWidth / Math.max(1, periods.length);
  const barWidth = Math.min(44, Math.max(1, space * .64));
  const x = (index: number) => left + space * (index + .5);
  const y = (value: number, peak = max) => baseline - Math.max(0, value / peak) * (baseline - inset);
  const path = (values: number[], peak: number) => values.map((value, index) => `${index === 0 ? 'M' : 'L'} ${x(index)} ${y(value, peak)}`).join(' ');
  const line = path(totals, max);
  const latency = path(periods.map((row) => statisticsValue(row, 'avgLatencyMS')), maxLatency);
  const active = hovered === undefined ? undefined : periods[hovered];
  const tickInterval = Math.max(1, Math.ceil(54 / space));
  const onToggle = (id: string) => setHidden((previous) => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const ticks = [1, .75, .5, .25, 0];
  return <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} style={styles.chart}>
    {loading ? <View style={styles.loading}>{[.47, .68, .59, .82, .48, .64, .75, .58, .81].map((height, index) =>
      <View key={index} style={[styles.skeleton, { height: `${height * 100}%`, backgroundColor: mutedSurface }]} />)}</View>
      : !hasData ? <View style={styles.empty}><Text style={{ color: colors.subtle, fontSize: 12 }}>{t('暂无统计数据', 'No statistics available')}</Text></View>
      : width > 0 && <>
        <Svg width={width} height={chartHeight}>
          <Defs><LinearGradient id="usage-fill" x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="5%" stopColor={chart1} stopOpacity={.18} />
            <Stop offset="95%" stopColor={chart1} stopOpacity={.02} />
          </LinearGradient></Defs>
          {ticks.map((tick) => <SvgGrid key={tick} {...{ tick, y, max, left, width, right, rank, colors, format, maxLatency, locale }} />)}
          {periods.map((row, index) => index % tickInterval === 0 && <SvgText key={`${periodKey(row)}:${index}`}
            x={x(index)} y={307} textAnchor="middle" fill={colors.subtle} fontSize={10}>{periodKey(row).slice(5)}</SvgText>)}
          {rank ? segments.map((values, index) => {
            let bottom = baseline;
            return values.map((value, series) => {
              const height = baseline - y(value);
              bottom -= height;
              return height > 0 && <Rect key={`${index}:${series}`} x={x(index) - barWidth / 2} y={bottom}
                width={barWidth} height={height} fill={legend[series].color} />;
            });
          }) : <>
            {!hidden.has('metric') && line && <>
              <Path d={`${line} L ${x(periods.length - 1)} ${baseline} L ${x(0)} ${baseline} Z`} fill="url(#usage-fill)" />
              <Path d={line} stroke={chart1} strokeWidth={1.5} fill="none" strokeLinejoin="round" />
            </>}
            {!hidden.has('latency') && <Path d={latency} stroke={chart2} strokeWidth={1} strokeDasharray="3 3" fill="none" />}
          </>}
          {hovered !== undefined && active && <>
            <Line x1={x(hovered)} x2={x(hovered)} y1={inset} y2={baseline} stroke={colors.subtle} strokeDasharray="3 3" />
            {!rank && !hidden.has('metric') && <Circle cx={x(hovered)} cy={y(totals[hovered])} r={3} fill={chart1} />}
          </>}
          {periods.map((row, index) => <Rect key={`touch:${periodKey(row)}:${index}`} x={left + space * index} y={inset}
            width={space} height={baseline - inset} fill="transparent" onPress={() => setHovered(hovered === index ? undefined : index)} />)}
        </Svg>
        <View style={styles.legend}>
          {legend.map((item) => <Pressable key={item.id} accessibilityRole="checkbox" accessibilityLabel={item.name}
            accessibilityState={{ checked: !hidden.has(item.id) }} onPress={() => onToggle(item.id)}
            style={[styles.legendItem, { opacity: hidden.has(item.id) ? .45 : 1 }]}>
            <View style={[styles.swatch, { backgroundColor: item.color }]} />
            <Text numberOfLines={1} style={[styles.legendLabel, { color: colors.subtle }]}>{item.name}</Text>
          </Pressable>)}
        </View>
        {active && hovered !== undefined && <View style={[styles.tooltip, { backgroundColor: colors.background, borderColor: colors.border }]}>
          <Text style={[styles.legendLabel, { color: colors.foreground, fontWeight: '600' }]}>{periodKey(active)}</Text>
          {rank ? legend.map((item, index) => segments[hovered][index] > 0 && <TooltipValue key={item.id}
            label={item.name} value={format(segments[hovered][index])} color={colors.subtle} />) : <>
            <TooltipValue label={metricLabel} value={format(statisticsValue(active, key))} color={colors.subtle} />
            <TooltipValue label={latencyLabel} value={statisticsLatency(statisticsValue(active, 'avgLatencyMS'), locale)} color={colors.subtle} />
          </>}
        </View>}
      </>}
  </View>;
}

function SvgGrid({ tick, y, max, left, width, right, rank, colors, format, maxLatency, locale }: {
  tick: number; y: (value: number) => number; max: number; left: number; width: number; right: number; rank: boolean;
  colors: { border: string; subtle: string }; format: (value: number) => string; maxLatency: number; locale: string;
}) {
  const lineY = y(max * tick);
  return <>
    <Line x1={left} x2={width - right} y1={lineY} y2={lineY} stroke={colors.border} strokeDasharray="3 3" />
    <SvgText x={left - 5} y={lineY + 3} textAnchor="end" fontSize={10} fill={colors.subtle}>{format(max * tick)}</SvgText>
    {!rank && <SvgText x={width - right + 4} y={lineY + 3} fontSize={10} fill={colors.subtle}>{statisticsLatency(maxLatency * tick, locale)}</SvgText>}
  </>;
}

function TooltipValue({ label, value, color }: { label: string; value: string; color: string }) {
  return <View style={styles.tooltipRow}>
    <Text numberOfLines={1} style={[styles.legendLabel, { color }]}>{label}</Text>
    <Text style={[styles.legendLabel, { color }]}>{value}</Text>
  </View>;
}

const styles = StyleSheet.create({
  chart: { minWidth: 0, gap: 12 },
  empty: { height: 300, alignItems: 'center', justifyContent: 'center' },
  loading: { height: 300, flexDirection: 'row', gap: 8, padding: 20, paddingBottom: 32, alignItems: 'flex-end' },
  skeleton: { flex: 1, borderRadius: 4 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 8 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: 190, minHeight: 24 },
  legendLabel: { fontSize: 12, flexShrink: 1, fontVariant: ['tabular-nums'] },
  swatch: { width: 8, height: 8, borderRadius: 2 },
  tooltip: { alignSelf: 'center', maxWidth: '100%', minWidth: 220, paddingHorizontal: 12, paddingVertical: 10, gap: 6, borderRadius: 6, borderWidth: 1 },
  tooltipRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
});
