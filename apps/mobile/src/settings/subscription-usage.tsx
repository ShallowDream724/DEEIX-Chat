import type { UsageLedgerResponse } from '@deeix/api-contract';
import {
  billingRateMultiplierNote, billingScheduleNote, cacheWriteBillingLabel, cacheWriteBillingNote,
  formatBillingDisplayBalanceFromUSD, formatBillingDisplayCompactAmountFromUSD, formatBillingDisplayPreciseAmountFromUSD,
  formatBillingDisplayUnitPriceFromUSD, type BillingDisplayLabels, type BillingDisplayOptions,
} from '@deeix/core/billing/billing-display';
import { parseBillingSnapshot } from '@deeix/core/billing/billing-snapshot';
import {
  buildMeteredBillingTableRow, formatMeteredBillingAmountFromUSD, meteredServiceDisplayName, readMeteredBillingSnapshot,
} from '@deeix/core/billing/metered-billing-snapshot';
import { nanousdToUSD } from '@deeix/core/billing/receipt';
import { buildBillingServiceItemEntries, type BillingServiceItemEntry } from '@deeix/core/billing/service-billing-snapshot';
import { isRecord, parseJSON, readFiniteNumber } from '@deeix/core/type-guards';
import { RefreshCw, Search } from 'lucide-react-native';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest, useSettingsResource } from './api';
import { ResourceState, SettingDialog, SettingItem, SettingPicker, useSettingsText } from './controls';
import { latencyLabel } from './subscription-trend';
import { BillingAction, BillingDivider, BillingHeading, BillingText } from './subscription-ui';

type Labels = ReturnType<typeof useSettingsText>;
type Usage = UsageLedgerResponse;
type UsageRow = ReturnType<typeof readUsageRow>;

function readUsageRow(item: Usage) {
  const rawSnapshot = parseJSON(item.pricingSnapshotJSON);
  const raw = isRecord(rawSnapshot) ? rawSnapshot : {};
  const snapshot = parseBillingSnapshot(item.pricingSnapshotJSON);
  const metered = readMeteredBillingSnapshot(raw);
  const services = buildBillingServiceItemEntries(snapshot.service_items);
  const modelNanousd = (snapshot.input_billed_nanousd ?? 0) + (snapshot.cache_read_billed_nanousd ?? 0)
    + (snapshot.cache_write_billed_nanousd ?? 0) + (snapshot.output_billed_nanousd ?? 0)
    + (snapshot.call_billed_nanousd ?? 0) + (snapshot.duration_billed_nanousd ?? 0);
  const summarized = modelNanousd + services.reduce((total, service) => total + service.billedNanousd, 0);
  const serviceNanousd = metered ? item.billedNanousd : summarized || item.billedNanousd;
  return { item, raw, snapshot, metered, services, modelNanousd, serviceNanousd, base: [] as BillingServiceItemEntry[] };
}

function buildUsageRows(items: Usage[]) {
  const source = items.map(readUsageRow);
  const standalone = source.filter((row) => row.metered || !row.services.length || row.modelNanousd > 0);
  const byConversation = new Map<number, UsageRow[]>();
  for (const row of standalone) {
    if (row.metered) continue;
    const rows = byConversation.get(row.item.conversationID) ?? [];
    rows.push(row);
    byConversation.set(row.item.conversationID, rows);
  }
  const date = (item: Usage) => Date.parse(item.createdAt || item.usageDate) || 0;
  return source.filter((row) => {
    if (row.metered || !row.services.length || row.modelNanousd > 0) return true;
    let nearest: UsageRow | undefined;
    let distance = Infinity;
    for (const candidate of byConversation.get(row.item.conversationID) ?? []) {
      const nextDistance = Math.abs(date(candidate.item) - date(row.item));
      if (nextDistance < distance) { nearest = candidate; distance = nextDistance; }
    }
    if (!nearest) return true;
    nearest.base.push(...row.services);
    return false;
  });
}

function meteredLabels(t: Labels) {
  return {
    service: t('服务', 'Service'), voiceInput: t('语音输入', 'Voice input'), readAloud: t('朗读', 'Read aloud'),
    actual: t('实际', 'Actual'), billed: t('计费', 'Billed'), seconds: t('秒', 'sec'), hour: t('小时', 'hour'),
    characters: t('字符', 'characters'), pages: t('页', 'pages'), roundedAmount: t('计量计费', 'Metered billing'),
  };
}

function rowName(row: UsageRow, t: Labels) {
  return row.item.platformModelName || (row.metered && meteredServiceDisplayName(row.metered, meteredLabels(t))) || row.item.upstreamModelName || '—';
}

function pricingLabels(t: Labels): BillingDisplayLabels {
  return {
    cacheWrite: t('缓存写入', 'Cache write'),
    cacheWrite5m: t('缓存写入 5 分钟', 'Cache write (5m)'),
    cacheWrite1h: t('缓存写入 1 小时', 'Cache write (1h)'),
    cacheWrite5m1h: t('缓存写入 5 分钟 / 1 小时', 'Cache write (5m / 1h)'),
    claudeCacheWriteMixedNote: (m) => t(`Claude 缓存写入倍率 ${m}`, `Claude cache write rate ${m}`),
    claudeCacheWriteNote: (timeout, m) => t(`Claude ${timeout} 缓存写入倍率 ${m}`, `Claude ${timeout} cache write rate ${m}`),
    claudeFastModeNote: (m) => t(`Claude 快速模式倍率 ${m}`, `Claude Fast Mode rate ${m}`),
    openaiServiceTierNote: (tier, m) => t(`OpenAI ${tier} 服务倍率 ${m}`, `OpenAI ${tier} service rate ${m}`),
    scheduleRateNote: (period, m) => t(`时段「${period}」倍率 ${m}`, `Time-of-day rate “${period}” ${m}`),
    cacheWritePricingLabel: t('缓存写入', 'Cache write'),
    cacheWritePricingNote: t('按缓存时长计价', 'Priced by cache duration'),
  };
}

function UsageDetails({ row, display, time, close }: {
  row: UsageRow; display: BillingDisplayOptions; time: string; close: () => void;
}) {
  const t = useSettingsText();
  const { item, metered, snapshot, raw, services, base } = row;
  const precise = (amount: number) => formatBillingDisplayPreciseAmountFromUSD(nanousdToUSD(amount), display);
  const unitPrice = (amount: number) => formatBillingDisplayUnitPriceFromUSD(nanousdToUSD(amount), display);
  const exactMetered = (amount: number) => formatMeteredBillingAmountFromUSD(amount, display);
  const priceDetail = (tokens: number, rate: number, billed: number | undefined, unit = '1M') => {
    const amount = billed ?? (snapshot.pricing_mode === 'tiered' ? 0 : Math.round(tokens * rate / (unit === '1M' ? 1_000_000 : 1)));
    return tokens.toLocaleString('en-US') + ' × ' + unitPrice(rate) + ' / ' + unit + ' = ' + precise(amount);
  };
  const labels = pricingLabels(t);
  const rate = billingRateMultiplierNote(snapshot, labels);
  const cache = cacheWriteBillingNote({
    ...snapshot,
    cache_write_5m_multiplier: readFiniteNumber(raw, 'cache_write_5m_multiplier'),
    cache_write_1h_multiplier: readFiniteNumber(raw, 'cache_write_1h_multiplier'),
  }, labels);
  const schedule = billingScheduleNote({
    schedule_period_name: typeof raw.schedule_period_name === 'string' ? raw.schedule_period_name : undefined,
    schedule_rate_percent: readFiniteNumber(raw, 'schedule_rate_percent'),
  }, labels);
  const meteredRow = metered && buildMeteredBillingTableRow(metered, meteredLabels(t), exactMetered, exactMetered);
  const balance = item.balanceAfterUSD == null ? '—' : formatBillingDisplayBalanceFromUSD(item.balanceAfterUSD, display);
  const tierRange = snapshot.pricing_mode === 'tiered' && t(
    `原始输入区间 ${(snapshot.tiered_from_tokens ?? 0).toLocaleString('en-US')}`,
    `Original input range ${(snapshot.tiered_from_tokens ?? 0).toLocaleString('en-US')}`) +
    (snapshot.tiered_up_to_tokens ? '–' + snapshot.tiered_up_to_tokens.toLocaleString('en-US') : '+');
  return <SettingDialog title={rowName(row, t)} onClose={close}>
    <BillingText muted>{time}</BillingText>
    {base.length > 0 && <>
      <BillingHeading>{t('基础计费', 'Base billing')}</BillingHeading>
      {base.map((service, index) => <SettingItem key={index} title={service.label} detail={precise(service.billedNanousd)} />)}
      <BillingDivider />
    </>}
    <BillingHeading>{t('服务计费', 'Service billing')}</BillingHeading>
    {meteredRow ? <SettingItem title={meteredRow.item} detail={[meteredRow.tokens, meteredRow.unitPrice, meteredRow.amount].join('\n')} />
      : snapshot.pricing_mode === 'call' ? <SettingItem title={t('按次计费', 'Per call')}
        detail={priceDetail(item.callCount, snapshot.call_nanousd_per_call ?? 0, snapshot.call_billed_nanousd, t('次', 'call'))} />
      : snapshot.pricing_mode === 'duration' ? <SettingItem title={t('按时长计费', 'Per second')}
        detail={priceDetail(item.durationSeconds, snapshot.duration_nanousd_per_second ?? 0, snapshot.duration_billed_nanousd, t('秒', 'second'))} />
      : <>
        {!!tierRange && <BillingText muted>{tierRange}</BillingText>}
        <SettingItem title={t('输入 Tokens', 'Input tokens')} detail={priceDetail(item.inputTokens, snapshot.input_nanousd_per_m_tokens ?? 0, snapshot.input_billed_nanousd)} />
        <SettingItem title={t('输出 Tokens', 'Output tokens')} detail={priceDetail(item.outputTokens + item.reasoningTokens, snapshot.output_nanousd_per_m_tokens ?? 0, snapshot.output_billed_nanousd)} />
        <SettingItem title={t('缓存读取', 'Cache read')} detail={priceDetail(item.cacheReadTokens, snapshot.cache_read_nanousd_per_m_tokens ?? 0, snapshot.cache_read_billed_nanousd)} />
        <SettingItem title={cacheWriteBillingLabel(snapshot, labels)} detail={priceDetail(item.cacheWriteTokens, snapshot.cache_write_nanousd_per_m_tokens ?? 0, snapshot.cache_write_billed_nanousd)} />
      </>}
    {services.map((service, index) => <SettingItem key={index} title={service.label} detail={service.tokenPriced
      ? precise(service.billedNanousd)
      : priceDetail(service.callCount, service.rateNanousd, service.billedNanousd, t('次', 'call'))} />)}
    {rate && <BillingText muted>{rate}</BillingText>}
    {schedule && <BillingText muted>{schedule}</BillingText>}
    {cache && <BillingText muted>{cache}</BillingText>}
    <SettingItem title={t('服务合计', 'Service total')} detail={metered
      ? exactMetered(nanousdToUSD(row.serviceNanousd))
      : precise(row.serviceNanousd) + (item.isFreeModel && row.serviceNanousd <= 0 ? t(' · 免费模型', ' · Free model') : '')} />
    <SettingItem title={t('结算后余额', 'Balance after settlement')} detail={balance} />
    <SettingItem title={t('耗时', 'Latency')} detail={latencyLabel(item.latencyMS)} />
    {!!item.upstreamModelName && <SettingItem title={t('上游模型', 'Upstream model')} detail={item.upstreamModelName} />}
    {!!item.providerProtocol && <SettingItem title={t('调用协议', 'Protocol')} detail={item.providerProtocol} />}
    {!!item.serviceTier && <SettingItem title={t('服务等级', 'Service tier')} detail={item.serviceTier} />}
    {item.reasoningTokens > 0 && <SettingItem title={t('推理 Tokens', 'Reasoning tokens')} detail={item.reasoningTokens.toLocaleString('en-US')} />}
    {item.cacheWrite5mTokens > 0 && <SettingItem title={t('5 分钟缓存写入', 'Cache write (5m)')} detail={item.cacheWrite5mTokens.toLocaleString('en-US')} />}
    {item.cacheWrite1hTokens > 0 && <SettingItem title={t('1 小时缓存写入', 'Cache write (1h)')} detail={item.cacheWrite1hTokens.toLocaleString('en-US')} />}
  </SettingDialog>;
}

const widths = [155, 154, 106, 106, 128, 76];

export function UsageLog({ session, display }: { session: SessionHost; display: BillingDisplayOptions }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState('newest');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState('25');
  const [detail, setDetail] = useState<UsageRow>();
  const list = useSettingsResource(useCallback((signal: AbortSignal) => {
    const params = new URLSearchParams({ page: String(page), page_size: size, sort });
    if (term) params.set('query', term);
    if (status) params.set('status', status);
    return settingRequest<{ results: Usage[]; total: number }>(session, '/billing/usage?' + params.toString(), 'GET', undefined, signal);
  }, [page, session, size, sort, status, term]));
  useEffect(() => {
    if (query.trim() === term) return;
    const timeout = setTimeout(() => { setPage(1); setTerm(query.trim()); }, 280);
    return () => clearTimeout(timeout);
  }, [query, term]);
  const rows = useMemo(() => buildUsageRows(list.value?.results ?? []), [list.value]);
  const locale = session.user.locale || undefined;
  const formatter = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }), [locale]);
  const time = (item: Usage) => {
    const timestamp = Date.parse(item.createdAt || item.usageDate);
    return Number.isFinite(timestamp) ? formatter.format(timestamp) : '—';
  };
  const charge = (nanousd: number) => formatBillingDisplayCompactAmountFromUSD(nanousdToUSD(nanousd), display);
  const headerLabels = [t('时间', 'Time'), t('模型 / 服务', 'Model / service'), t('基础计费', 'Base billing'),
    t('服务计费', 'Service billing'), t('结算后余额', 'Balance after settlement'), t('耗时', 'Latency')];
  const searchLabel = t('搜索模型', 'Search models');
  const pageCount = Math.max(1, Math.ceil((list.value?.total ?? 0) / Number(size)));
  const submitSearch = () => { setPage(1); setTerm(query.trim()); };
  const cell = (value: string, index: number, header = false) => <View key={index} style={[styles.cell, { width: widths[index] }]}>
    <BillingText strong={header || index === 1} muted={!header && (index === 0 || index === 5)}>{value}</BillingText>
  </View>;

  return <View style={styles.section}>
    <BillingHeading>{t('调用日志', 'Usage logs')}</BillingHeading>
    <View style={styles.searchRow}>
      <View style={[styles.searchField, { borderColor: colors.border }]}>
        <Search size={15} color={colors.subtle} strokeWidth={1.7} accessible={false} />
        <TextInput value={query} onChangeText={setQuery} accessibilityLabel={searchLabel} placeholder={searchLabel}
          placeholderTextColor={colors.subtle} returnKeyType="search" onSubmitEditing={submitSearch} autoCapitalize="none"
          style={[styles.input, { color: colors.foreground }]} />
      </View>
      <BillingAction icon={RefreshCw} label={t('刷新', 'Refresh')} onPress={list.retry} />
    </View>
    <View style={styles.filters}>
      <View style={styles.filter}><SettingPicker label={t('类型', 'Type')} value={status} onChange={(value) => { setPage(1); setStatus(value); }} options={[
        { value: '', label: t('全部', 'All') }, { value: 'free', label: t('免费模型', 'Free models') }, { value: 'billable', label: t('计费模型', 'Billable models') },
      ]} /></View>
      <View style={styles.filter}><SettingPicker label={t('排序', 'Sort')} value={sort} onChange={(value) => { setPage(1); setSort(value); }} options={[
        { value: 'newest', label: t('最新调用', 'Newest calls') }, { value: 'oldest', label: t('最早调用', 'Oldest calls') },
        { value: 'tokens_desc', label: t('Tokens 最多', 'Most tokens') }, { value: 'cost_desc', label: t('费用最高', 'Highest cost') },
        { value: 'latency_desc', label: t('耗时最长', 'Longest latency') },
      ]} /></View>
    </View>
    {!list.value ? <ResourceState error={list.error} retry={list.retry} /> : !rows.length
      ? <BillingText muted>{t('暂无调用日志', 'No usage logs.')}</BillingText> : <>
      <ScrollView horizontal nestedScrollEnabled>
        <View>
          <View style={[styles.tableRow, { backgroundColor: colors.bubble + '65', borderColor: colors.border }]}>
            {headerLabels.map((label, index) => cell(label, index, true))}
          </View>
          {rows.map((row) => {
            const name = rowName(row, t);
            const base = row.metered ? '—' : charge(row.base.reduce((total, service) => total + service.billedNanousd, 0));
            const balance = row.item.balanceAfterUSD == null ? '—' : formatBillingDisplayBalanceFromUSD(row.item.balanceAfterUSD, display);
            const values = [time(row.item), name, base, charge(row.serviceNanousd), balance, latencyLabel(row.item.latencyMS)];
            return <Pressable key={row.item.id} accessibilityRole="button"
              accessibilityLabel={values.map((value, index) => headerLabels[index] + ' ' + value).join(', ')}
              accessibilityHint={t('查看调用明细', 'Opens usage details')}
              onPress={() => setDetail(row)} style={({ pressed }) => [styles.tableRow, { borderColor: colors.border,
                backgroundColor: pressed ? colors.bubble + '65' : colors.background }]}>
              {values.map((value, index) => cell(value, index))}
            </Pressable>;
          })}
        </View>
      </ScrollView>
    </>}
    {list.value && (rows.length > 0 || page > 1) && <>
      <SettingPicker label={t('每页记录数', 'Rows per page')} value={size}
        options={['10', '25', '50', '100'].map((value) => ({ value, label: value }))} onChange={(value) => { setPage(1); setSize(value); }} />
      <View style={styles.pagination}>
        <BillingAction label={t('上一页', 'Previous')} disabled={page <= 1} onPress={() => setPage(page - 1)} />
        <BillingText muted>{page} / {pageCount}</BillingText>
        <BillingAction label={t('下一页', 'Next')} disabled={page >= pageCount} onPress={() => setPage(page + 1)} />
      </View>
    </>}
    {detail && <UsageDetails row={detail} display={display} time={time(detail.item)} close={() => setDetail(undefined)} />}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: 12 },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchField: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderRadius: 7, paddingHorizontal: 9, minHeight: 36 },
  input: { fontSize: 13, paddingVertical: 5, flex: 1, minWidth: 0 },
  filters: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12 },
  filter: { flex: 1, minWidth: 155 },
  tableRow: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, minHeight: 38 },
  cell: { minWidth: 0, paddingHorizontal: 8, paddingVertical: 6 },
  pagination: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 },
});
