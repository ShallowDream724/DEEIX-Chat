import type { UsageDailyModelResponse, UsageDailyResponse, UsageMonthlyResponse } from '@deeix/api-contract';
import { formatBillingDisplayAmountFromUSD, formatBillingDisplayCompactAmountFromUSD, type BillingDisplayOptions } from '@deeix/core/billing/billing-display';
import { Activity, BadgeDollarSign, Braces, Timer } from 'lucide-react-native';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest, useSettingsResource } from './api';
import { ResourceState, useSettingsText } from './controls';
import { useSettingsMessages } from './messages';
import { colorOpacity } from './settings-layout';
import { BillingDivider, BillingHeading, BillingMetricTiles, BillingSegments, BillingText } from './subscription-ui';

type TrendView = 'daily' | 'monthly';
type Usage = UsageDailyResponse | UsageMonthlyResponse;
type ChartPoint = { key: string; date: Date; item: Usage; models: UsageDailyModelResponse[] };
const stackColors = ['#2563eb', '#06b6d4', '#f97316', '#7c3aed', '#22c55e', '#eab308', '#ec4899', '#4f46e5', '#14b8a6', '#ef4444'];
const otherModel = '__other_models__';

function usageTotals(items: readonly Pick<Usage, 'billedUSD' | 'totalTokens' | 'callCount' | 'avgLatencyMS' | 'recordCount'>[]) {
  let cost = 0;
  let tokens = 0;
  let calls = 0;
  let elapsed = 0;
  let records = 0;
  for (const item of items) {
    cost += item.billedUSD;
    tokens += item.totalTokens;
    calls += item.callCount;
    if (item.avgLatencyMS > 0 && item.recordCount > 0) {
      elapsed += item.avgLatencyMS * item.recordCount;
      records += item.recordCount;
    }
  }
  return { cost, tokens, calls, latency: records > 0 ? elapsed / records : 0 };
}

export function latencyLabel(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value < 1000) return Math.round(value) + ' ms';
  return (value / 1000).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' s';
}

function usageCost(value: number, display: BillingDisplayOptions) {
  const compact = formatBillingDisplayCompactAmountFromUSD(value, display, 0.0001);
  return compact.startsWith('< ') ? compact : formatBillingDisplayAmountFromUSD(value, display, {
    maximumFractionDigits: 4, minimumFractionDigits: value > 0 ? 0 : 2,
  });
}

function chartPoints(items: Usage[]) {
  const today = new Date();
  today.setHours(23, 59, 59, 999);
  return items.map((item): ChartPoint => {
    const key = 'monthStartAt' in item ? item.monthStartAt : item.usageDate;
    return { key, date: new Date(key), item, models: 'models' in item ? item.models ?? [] : [] };
  }).filter(({ date, item }) => Number.isFinite(date.getTime()) && ('monthStartAt' in item || date <= today))
    .sort((left, right) => left.date.getTime() - right.date.getTime());
}

export function UsageTrend({ session, display, wide }: { session: SessionHost; display: BillingDisplayOptions; wide: boolean }) {
  const { colors, chart1, mutedSurface } = useMobileTheme();
  const t = useSettingsText();
  const { usageTrend: messages } = useSettingsMessages().subscriptionPage;
  const locale = session.user.locale || undefined;
  const [view, setView] = useState<TrendView>('daily');
  const [hidden, setHidden] = useState<string[]>([]);
  const [selected, setSelected] = useState('');
  const [chartWidth, setChartWidth] = useState(300);
  const daily = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<UsageDailyResponse[]>(session, '/billing/usage/daily', 'GET', undefined, signal), [session]));
  const monthly = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<UsageMonthlyResponse[]>(session, '/billing/usage/monthly?months=12', 'GET', undefined, signal), [session]));
  const resource = view === 'monthly' ? monthly : daily;
  const items = useMemo(() => chartPoints(resource.value ?? []), [resource.value]);
  const total = useMemo(() => usageTotals(resource.value ?? []), [resource.value]);
  const modelNames = useMemo(() => {
    const modelTotals = new Map<string, number>();
    for (const { models } of items) for (const model of models) {
      const name = model.platformModelName || '—';
      modelTotals.set(name, (modelTotals.get(name) ?? 0) + model.totalTokens);
    }
    return [...modelTotals.keys()].sort((left, right) =>
      (modelTotals.get(right) ?? 0) - (modelTotals.get(left) ?? 0) || left.localeCompare(right));
  }, [items]);
  const topModels = modelNames.slice(0, stackColors.length);
  const legend = topModels.map((name, index) => ({ name, label: name, color: stackColors[index] }));
  if (modelNames.length > topModels.length) legend.push({ name: otherModel, label: messages.otherModels, color: '#64748b' });
  const hasModelSeries = legend.length > 0;
  if (!hasModelSeries) legend.push({ name: 'tokens', label: 'Tokens', color: chart1 });
  const visible = legend.filter(({ name }) => !hidden.includes(name));
  const seriesFor = (model: UsageDailyModelResponse) => {
    const name = model.platformModelName || '—';
    return topModels.includes(name) ? name : otherModel;
  };
  const columns = items.map((point) => {
    const totals = new Map<string, number>();
    for (const model of point.models) {
      const name = seriesFor(model);
      totals.set(name, (totals.get(name) ?? 0) + model.totalTokens);
    }
    const parts = visible.map((series) => ({
      ...series, tokens: hasModelSeries ? totals.get(series.name) ?? 0 : point.item.totalTokens,
    }));
    return { point, parts, tokens: parts.reduce((sum, part) => sum + part.tokens, 0) };
  });
  const max = Math.max(1, ...columns.map(({ tokens }) => tokens));
  const hasUsage = items.some(({ item }) => item.recordCount > 0 || item.callCount > 0 || item.billedUSD > 0 || item.totalTokens > 0);
  const active = items.find((point) => point.key === selected);
  const activeModels = active?.models.filter((model) => visible.some(({ name }) => name === seriesFor(model))) ?? [];
  const details = active && usageTotals(hasModelSeries ? activeModels : [active.item]);
  const axis = useMemo(() => new Intl.DateTimeFormat(locale, view === 'monthly' ? { month: 'short' } : { month: '2-digit', day: '2-digit' }), [locale, view]);
  const fullDate = useMemo(() => new Intl.DateTimeFormat(locale, view === 'monthly' ? { year: 'numeric', month: 'long' } : { dateStyle: 'medium' }), [locale, view]);
  const number = (value: number) => value.toLocaleString(locale);
  const chartHeight = 236;
  const columnWidth = Math.max(view === 'monthly' ? 28 : 14, chartWidth / Math.max(1, items.length));
  const tickStep = Math.max(1, Math.ceil(44 / columnWidth));
  const toggle = (name: string) => setHidden((current) => current.includes(name) ? current.filter((item) => item !== name) : [...current, name]);

  return <View style={[trendStyles.section, wide && trendStyles.wideSection]}>
    <View style={trendStyles.header}>
      <BillingHeading>{view === 'daily' ? messages.dailyTitle : messages.monthlyTitle}</BillingHeading>
      <BillingSegments label={t('统计周期', 'Period')} value={view}
        options={[{ value: 'daily', label: messages.daily }, { value: 'monthly', label: messages.monthly }]}
        onChange={(next) => { setView(next); setSelected(''); setHidden([]); }} />
    </View>
    {!resource.value ? <ResourceState error={resource.error} retry={resource.retry} /> : <>
      <BillingMetricTiles wide={wide} items={[
        { icon: BadgeDollarSign, label: view === 'daily' ? messages.metrics.periodCost : messages.metrics.yearCost, value: usageCost(total.cost, display) },
        { icon: Braces, label: messages.metrics.totalTokens, value: number(total.tokens) },
        { icon: Activity, label: messages.metrics.totalCalls, value: number(total.calls) },
        { icon: Timer, label: messages.metrics.averageLatency, value: total.latency ? latencyLabel(total.latency) : '0' },
      ]} />
      <View style={[trendStyles.card, { backgroundColor: colorOpacity(mutedSurface, .35) }]}>
        <View style={[trendStyles.header, trendStyles.chartHeader]}>
          <BillingText strong>{view === 'daily' ? messages.dailyUsage : messages.monthlyUsage}</BillingText>
          {items.length > 0 && <BillingText muted lines={1}>{axis.format(items[0].date)} - {axis.format(items[items.length - 1].date)}</BillingText>}
        </View>
        {hasUsage ? <>
          <View onLayout={(event) => setChartWidth(event.nativeEvent.layout.width)}>
            <ScrollView horizontal nestedScrollEnabled>
              <View style={{ flexDirection: 'row' }}>
                <View style={[StyleSheet.absoluteFill, { height: chartHeight, justifyContent: 'space-between' }]} pointerEvents="none">
                  {[0, 1, 2, 3].map((line) => <View key={line} style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />)}
                </View>
                {columns.map(({ point, parts, tokens }, index) => <Pressable key={point.key} accessibilityRole="button"
                  accessibilityLabel={fullDate.format(point.date) + ', ' + number(tokens) + ' tokens'}
                  accessibilityState={{ selected: selected === point.key }}
                  onPress={() => setSelected(selected === point.key ? '' : point.key)} style={{ width: columnWidth }}>
                  <View style={{ height: chartHeight, justifyContent: 'flex-end', alignItems: 'center', opacity: active && active.key !== point.key ? .58 : 1 }}>
                    <View style={{ width: Math.min(42, columnWidth * .74), borderTopLeftRadius: 3, borderTopRightRadius: 3, overflow: 'hidden' }}>
                      {parts.filter((part) => part.tokens > 0).reverse().map((part) => <View key={part.name} style={{
                        height: chartHeight * part.tokens / max, backgroundColor: part.color,
                      }} />)}
                    </View>
                  </View>
                  <View style={{ height: 24, justifyContent: 'flex-end' }}>
                    {index % tickStep === 0 && <View style={{ position: 'absolute', left: 1, bottom: 0, width: columnWidth * tickStep }} pointerEvents="none">
                      <BillingText muted>{axis.format(point.date)}</BillingText>
                    </View>}
                  </View>
                </Pressable>)}
              </View>
            </ScrollView>
          </View>
          <View style={trendStyles.legend}>
            {legend.map((item) => <Pressable key={item.name} accessibilityRole="button" accessibilityState={{ selected: !hidden.includes(item.name) }}
              onPress={() => toggle(item.name)} style={[trendStyles.legendItem, { opacity: hidden.includes(item.name) ? .5 : 1 }]}>
              <View style={[trendStyles.dot, { backgroundColor: item.color }]} />
              <BillingText muted>{item.label}</BillingText>
            </Pressable>)}
          </View>
          {active && details && <>
            <BillingDivider />
            <BillingText strong>{fullDate.format(active.date)}</BillingText>
            <BillingText muted>{number(details.tokens)} Tokens · {usageCost(details.cost, display)} · {t(`${number(details.calls)} 次调用`, `${number(details.calls)} calls`)} · {latencyLabel(details.latency)}</BillingText>
            {hasModelSeries && visible.map((series) => {
              const tokens = activeModels.reduce((sum, model) => sum + (seriesFor(model) === series.name ? model.totalTokens : 0), 0);
              return tokens > 0 && <View key={series.name} style={trendStyles.legendItem}>
                <View style={[trendStyles.dot, { backgroundColor: series.color }]} />
                <BillingText muted>{series.label} · {number(tokens)} Tokens</BillingText>
              </View>;
            })}
          </>}
        </> : <View style={trendStyles.empty}><BillingText muted>{messages.empty}</BillingText></View>}
      </View>
    </>}
  </View>;
}

const trendStyles = StyleSheet.create({
  section: { gap: 16 },
  wideSection: { gap: 20 },
  header: { flexDirection: 'row', minHeight: 36, alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  chartHeader: { minHeight: 28, paddingHorizontal: 4 },
  card: { borderRadius: 6, padding: 12, gap: 12 },
  empty: { height: 220, alignItems: 'center', justifyContent: 'center' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 24, flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
});
