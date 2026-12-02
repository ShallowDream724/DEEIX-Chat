import type { UserDailyActivityItem } from '@deeix/api-contract';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest, useSettingsResource } from './api';
import { ResourceState, useSettingsText } from './controls';
import { BillingHeading, BillingMetricTiles, BillingSegments, BillingText } from './subscription-ui';

type ActivityMetric = 'tokens' | 'requests';
type ActivityDay = { date: string; requests: number; tokens: number };

function activityCalendar(items: UserDailyActivityItem[]) {
  const days: ActivityDay[] = items.map((item) => ({
    date: item.date.slice(0, 10),
    requests: Number(item.requestCount) || 0,
    tokens: Number(item.tokenUsage) || 0,
  })).sort((left, right) => left.date.localeCompare(right.date));
  let peak = 0;
  let total = 0;
  let active = 0;
  let longest = 0;
  let streak = 0;
  let previousStreak = 0;
  for (const day of days) {
    peak = Math.max(peak, day.tokens);
    total += day.requests;
    previousStreak = streak;
    if (day.requests > 0) {
      active += 1;
      streak += 1;
      longest = Math.max(longest, streak);
    } else {
      streak = 0;
    }
  }
  const first = days[0] ? new Date(days[0].date + 'T00:00:00').getDay() : 0;
  const cells: (ActivityDay | null)[] = [...Array.from({ length: first }, () => null), ...days];
  const weeks = Array.from({ length: Math.ceil(cells.length / 7) }, (_, index) => cells.slice(index * 7, index * 7 + 7));
  return {
    peak, total, active, longest, weeks,
    current: days.at(-1)?.requests === 0 ? previousStreak : streak,
    end: days.at(-1)?.date,
  };
}

export function SubscriptionActivity({ session, wide }: { session: SessionHost; wide: boolean }) {
  const t = useSettingsText();
  const { colors, dark } = useMobileTheme();
  const [metric, setMetric] = useState<ActivityMetric>('tokens');
  const [selected, setSelected] = useState<ActivityDay>();
  const [chartWidth, setChartWidth] = useState(640);
  const activity = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<UserDailyActivityItem[]>(session, '/user/stats/activity?days=365', 'GET', undefined, signal), [session]));
  const calendar = useMemo(() => activityCalendar(activity.value ?? []), [activity.value]);
  const locale = session.user.locale || undefined;
  const formatMonth = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short' }), [locale]);
  const formatDate = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }), [locale]);
  const months = useMemo(() => {
    if (!calendar.end) return [];
    const end = new Date(calendar.end + 'T00:00:00');
    return Array.from({ length: 12 }, (_, index) =>
      formatMonth.format(new Date(end.getFullYear(), end.getMonth() - 11 + index, 1)));
  }, [calendar.end, formatMonth]);
  const number = (value: number) => value.toLocaleString(locale);
  const dayCount = (days: number) => t(`${number(days)} 天`, `${number(days)} ${days === 1 ? 'day' : 'days'}`);
  const legendColor = dark ? '#22c55e' : '#16a34a';
  const shades = [colors.bubble, legendColor + '40', legendColor + '73', legendColor + 'b3', legendColor];
  const level = (day: ActivityDay) => {
    const value = metric === 'tokens' ? Math.ceil(day.tokens / Math.max(1, calendar.peak) * 4) : Math.ceil(day.requests / 5);
    return Math.max(0, Math.min(4, value));
  };
  const gridWidth = Math.max(640, chartWidth);
  const gap = 3;
  const cellSize = calendar.weeks.length ? (gridWidth - (calendar.weeks.length - 1) * gap) / calendar.weeks.length : 9;
  return <View style={styles.section}>
    <View style={styles.header}>
      <BillingHeading>{t('过去一年活跃概览', 'Activity over the past year')}</BillingHeading>
      <BillingSegments label={t('活跃指标', 'Activity metric')} value={metric} onChange={setMetric}
        options={[{ value: 'tokens', label: 'Tokens' }, { value: 'requests', label: t('请求', 'Requests') }]} />
    </View>
    {!activity.value ? <ResourceState error={activity.error} retry={activity.retry} /> : <>
      <BillingMetricTiles wide={wide} items={[
        { label: t('单日最高 Tokens', 'Highest daily tokens'), value: calendar.peak ? number(calendar.peak) : '—' },
        { label: t('当前连续活跃', 'Current streak'), value: dayCount(calendar.current) },
        { label: t('最长连续活跃', 'Longest streak'), value: dayCount(calendar.longest) },
        { label: t('活跃天数', 'Active days'), value: dayCount(calendar.active) },
      ]} />
      <View style={[styles.card, { backgroundColor: colors.bubble + '65' }]}>
        {calendar.total > 0 || calendar.peak > 0 ? <>
          <View onLayout={(event) => setChartWidth(event.nativeEvent.layout.width)}>
            <ScrollView horizontal nestedScrollEnabled>
              <View style={{ width: gridWidth, gap: 4, paddingBottom: 4 }}>
                <View style={styles.months}>
                  {months.map((month, index) => <View key={index} style={styles.month}><BillingText muted>{month}</BillingText></View>)}
                </View>
                <View style={{ flexDirection: 'row', gap }}>
                  {calendar.weeks.map((week, weekIndex) => <View key={weekIndex} style={{ gap }}>
                    {week.map((day, dayIndex) => {
                      const cell = { width: cellSize, height: cellSize, borderRadius: 2 };
                      if (!day) return <View key={dayIndex} style={cell} />;
                      const active = day.date === selected?.date;
                      const date = formatDate.format(new Date(day.date + 'T00:00:00'));
                      const label = t(`${date}，${number(day.requests)} 次请求，${number(day.tokens)} Tokens`,
                        `${date}, ${number(day.requests)} requests, ${number(day.tokens)} tokens`);
                      return <Pressable key={day.date} accessibilityRole="button" accessibilityLabel={label}
                        accessibilityState={{ selected: active }} onPress={() => setSelected(active ? undefined : day)}
                        style={[cell, { backgroundColor: shades[level(day)] }, active && { borderWidth: 1, borderColor: colors.foreground }]} />;
                    })}
                  </View>)}
                </View>
              </View>
            </ScrollView>
          </View>
          {selected && <View accessibilityLiveRegion="polite" style={styles.selection}>
            <BillingText strong>{formatDate.format(new Date(selected.date + 'T00:00:00'))}</BillingText>
            <BillingText muted>{t('请求', 'Requests')} {number(selected.requests)} · Tokens {number(selected.tokens)}</BillingText>
          </View>}
        </> : <View style={styles.empty}><BillingText muted>{t('过去一年还没有活跃记录', 'No activity in the past year')}</BillingText></View>}
        <View style={styles.legend}>
          <BillingText muted>{t(`过去一年共发起 ${number(calendar.total)} 次模型请求`, `Made ${number(calendar.total)} model requests in the past year`)}</BillingText>
          <View style={styles.legendScale}>
            <BillingText muted>{t('较少', 'Less')}</BillingText>
            {shades.map((color) => <View key={color} style={[styles.legendCell, { backgroundColor: color }]} />)}
            <BillingText muted>{t('较多', 'More')}</BillingText>
          </View>
        </View>
      </View>
    </>}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  card: { borderRadius: 8, padding: 12, gap: 10 },
  months: { flexDirection: 'row' },
  month: { flex: 1, minWidth: 0 },
  empty: { height: 104, alignItems: 'center', justifyContent: 'center' },
  selection: { gap: 3, paddingVertical: 3 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 6 },
  legendScale: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legendCell: { width: 10, height: 10, borderRadius: 2 },
});
