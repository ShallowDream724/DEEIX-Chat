import type {
  BillingConfigDataResponse, BillingConfigResponse, BillingOverviewDataResponse, BillingPlanResponse, BillingPriceResponse,
  CreateCheckoutRequest, UsageDailyResponse, UsageLedgerResponse, UsageMonthlyResponse, UserDailyActivityItem,
} from '@deeix/api-contract';
import {
  formatBillingDisplayAmountFromUSD, formatBillingDisplayBalanceFromUSD, formatBillingDisplayCompactAmountFromUSD,
  normalizeBillingDisplayCurrency, type BillingDisplayOptions,
} from '@deeix/core/billing/billing-display';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest, useSettingsResource } from './api';
import { useMobileCheckout } from './mobile-checkout';
import {
  ActionState, ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingInput, SettingItem,
  SettingNote, SettingPicker, useSettingAction, useSettingsText,
} from './controls';

type PaymentMethod = NonNullable<CreateCheckoutRequest['paymentProvider']>;
type Plan = BillingPlanResponse;
type Payment = { plan: Plan; price: BillingPriceResponse } | 'topup';

function PayDialog({ config, display, payment, close, checkout }: {
  config: BillingConfigResponse; display: BillingDisplayOptions;
  payment: Payment; close: () => void; checkout: ReturnType<typeof useMobileCheckout>;
}) {
  const t = useSettingsText();
  const { action } = checkout;
  const providers = (config.paymentProviders ?? []).filter((value): value is PaymentMethod => value === 'stripe' || value === 'epay');
  const types = config.epayTypes?.length ? config.epayTypes : [{ type: 'alipay', name: t('支付宝', 'Alipay') }, { type: 'wxpay', name: t('微信支付', 'WeChat Pay') }];
  const [provider, setProvider] = useState<PaymentMethod>(providers[0] ?? 'stripe');
  const [channel, setChannel] = useState(types[0]?.type ?? '');
  const [amount, setAmount] = useState('20');
  const minorUnits = Math.round(Number(amount) * 100);
  const inputCurrency = display.currency === 'CNY' && Number(display.usdToCnyRate) > 0 ? 'CNY' : 'USD';
  const submit = () => {
    if (!providers.includes(provider)) return;
    const body: CreateCheckoutRequest = {
      cycles: 1,
      orderType: payment === 'topup' ? 'topup' : 'subscription',
      ...(payment === 'topup' ? { amountMinorUnits: minorUnits } : { priceID: payment.price.id }),
      paymentProvider: provider,
      epayType: provider === 'epay' ? channel : undefined,
    };
    void checkout.start(body, close);
  };
  return <SettingDialog title={payment === 'topup' ? t('充值', 'Top up') : t('订阅付款', 'Subscription payment')}
    onClose={() => { if (!action.busy) close(); }}>
    {payment === 'topup' ? <SettingInput label={t('充值金额', 'Amount') + ' (' + inputCurrency + ')'}
      value={amount} onChangeText={setAmount} keyboardType="decimal-pad" editable={!action.busy} />
      : <SettingItem title={payment.plan.name} detail={priceLabel(payment.price, display, t)} />}
    <SettingPicker label={t('支付方式', 'Payment method')} value={provider} options={providers.map((value) => ({ value, label: value === 'stripe' ? 'Stripe' : 'EPay' }))}
      onChange={setProvider} disabled={action.busy} />
    {provider === 'epay' && <SettingPicker label={t('支付渠道', 'Payment channel')} value={channel}
      options={types.map((item) => ({ value: item.type, label: item.name || item.type }))} onChange={setChannel} disabled={action.busy} />}
    <ActionState state={action} />
    <SettingActions><SettingButton primary label={t('前往付款', 'Continue to checkout')}
      disabled={action.busy || !checkout.canStart || !providers.length || provider === 'epay' && !channel ||
        payment === 'topup' && (!Number.isSafeInteger(minorUnits) || minorUnits <= 0)} onPress={submit} /></SettingActions>
  </SettingDialog>;
}

function CheckoutStatus({ payment }: { payment: ReturnType<typeof useMobileCheckout> }) {
  const t = useSettingsText();
  if (payment.loadError) return <SettingGroup title={t('付款', 'Payment')}>
    <ResourceState error={t('暂时无法读取此设备的付款记录。', 'Could not load this device’s payment record.')} retry={() => void payment.load()} />
  </SettingGroup>;
  if (!payment.attempt) return null;
  const checkout = payment.checkout;
  const status = checkout?.status;
  const title = status === 'paid' ? t('付款已确认', 'Payment confirmed')
    : status === 'expired' ? t('收银台已过期', 'Checkout expired')
    : status === 'failed' ? t('付款未完成', 'Payment failed')
    : payment.missing ? t('收银台尚未就绪', 'Checkout not yet available')
    : t('等待付款确认', 'Awaiting payment confirmation');
  const amount = checkout ? (checkout.payAmountCents / 100).toFixed(2) + ' ' + checkout.payCurrency : undefined;
  return <SettingGroup title={t('最近一笔付款', 'Latest payment')}>
    <SettingItem title={title} detail={checkout ? [amount, checkout.orderNo].join(' · ') : undefined} />
    {status !== 'paid' && payment.checkError && <SettingNote error>{t('暂时无法查询付款状态，请稍后重试。', 'Could not check payment status. Try again shortly.')}</SettingNote>}
    {status !== 'paid' && <ActionState state={payment.action} />}
    <SettingActions>
      {payment.canResume && <SettingButton primary label={t('继续付款', 'Continue payment')} disabled={payment.action.busy || payment.checking}
        onPress={() => void payment.resume()} />}
      {status !== 'paid' && <SettingButton label={payment.checking ? t('正在查询…', 'Checking…') : t('查询付款状态', 'Check payment status')}
        disabled={payment.checking || payment.action.busy} onPress={() => void payment.refresh()} />}
      {payment.missing && <SettingButton label={t('更改付款', 'Change payment')} disabled={payment.checking || payment.action.busy}
        onPress={() => void payment.discardMissing()} />}
    </SettingActions>
  </SettingGroup>;
}

function priceLabel(price: BillingPriceResponse, display: BillingDisplayOptions, t: ReturnType<typeof useSettingsText>) {
  const amount = price.amountCents / 100;
  const value = (price.currency || 'USD').toUpperCase() === 'USD'
    ? formatBillingDisplayAmountFromUSD(amount, display, { maximumFractionDigits: 2 })
    : amount.toFixed(2) + ' ' + price.currency.toUpperCase();
  const interval = price.billingInterval === 'lifetime' ? t('永久', 'Lifetime') :
    price.billingInterval === 'year' ? t('年', 'Year') : t('月', 'Month');
  return value + ' / ' + interval;
}

function RedeemDialog({ session, close, complete }: { session: SessionHost; close: () => void; complete: () => void }) {
  const t = useSettingsText();
  const [code, setCode] = useState('');
  const action = useSettingAction();
  return <SettingDialog title={t('兑换码', 'Redemption code')} onClose={() => { if (!action.busy) close(); }}>
    <SettingInput label={t('兑换码', 'Redemption code')} value={code} onChangeText={setCode} autoCapitalize="none" autoCorrect={false} editable={!action.busy} />
    <ActionState state={action} />
    <SettingActions><SettingButton label={t('兑换', 'Redeem')} primary disabled={action.busy || !code.trim()} onPress={() => void action.run(async () => {
      await settingRequest(session, '/billing/redemptions', 'POST', { code: code.trim() });
      complete();
    })} /></SettingActions>
  </SettingDialog>;
}

type Metric = 'requests' | 'tokens' | 'cost';
function UsageMetric({ value, change, cost = false }: { value: Metric; change: (value: Metric) => void; cost?: boolean }) {
  const t = useSettingsText();
  return <SettingPicker label={t('统计指标', 'Metric')} value={value} onChange={change} options={[
    { value: 'requests', label: t('请求次数', 'Requests') },
    { value: 'tokens', label: 'Tokens' },
    ...(cost ? [{ value: 'cost' as const, label: t('费用', 'Cost') }] : []),
  ]} />;
}

function ActivityHeatmap({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const [metric, setMetric] = useState<Metric>('requests');
  const [active, setActive] = useState<UserDailyActivityItem>();
  const scroll = useRef<ScrollView>(null);
  const activity = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<UserDailyActivityItem[]>(session, '/user/stats/activity?days=365', 'GET', undefined, signal), [session]));
  const valueFor = (item?: UserDailyActivityItem) => Number(metric === 'requests' ? item?.requestCount ?? 0 : item?.tokenUsage ?? 0);
  const sorted = [...(activity.value ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  const byDate = new Map(sorted.map((item) => [item.date.slice(0, 10), item]));
  const end = new Date((sorted.at(-1)?.date.slice(0, 10) || new Date().toISOString().slice(0, 10)) + 'T00:00:00Z');
  const calendar = Array.from({ length: 365 }, (_, index) => {
    const day = new Date(end.getTime() - (364 - index) * 86_400_000).toISOString().slice(0, 10);
    return byDate.get(day) ?? { date: day, requestCount: 0, tokenUsage: 0 };
  });
  const max = Math.max(1, ...calendar.map(valueFor));
  return <SettingGroup title={t('过去一年活跃度', 'Activity in the past year')}>
    {!activity.value ? <ResourceState error={activity.error} retry={activity.retry} /> : <>
      <UsageMetric value={metric} change={setMetric} />
      <ScrollView ref={scroll} horizontal onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        <View style={{ flexDirection: 'row', gap: 3, paddingVertical: 8 }}>
          {Array.from({ length: Math.ceil(calendar.length / 7) }, (_, index) => (
            <View key={index} style={{ gap: 3 }}>
              {calendar.slice(index * 7, index * 7 + 7).map((day) => {
                const value = valueFor(day);
                return <Pressable key={day.date} accessibilityRole="button" accessibilityLabel={day.date + ', ' + value}
                  accessibilityState={{ selected: active?.date === day.date }} onPress={() => setActive(day)}
                  style={{ width: 13, height: 13, borderRadius: 3, backgroundColor: value ? colors.accent : colors.bubble,
                    opacity: value ? Math.max(.25, Math.sqrt(value / max)) : 1, borderWidth: active?.date === day.date ? 1 : 0, borderColor: colors.foreground }} />;
              })}
            </View>
          ))}
        </View>
      </ScrollView>
      {active ? <SettingNote>{active.date} · {t('请求', 'Requests')} {active.requestCount} · Tokens {active.tokenUsage}</SettingNote>
        : <SettingNote>{t('点按日期查看用量', 'Tap a day to see usage')}</SettingNote>}
    </>}
  </SettingGroup>;
}

function UsageTrend({ session, display }: { session: SessionHost; display: BillingDisplayOptions }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const [monthly, setMonthly] = useState(false);
  const [metric, setMetric] = useState<Metric>('requests');
  const [selected, setSelected] = useState('');
  const scroll = useRef<ScrollView>(null);
  const chart = useSettingsResource<(UsageDailyResponse | UsageMonthlyResponse)[]>(useCallback((signal: AbortSignal) => monthly
    ? settingRequest<UsageMonthlyResponse[]>(session, '/billing/usage/monthly?months=12', 'GET', undefined, signal)
    : settingRequest<UsageDailyResponse[]>(session, '/billing/usage/daily', 'GET', undefined, signal), [session, monthly]));
  const items = (chart.value ?? []).map((item) => ({
    date: 'monthStartAt' in item ? item.monthStartAt.slice(0, 7) : item.usageDate.slice(0, 10),
    item,
    value: metric === 'cost' ? item.billedUSD : metric === 'tokens' ? item.totalTokens : item.recordCount,
  })).sort((a, b) => a.date.localeCompare(b.date));
  const active = items.find((item) => item.date === selected) ?? items.at(-1);
  const max = Math.max(Number.EPSILON, ...items.map((item) => item.value));
  const summarize = (item: UsageDailyResponse | UsageMonthlyResponse) => [
    t(`${item.recordCount} 次请求`, `${item.recordCount} requests`),
    `${item.totalTokens.toLocaleString()} tokens`, formatBillingDisplayCompactAmountFromUSD(item.billedUSD, display),
  ].join(' · ');
  return <SettingGroup title={t('用量趋势', 'Usage trends')}>
    <SettingPicker label={t('统计周期', 'Period')} value={monthly ? 'monthly' : 'daily'} onChange={(value) => { setMonthly(value === 'monthly'); setSelected(''); }}
      options={[{ value: 'daily', label: t('按日', 'Daily') }, { value: 'monthly', label: t('按月', 'Monthly') }]} />
    <UsageMetric value={metric} change={setMetric} cost />
    {!chart.value ? <ResourceState error={chart.error} retry={chart.retry} /> : !items.length ? <SettingNote>{t('暂无用量', 'No usage yet')}</SettingNote> : <>
      <ScrollView ref={scroll} horizontal onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}>
        <View style={{ height: 112, flexDirection: 'row', alignItems: 'flex-end', gap: 5, paddingVertical: 6 }}>
          {items.map(({ date, value, item }) => <Pressable key={date} accessibilityRole="button" accessibilityLabel={date + ', ' + summarize(item)}
            accessibilityState={{ selected: active?.date === date }} onPress={() => setSelected(date)}
            style={{ width: 20, height: '100%', justifyContent: 'flex-end', opacity: active?.date === date ? 1 : .65 }}>
            <View style={{ width: 16, minHeight: 3, height: Math.max(3, 92 * value / max), backgroundColor: colors.accent, borderRadius: 3 }} />
          </Pressable>)}
        </View>
      </ScrollView>
      {active && <SettingItem title={active.date} detail={summarize(active.item)} />}
      {active && 'models' in active.item && active.item.models?.map((model, index) => (
        <SettingItem key={index} title={model.platformModelName} detail={`${model.totalTokens.toLocaleString()} tokens · ${formatBillingDisplayCompactAmountFromUSD(model.billedUSD, display)}`} />
      ))}
    </>}
  </SettingGroup>;
}

function UsageLog({ session, display }: { session: SessionHost; display: BillingDisplayOptions }) {
  const t = useSettingsText();
  const [query, setQuery] = useState('');
  const [term, setTerm] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState('newest');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState('25');
  const [detail, setDetail] = useState<UsageLedgerResponse>();
  const list = useSettingsResource(useCallback((signal: AbortSignal) => {
    const params = new URLSearchParams({ page: String(page), page_size: size, sort });
    if (term) params.set('query', term);
    if (status) params.set('status', status);
    return settingRequest<{ results: UsageLedgerResponse[]; total: number }>(session, '/billing/usage?' + params.toString(), 'GET', undefined, signal);
  }, [page, session, size, sort, status, term]));
  const time = (item: UsageLedgerResponse) => new Date(item.billingAt || item.createdAt).toLocaleString(session.user.locale || undefined);
  const cost = (item: UsageLedgerResponse) => item.isFreeModel ? t('免费', 'Free') : formatBillingDisplayCompactAmountFromUSD(item.billedUSD, display);
  const apply = () => { setPage(1); setTerm(query.trim()); };
  return <SettingGroup title={t('用量明细', 'Usage log')}>
    <SettingInput label={t('搜索用量', 'Search usage')} value={query} onChangeText={setQuery} onSubmitEditing={apply} returnKeyType="search" />
    <SettingActions>
      <SettingButton label={t('搜索', 'Search')} onPress={apply} />
      <SettingButton label={t('刷新', 'Refresh')} onPress={list.retry} />
    </SettingActions>
    <SettingPicker label={t('费用筛选', 'Filter by cost')} value={status} onChange={(value) => { setPage(1); setStatus(value); }} options={[
      { value: '', label: t('全部', 'All') }, { value: 'free', label: t('免费', 'Free') }, { value: 'billable', label: t('计费', 'Billable') },
    ]} />
    <SettingPicker label={t('排序', 'Sort')} value={sort} onChange={(value) => { setPage(1); setSort(value); }} options={[
      { value: 'newest', label: t('最新', 'Newest') }, { value: 'oldest', label: t('最早', 'Oldest') }, { value: 'tokens_desc', label: 'Tokens ↓' },
      { value: 'cost_desc', label: t('费用 ↓', 'Cost ↓') }, { value: 'latency_desc', label: t('耗时 ↓', 'Latency ↓') },
    ]} />
    {!list.value ? <ResourceState error={list.error} retry={list.retry} /> : <>
      {!list.value.results?.length && <SettingNote>{t('没有匹配的用量记录', 'No matching usage records')}</SettingNote>}
      {list.value.results?.map((item) => <SettingItem key={item.id} title={item.platformModelName || item.upstreamModelName || '—'}
        detail={[time(item), cost(item)].join(' · ')}>
        <SettingButton label={t('明细', 'Details')} onPress={() => setDetail(item)} />
      </SettingItem>)}
      <SettingPicker label={t('每页记录数', 'Rows per page')} value={size}
        options={['10', '25', '50', '100'].map((value) => ({ value, label: value }))} onChange={(value) => { setPage(1); setSize(value); }} />
      <SettingActions>
        <SettingButton label={t('上一页', 'Previous')} disabled={page <= 1} onPress={() => setPage(page - 1)} />
        <SettingNote>{page} / {Math.max(1, Math.ceil(list.value.total / Number(size)))}</SettingNote>
        <SettingButton label={t('下一页', 'Next')} disabled={page * Number(size) >= list.value.total} onPress={() => setPage(page + 1)} />
      </SettingActions>
    </>}
    {detail && <SettingDialog title={detail.platformModelName || t('用量明细', 'Usage details')} onClose={() => setDetail(undefined)}>
      <SettingNote>{time(detail)}</SettingNote>
      {[
        [t('费用', 'Cost'), cost(detail)], [t('上游模型', 'Upstream model'), detail.upstreamModelName],
        [t('调用协议', 'Protocol'), detail.providerProtocol], [t('服务等级', 'Service tier'), detail.serviceTier],
        [t('输入 Tokens', 'Input tokens'), detail.inputTokens], [t('输出 Tokens', 'Output tokens'), detail.outputTokens],
        [t('推理 Tokens', 'Reasoning tokens'), detail.reasoningTokens], [t('缓存读取', 'Cache reads'), detail.cacheReadTokens],
        [t('缓存写入', 'Cache writes'), detail.cacheWriteTokens], [t('5 分钟缓存写入', 'Cache writes (5m)'), detail.cacheWrite5mTokens],
        [t('1 小时缓存写入', 'Cache writes (1h)'), detail.cacheWrite1hTokens], [t('耗时', 'Latency'), `${detail.latencyMS} ms`],
        [t('计费调用次数', 'Billable calls'), detail.callCount], [t('计费时长', 'Billable duration'), `${detail.durationSeconds} s`],
      ].map(([label, value]) => value != null && value !== '' ? <SettingItem key={label} title={String(label)} detail={String(value)} /> : null)}
    </SettingDialog>}
  </SettingGroup>;
}

export function SubscriptionSettings({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const action = useSettingAction();
  const [pay, setPay] = useState<Payment>();
  const [redeem, setRedeem] = useState(false);
  const config = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<BillingConfigDataResponse>(session, '/billing/config', 'GET', undefined, signal), [session]));
  const overview = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<BillingOverviewDataResponse>(session, '/billing/overview', 'GET', undefined, signal), [session]));
  const plans = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<Plan[]>(session, '/billing/plans', 'GET', undefined, signal), [session]));
  const settings = config.value?.config;
  const summary = overview.value?.overview;
  const display: BillingDisplayOptions = { currency: normalizeBillingDisplayCurrency(settings?.displayCurrency), usdToCnyRate: settings?.usdToCNYRate };
  const paymentAvailable = settings?.paymentProviders?.some((provider) => provider === 'stripe' || provider === 'epay');
  const money = (amount: number) => formatBillingDisplayAmountFromUSD(amount, display, { maximumFractionDigits: 2 });
  const formatDate = (value?: string | null) => value ? new Date(value).toLocaleDateString(session.user.locale || undefined) : '—';
  const current = summary?.plan ?? plans.value?.find((plan) => plan.id === session.user.subscriptionPlanID || plan.code === session.user.subscriptionTier);
  const entitlements = summary?.subscriptionEntitlements ?? [];
  const paidProtected = current && current.code !== 'free' || entitlements.some((item) => item.plan?.code !== 'free');
  const update = () => { overview.retry(); void session.reloadUser().catch(() => {}); };
  const checkout = useMobileCheckout(session, update);
  if (!settings) return <><CheckoutStatus payment={checkout} /><ResourceState error={config.error} retry={config.retry} /></>;
  return <>
    <SettingGroup title={t('账单概览', 'Billing overview')}>
      {!summary ? <ResourceState error={overview.error} retry={overview.retry} /> : <>
        {settings.mode === 'self' && <SettingItem title={t('计费方式', 'Billing mode')} detail={t('自托管', 'Self-hosted')} />}
        {current && <SettingItem title={t('当前套餐', 'Current plan')} detail={current.name} />}
        {!!summary.account && <SettingItem title={t('账户余额', 'Balance')} detail={formatBillingDisplayBalanceFromUSD(summary.account.balanceUSD, display)} />}
        {settings.mode === 'period' && <>
          <SettingItem title={t('本期已用 / 总额度', 'Period usage / Allowance')} detail={money(summary.periodUsedUSD) + ' / ' + money(summary.periodCreditUSD)} />
          <SettingItem title={t('剩余额度', 'Remaining allowance')} detail={money(summary.periodRemainingUSD)} />
          <SettingItem title={t('计费周期', 'Billing period')} detail={formatDate(summary.periodStartAt) + ' – ' + formatDate(summary.periodEndAt)} />
        </>}
        <SettingItem title={t('累计支出', 'Total spent')} detail={money(summary.totalSpentUSD)} />
        {entitlements.map((item) => <SettingItem key={item.id} title={item.plan.name}
          detail={[item.isCurrent ? t('当前权益', 'Current entitlement') : t('后续权益', 'Upcoming entitlement'),
            formatDate(item.currentPeriodStartAt) + ' – ' + formatDate(item.currentPeriodEndAt), money(item.plan.periodCreditUSD)].join(' · ')} />)}
      </>}
      <SettingActions>
        {paymentAvailable && <SettingButton label={t('充值', 'Top up')} disabled={!checkout.canStart || checkout.action.busy} onPress={() => setPay('topup')} />}
        <SettingButton label={t('输入兑换码', 'Redeem code')} onPress={() => setRedeem(true)} />
        <SettingButton label={t('刷新', 'Refresh')} onPress={update} />
      </SettingActions>
      <ActionState state={action} />
    </SettingGroup>
    <CheckoutStatus payment={checkout} />
    {settings.mode !== 'self' && <SettingGroup title={t('订阅套餐', 'Subscription plans')}>
      {!plans.value ? <ResourceState error={plans.error} retry={plans.retry} /> : !plans.value.length && <SettingNote>{t('暂无可订阅套餐', 'No plans available')}</SettingNote>}
      {plans.value?.filter((plan) => plan.isActive).map((plan) => {
        const isCurrent = current?.id === plan.id;
        const canSwitch = plan.code !== 'free' || !isCurrent && !paidProtected;
        let features: unknown;
        try { features = JSON.parse(plan.featureJSON || 'null'); } catch { features = null; }
        const list = Array.isArray(features) ? features : features && typeof features === 'object' ? (features as { features?: unknown }).features : null;
        const descriptions = Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && !!item.trim()) : [];
        return <View key={plan.id} style={{ gap: 4, paddingBottom: 8 }}>
          <SettingItem title={plan.name + (isCurrent ? t(' · 当前', ' · Current') : '')}
            detail={[plan.description, plan.periodCreditUSD > 0 ? t('周期额度 ', 'Period allowance ') + money(plan.periodCreditUSD) : '', ...descriptions].filter(Boolean).join('\n')} />
          {(plan.prices ?? []).map((price) => <SettingItem key={price.id} title={priceLabel(price, display, t)}>
            <SettingButton label={price.amountCents <= 0 ? t('切换', 'Switch') : isCurrent ? t('续费', 'Renew') : t('订阅', 'Subscribe')}
              disabled={action.busy || !canSwitch || price.amountCents > 0 && (!paymentAvailable || !checkout.canStart || checkout.action.busy)}
              onPress={() => price.amountCents > 0 ? setPay({ plan, price }) : void action.run(async () => {
                await settingRequest(session, '/billing/subscriptions', 'POST', { priceID: price.id, cycles: 1 });
                update();
              }, t('套餐已更新', 'Plan updated'))} />
          </SettingItem>)}
        </View>;
      })}
    </SettingGroup>}
    <ActivityHeatmap session={session} />
    <UsageTrend session={session} display={display} />
    <UsageLog session={session} display={display} />
    {pay && <PayDialog config={settings} display={display} payment={pay} close={() => setPay(undefined)} checkout={checkout} />}
    {redeem && <RedeemDialog session={session} close={() => setRedeem(false)} complete={() => { setRedeem(false); update(); }} />}
  </>;
}
