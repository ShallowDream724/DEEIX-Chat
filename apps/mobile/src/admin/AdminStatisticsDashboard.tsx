import { normalizeBillingDisplayCurrency } from '@deeix/core/billing/billing-display';
import { Activity, BadgeDollarSign, Braces, CalendarDays, CircleCheck, Filter, RefreshCw, ShieldAlert, Timer, TriangleAlert, type LucideIcon } from 'lucide-react-native';
import { useCallback, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import { ResourceState, SettingActions, SettingButton, SettingInput, SettingNote, useSettingsText } from '../settings/controls';
import { colorOpacity } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminAction, AdminHeading, AdminPopoverAction, AdminSeparator, AdminTabs, adminPageStyles } from './AdminPageControls';
import { AdminStatisticsChart, statisticsCost, statisticsLatency, statisticsValue, type ModerationMetric, type StatisticsMetric } from './AdminStatisticsChart';
import { asRows, calendarRange, isRow, validCalendarRange, withQuery } from './admin-resource-data';
import type { AdminRow } from './admin-types';

type Filters = { params: Record<string, string>; onApply: (next: Record<string, string>) => void };

export function AdminStatisticsDashboard({ session, renderFilters, moderation }: {
  session: SessionHost; renderFilters: (props: Filters) => ReactNode; moderation: boolean;
}) {
  const t = useSettingsText();
  const { mutedSurface } = useMobileTheme();
  const [date, setDate] = useState(() => ({ ...calendarRange(30), preset: 30 }));
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [trend, setTrend] = useState<StatisticsMetric>('tokens');
  const [models, setModels] = useState<StatisticsMetric>('cost');
  const [users, setUsers] = useState<StatisticsMetric>('cost');
  const path = withQuery('/admin/usage-statistics', {
    start_date: date.start_date, end_date: date.end_date, ...filters, model_rank_by: models, user_rank_by: users,
  });
  const getStatistics = useCallback((signal: AbortSignal) => settingRequest<AdminRow>(session, path, 'GET', undefined, signal), [path, session]);
  const data = useSettingsResource(getStatistics);
  const getBilling = useCallback((signal: AbortSignal) => settingRequest<{ config?: { displayCurrency?: string; usdToCnyRate?: number; usdToCNYRate?: number } }>(
    session, '/admin/billing/config', 'GET', undefined, signal,
  ), [session]);
  const config = useSettingsResource(getBilling).value?.config;
  const billing = { currency: normalizeBillingDisplayCurrency(config?.displayCurrency), usdToCnyRate: config?.usdToCnyRate ?? config?.usdToCNYRate };
  const total = isRow(data.value?.totals) ? data.value.totals : {};
  const periods = asRows(data.value?.trend);
  const locale = session.user.locale || 'zh-CN';
  const loading = !data.value && !data.error;
  const activeFilters = Object.values(filters).filter(Boolean).length;
  const options = [
    { value: 'tokens', label: t('Token 数', 'Tokens') },
    { value: 'cost', label: t('费用', 'Cost') },
    { value: 'calls', label: t('调用数', 'Calls') },
  ] as const;
  const metrics: { icon: LucideIcon; label: string; value: string }[] = [
    { icon: BadgeDollarSign, label: t('费用', 'Cost'), value: statisticsCost(statisticsValue(total, 'billedUSD'), billing) },
    { icon: Braces, label: t('Token 数', 'Tokens'), value: statisticsValue(total, 'totalTokens').toLocaleString(locale) },
    { icon: Activity, label: t('调用数', 'Calls'), value: statisticsValue(total, 'callCount').toLocaleString(locale) },
    { icon: Timer, label: t('平均耗时', 'Average latency'), value: statisticsLatency(statisticsValue(total, 'avgLatencyMS'), locale) },
  ];
  const rangeLabel = date.preset ? t(`最近 ${date.preset} 天`, `Last ${date.preset} days`) : `${date.start_date} – ${date.end_date}`;
  const renderChart = (title: string, metric: StatisticsMetric, setMetric: (metric: StatisticsMetric) => void,
    group?: 'topModels' | 'topUsers') => <View style={styles.chartSection}>
    <AdminHeading title={title} actions={<AdminTabs options={options} value={metric} onChange={setMetric} variant="segmented" />} />
    <View style={[styles.pane, { backgroundColor: colorOpacity(mutedSurface, .30) }]}>
      <AdminStatisticsChart key={date.start_date + date.end_date} periods={periods} loading={loading} metric={metric} billing={billing} locale={locale}
        ranking={group ? asRows(data.value?.[group]) : undefined} titleKey={group === 'topModels' ? 'platformModelName' : 'userLabel'} />
    </View>
  </View>;
  return <View style={adminPageStyles.page}>
    <AdminHeading title={t('用量统计', 'Usage statistics')} actions={<>
      <AdminPopoverAction label={rangeLabel} icon={CalendarDays} minWidth={280}>
        {(close) => <DateRange initial={date} onApply={(value) => { setDate(value); close(); }} />}
      </AdminPopoverAction>
      <AdminPopoverAction label={t('筛选', 'Filter')} icon={Filter} minWidth={280} badge={activeFilters} active={activeFilters > 0}>
        {(close) => renderFilters({ params: filters, onApply: (next) => { setFilters(next); close(); } })}
      </AdminPopoverAction>
      <AdminAction label={t('刷新', 'Refresh')} icon={RefreshCw} disabled={loading} onPress={data.retry} />
    </>} />
    <MetricCards metrics={metrics} loading={loading} />
    {data.error && <ResourceState error={data.error} retry={data.retry} />}
    <AdminSeparator />
    {renderChart(t('用量趋势', 'Usage trend'), trend, setTrend)}
    <AdminSeparator />
    {renderChart(t('模型排名', 'Model ranking'), models, setModels, 'topModels')}
    <AdminSeparator />
    {renderChart(t('用户排名', 'User ranking'), users, setUsers, 'topUsers')}
    {moderation && <><AdminSeparator /><ModerationStatistics session={session} /></>}
  </View>;
}

function MetricCards({ metrics, loading }: {
  metrics: readonly { icon: LucideIcon; label: string; value: string }[]; loading: boolean;
}) {
  const { colors, mutedSurface } = useMobileTheme();
  const [viewWidth, setViewWidth] = useState(0);
  const columns = viewWidth >= 720 ? 4 : 2;
  const cardWidth = viewWidth ? Math.floor((viewWidth - (columns - 1) * 8) / columns) : undefined;
  return <View style={styles.cards} onLayout={(event) => setViewWidth(event.nativeEvent.layout.width)}>
    {metrics.map(({ icon: Icon, label, value }) => <View key={label} style={[styles.metric, { width: cardWidth, backgroundColor: colorOpacity(mutedSurface, .35) }]}>
      <View style={styles.metricLabel}><Icon size={16} strokeWidth={1.5} color={colors.subtle} />
        <Text numberOfLines={1} style={[styles.label, { color: colors.subtle }]}>{label}</Text></View>
      {loading ? <View style={[styles.skeletonValue, { backgroundColor: mutedSurface }]} />
        : <Text numberOfLines={1} style={[styles.metricValue, columns === 4 && styles.largeMetric, { color: colors.foreground }]}>{value}</Text>}
    </View>)}
  </View>;
}

const dayCounters = ['checkCount', 'hitCount', 'failureCount', 'latencyCount', 'latencySumMS'] as const;

function ModerationStatistics({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const { mutedSurface } = useMobileTheme();
  const [metric, setMetric] = useState<ModerationMetric>('checks');
  const load = useCallback((signal: AbortSignal) => settingRequest<{ items?: unknown }>(
    session, '/admin/content-moderation/stats', 'GET', undefined, signal,
  ), [session]);
  const data = useSettingsResource(load);
  const loading = !data.value && !data.error;
  const locale = session.user.locale || 'zh-CN';
  const byDate = new Map<string, Record<typeof dayCounters[number], number>>();
  const totals = { checkCount: 0, hitCount: 0, failureCount: 0 };
  for (const item of asRows(data.value?.items)) {
    if (String(item.category ?? '').trim()) continue;
    const date = String(item.statDate ?? '').slice(0, 10);
    if (!date) continue;
    const current = byDate.get(date) ?? { checkCount: 0, hitCount: 0, failureCount: 0, latencyCount: 0, latencySumMS: 0 };
    for (const field of dayCounters) current[field] += statisticsValue(item, field);
    byDate.set(date, current);
    totals.checkCount += statisticsValue(item, 'checkCount');
    totals.hitCount += statisticsValue(item, 'hitCount');
    totals.failureCount += statisticsValue(item, 'failureCount');
  }
  const periods = [...byDate].sort(([left], [right]) => left.localeCompare(right)).map(([periodStart, value]) => ({
    periodStart, ...value, avgLatencyMS: value.latencyCount > 0 ? value.latencySumMS / value.latencyCount : 0,
  }));
  const checksLabel = t('审核次数', 'Checks');
  const hitsLabel = t('命中次数', 'Hits');
  const failureLabel = t('失败次数', 'Failures');
  return <View style={styles.moderation}>
    <AdminHeading title={t('内容审核统计', 'Moderation statistics')} actions={
      <AdminAction label={t('刷新', 'Refresh')} icon={RefreshCw} disabled={loading} onPress={data.retry} />} />
    <MetricCards loading={loading} metrics={[
      { icon: Activity, label: checksLabel, value: totals.checkCount.toLocaleString(locale) },
      { icon: ShieldAlert, label: hitsLabel, value: totals.hitCount.toLocaleString(locale) },
      { icon: CircleCheck, label: t('命中率', 'Hit rate'), value: (totals.checkCount ? totals.hitCount / totals.checkCount : 0)
        .toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 }) },
      { icon: TriangleAlert, label: failureLabel, value: totals.failureCount.toLocaleString(locale) },
    ]} />
    {data.error && <ResourceState error={data.error} retry={data.retry} />}
    <View style={styles.chartSection}>
      <AdminHeading title={t('审核趋势', 'Moderation trend')} actions={<AdminTabs
        options={[{ value: 'checks', label: checksLabel }, { value: 'hits', label: hitsLabel }, { value: 'failures', label: failureLabel }]}
        value={metric} onChange={setMetric} variant="segmented" />} />
      <View style={[styles.pane, { backgroundColor: colorOpacity(mutedSurface, .30) }]}>
        <AdminStatisticsChart periods={periods} loading={loading} metric={metric} billing={{ currency: 'USD' }} locale={locale} />
      </View>
    </View>
  </View>;
}

type Range = ReturnType<typeof calendarRange> & { preset: number };

function DateRange({ initial, onApply }: { initial: Range; onApply: (value: Range) => void }) {
  const t = useSettingsText();
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState(false);
  return <>
    <SettingActions>
      {[7, 30, 90].map((days) => <SettingButton key={days} label={t(`最近 ${days} 天`, `Last ${days} days`)}
        primary={draft.preset === days} onPress={() => onApply({ ...calendarRange(days), preset: days })} />)}
      <SettingButton label={t('自定义', 'Custom')} primary={!draft.preset} onPress={() => setDraft({ ...draft, preset: 0 })} />
    </SettingActions>
    {!draft.preset && <>
      <SettingInput label={t('开始日期', 'Start date')} placeholder="YYYY-MM-DD" value={draft.start_date}
        onChangeText={(start_date) => { setError(false); setDraft({ ...draft, start_date }); }} />
      <SettingInput label={t('结束日期', 'End date')} placeholder="YYYY-MM-DD" value={draft.end_date}
        onChangeText={(end_date) => { setError(false); setDraft({ ...draft, end_date }); }} />
      {error && <SettingNote error>{t('请填写有效的起止日期，范围最多 366 天。', 'Enter both dates and choose a range of up to 366 days.')}</SettingNote>}
      <SettingActions><SettingButton label={t('应用', 'Apply')} primary onPress={() => {
        const start_date = draft.start_date.trim();
        const end_date = draft.end_date.trim();
        if (!start_date || !end_date || !validCalendarRange(start_date, end_date)) setError(true);
        else onApply({ start_date, end_date, preset: 0 });
      }} /></SettingActions>
    </>}
  </>;
}

const styles = StyleSheet.create({
  cards: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  metric: { minWidth: 0, minHeight: 75, borderRadius: 6, paddingHorizontal: 12, paddingVertical: 14, gap: 8 },
  metricLabel: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { fontSize: 12, lineHeight: 16, flexShrink: 1 },
  metricValue: { fontSize: 16, lineHeight: 21, fontWeight: '600', fontVariant: ['tabular-nums'] },
  largeMetric: { fontSize: 18, lineHeight: 23 },
  skeletonValue: { width: '68%', height: 21, borderRadius: 4 },
  chartSection: { gap: 16, paddingHorizontal: 4 },
  pane: { borderRadius: 6, padding: 8, minHeight: 316 },
  moderation: { gap: 16 },
});
