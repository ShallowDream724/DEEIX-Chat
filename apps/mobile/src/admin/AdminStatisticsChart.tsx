import { formatBillingDisplayCompactAmountFromUSD, normalizeBillingDisplayCurrency } from '@deeix/core/billing/billing-display';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import { SettingItem, SettingNote, SettingPicker, useSettingsText } from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { fieldLabel } from './admin-resource-data';
import type { AdminRow } from './admin-types';

const fields = ['billedUSD', 'totalTokens', 'callCount', 'inputTokens', 'outputTokens', 'recordCount', 'avgLatencyMS'] as const;
type Metric = typeof fields[number];

export function AdminStatisticsChart({ session, rows, trend, title, rank }: {
  session: SessionHost; rows: AdminRow[]; trend: boolean; title: string; rank?: string;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const [metric, setMetric] = useState<Metric>('billedUSD');
  const [selected, setSelected] = useState<number>();
  const selectedMetric = rank === 'tokens' ? 'totalTokens' : rank === 'calls' ? 'callCount' : rank ? 'billedUSD' : metric;
  const getCurrency = useCallback((signal: AbortSignal) => settingRequest<{ config?: { displayCurrency?: string; usdToCNYRate?: number } }>(
    session, '/admin/billing/config', 'GET', undefined, signal,
  ), [session]);
  const currency = useSettingsResource(getCurrency);
  const config = currency.value?.config;
  const valueFor = (item: AdminRow) => Number(item[selectedMetric] ?? 0);
  const textFor = (value: number) => selectedMetric === 'billedUSD'
    ? formatBillingDisplayCompactAmountFromUSD(value, {
      currency: normalizeBillingDisplayCurrency(config?.displayCurrency), usdToCnyRate: config?.usdToCNYRate,
    })
    : value.toLocaleString(session.user.locale || 'zh-CN', { maximumFractionDigits: selectedMetric === 'avgLatencyMS' ? 1 : 0 });
  const peak = Math.max(1e-9, ...rows.map(valueFor));
  const active = selected === undefined ? undefined : rows[selected];
  const caption = selectedMetric === 'billedUSD' ? t('费用', 'Charges') : t(...fieldLabel(selectedMetric));
  if (!rows.length) return null;
  return <View style={styles.chart}>
    {!rank && <SettingPicker label={t('图表指标', 'Chart metric')} value={metric} onChange={setMetric}
      options={fields.map((field) => ({ value: field, label: field === 'billedUSD' ? t('费用', 'Charges') : t(...fieldLabel(field)) }))} />}
    {trend ? <>
      <View style={styles.legend}>
        <SettingNote>{caption}</SettingNote><SettingNote>{textFor(peak)}</SettingNote>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={rows.length > 15} contentContainerStyle={[styles.columns, { borderColor: colors.border }]}>
        {rows.map((row, index) => {
          const value = valueFor(row);
          const label = String(row[title] ?? '');
          const shortDate = /^\d{4}-\d{2}-\d{2}/.test(label) ? label.slice(5, 10) : label;
          return <Pressable key={`${label}:${index}`} accessibilityRole="button"
            accessibilityLabel={`${label} · ${textFor(value)}`} accessibilityState={{ selected: index === selected }}
            onPress={() => setSelected(index)} style={styles.column}>
            <View style={[styles.columnTrack, { backgroundColor: colors.accentSurface }]}>
              <View style={{ height: `${Math.max(0, value / peak * 100)}%`, backgroundColor: colors.accent, opacity: index === selected ? 1 : .64 }} />
            </View>
            <Text numberOfLines={1} style={{ color: colors.subtle, fontSize: 10 }}>{shortDate}</Text>
          </Pressable>;
        })}
      </ScrollView>
      {active && <SettingItem title={String(active[title] ?? '')} detail={textFor(valueFor(active))} />}
    </> : <>
      <SettingNote>{caption}</SettingNote>
      {rows.map((row, index) => {
        const name = String(row[title] ?? row.platformModelName ?? row.username ?? '');
        const value = valueFor(row);
        return <View key={`${name}:${index}`} style={styles.rank}>
          <View style={styles.legend}>
            <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>{index + 1}. {name}</Text>
            <Text style={{ color: colors.subtle, fontSize: 13, fontVariant: ['tabular-nums'] }}>{textFor(value)}</Text>
          </View>
          <View style={[styles.rankTrack, { backgroundColor: colors.accentSurface }]}>
            <View style={{ width: `${Math.max(0, value / peak * 100)}%`, height: '100%', backgroundColor: colors.accent }} />
          </View>
        </View>;
      })}
    </>}
  </View>;
}

const styles = StyleSheet.create({
  chart: { gap: 12, paddingBottom: 10 },
  legend: { flexDirection: 'row', justifyContent: 'space-between', gap: 10 },
  columns: { gap: 4, minHeight: 124, borderBottomWidth: StyleSheet.hairlineWidth, alignItems: 'stretch' },
  column: { width: 26, alignItems: 'center', gap: 4 },
  columnTrack: { width: 14, height: 102, justifyContent: 'flex-end', borderRadius: 2, overflow: 'hidden' },
  rank: { gap: 5 },
  rankTrack: { width: '100%', height: 5, borderRadius: 2, overflow: 'hidden' },
});
