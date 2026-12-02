import type { UserDailyActivityItem } from '@deeix/api-contract';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest, useSettingsResource } from './api';
import { ResourceState, useSettingsText } from './controls';
import { useSettingsMessages } from './messages';
import { colorOpacity } from './settings-layout';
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
  const weeks = Array.from({ length: Math.ceil(cells.length / 7) }, (_, index) =>
    Array.from({ length: 7 }, (_, day) => cells[index * 7 + day] ?? null));
  return {
    peak, total, active, longest, weeks,
    current: days.at(-1)?.requests === 0 ? previousStreak : streak,
    end: days.at(-1)?.date,
  };
}

export function SubscriptionActivity({ session, wide }: { session: SessionHost; wide: boolean }) {
  const t = useSettingsText();
  const { activity: messages } = useSettingsMessages().subscriptionPage;
  const { colors, dark, mutedSurface } = useMobileTheme();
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
  const shades = [mutedSurface, colorOpacity(legendColor, .25), colorOpacity(legendColor, .45), colorOpacity(legendColor, .7), legendColor];
  const level = (day: ActivityDay) => {
    const value = metric === 'tokens' ? Math.ceil(day.tokens / Math.max(1, calendar.peak) * 4) : Math.ceil(day.requests / 5);
    return Math.max(0, Math.min(4, value));
  };
  const gridWidth = Math.max(640, chartWidth);
  const gap = 3;
  const cellSize = calendar.weeks.length ? (gridWidth - (calendar.weeks.length - 1) * gap) / calendar.weeks.length : 9;
  return <View style={[styles.section, wide && styles.wideSection]}>
    <View style={styles.header}>
      <BillingHeading>{messages.title}</BillingHeading>
      <BillingSegments label={t('活跃指标', 'Activity metric')} value={metric} onChange={setMetric}
        options={[{ value: 'tokens', label: messages.tokens }, { value: 'requests', label: messages.requests }]} />
    </View>
    {!activity.value ? <ResourceState error={activity.error} retry={activity.retry} /> : <>
      <BillingMetricTiles wide={wide} items={[
        { label: messages.peakDayTokens, value: calendar.peak ? number(calendar.peak) : '-' },
        { label: messages.currentStreak, value: dayCount(calendar.current) },
        { label: messages.longestStreak, value: dayCount(calendar.longest) },
        { label: messages.totalActiveDays, value: dayCount(calendar.active) },
      ]} />
      <View style={[styles.card, { backgroundColor: colorOpacity(mutedSurface, .35) }]}>
        {calendar.total > 0 || calendar.peak > 0 ? <>
          <View onLayout={(event) => setChartWidth(event.nativeEvent.layout.width)}>
            <ScrollView horizontal nestedScrollEnabled>
              <View style={{ width: gridWidth, gap: 4, paddingBottom: 4 }}>
                <View style={styles.months}>
                  {months.map((month, index) => <Text key={index} numberOfLines={1} style={[styles.month, { color: colors.muted }]}>{month}</Text>)}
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
        </> : <View style={styles.empty}><BillingText muted>{messages.empty}</BillingText></View>}
        <View style={styles.legend}>
          <BillingText muted>{messages.totalRequests.replace('{count}', number(calendar.total))}</BillingText>
          <View style={styles.legendScale}>
            <BillingText muted>{messages.less}</BillingText>
            {shades.map((color) => <View key={color} style={[styles.legendCell, { backgroundColor: color }]} />)}
            <BillingText muted>{messages.more}</BillingText>
          </View>
        </View>
      </View>
    </>}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 16 },
  wideSection: { gap: 20 },
  header: { flexDirection: 'row', minHeight: 36, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  card: { borderRadius: 6, padding: 12, gap: 12 },
  months: { flexDirection: 'row' },
  month: { flex: 1, minWidth: 0, fontSize: 10, lineHeight: 10 },
  empty: { height: 104, alignItems: 'center', justifyContent: 'center' },
  selection: { gap: 3, paddingVertical: 3 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingHorizontal: 4 },
  legendScale: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  legendCell: { width: 10, height: 10, borderRadius: 2 },
});
