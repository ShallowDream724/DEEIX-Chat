import type { BillingConfigDataResponse, BillingOverviewDataResponse, BillingPlanResponse } from '@deeix/api-contract';
import {
  formatBillingDisplayBalanceFromUSD, normalizeBillingDisplayCurrency, type BillingDisplayOptions,
} from '@deeix/core/billing/billing-display';
import { Banknote, Coins, Ticket, Wallet } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest, useSettingsResource } from './api';
import {
  ActionState, ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingInput, SettingItem,
  SettingNote, useSettingAction, useSettingsText, useSettingsToast,
} from './controls';
import { useMobileCheckout } from './mobile-checkout';
import { SettingsSection } from './settings-layout';
import { SubscriptionActivity } from './subscription-activity';
import { defaultPrice, formatPlanCredit, isFreePlan, PaymentSelection, paymentTitle, planRank, PlanSelection, priceLabel,
  type PlanPayment } from './subscription-plans';
import { BillingAction, BillingDivider, BillingMetricTiles, BillingText } from './subscription-ui';
import { UsageTrend } from './subscription-trend';
import { UsageLog } from './subscription-usage';

type SubscriptionDialog = 'plans' | 'topup' | 'redeem' | PlanPayment;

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


function RedemptionForm({ session, close, complete, action }: {
  session: SessionHost; close: () => void; complete: () => void; action: ReturnType<typeof useSettingAction>;
}) {
  const t = useSettingsText();
  const [code, setCode] = useState('');
  return <>
    <BillingText muted>{t('输入管理员提供的兑换码。', 'Enter the redemption code provided by your administrator.')}</BillingText>
    <SettingInput label={t('兑换码', 'Redemption code')} value={code} onChangeText={setCode}
      autoCapitalize="none" autoCorrect={false} editable={!action.busy} />
    <ActionState state={action} />
    <View style={styles.dialogActions}>
      <BillingAction label={t('取消', 'Cancel')} disabled={action.busy} onPress={close} />
      <BillingAction label={t('兑换', 'Redeem')} primary disabled={action.busy || !code.trim()} onPress={() => void action.run(async () => {
        await settingRequest(session, '/billing/redemptions', 'POST', { code: code.trim() });
        complete();
      })} />
    </View>
  </>;
}

function SubscriptionSummary({ mode, summary, current, display, locale, canPay, paymentAvailable, canChoosePlan, openDialog }: {
  mode: string; summary: BillingOverviewDataResponse['overview']; current?: BillingPlanResponse | null;
  display: BillingDisplayOptions; locale?: string; canPay: boolean; paymentAvailable: boolean; canChoosePlan: boolean;
  openDialog: (dialog: SubscriptionDialog) => void;
}) {
  const { colors } = useMobileTheme();
  const t = useSettingsText();
  const balance = formatBillingDisplayBalanceFromUSD(summary.account?.balanceUSD ?? 0, display);
  const redeem = <BillingAction icon={Ticket} label={t('兑换', 'Redeem')} onPress={() => openDialog('redeem')} />;
  const topUp = paymentAvailable && <BillingAction icon={Banknote} label={t('充值', 'Top up')} disabled={!canPay}
    onPress={() => openDialog('topup')} />;
  if (mode === 'usage') return <View style={styles.section}>
    <View style={styles.row}>
      <BillingText strong>{t('按量付费', 'Usage billing')}</BillingText>
      <View style={styles.actions}>{redeem}{topUp}</View>
    </View>
    <BillingMetricTiles items={[
      { label: t('账户余额', 'Account balance'), value: balance, icon: Wallet },
      { label: t('累计花费', 'Total spent'), value: formatBillingDisplayBalanceFromUSD(summary.totalSpentUSD, display), icon: Coins },
    ]} />
  </View>;
  if (mode !== 'period') return <View style={styles.row}>
    <BillingText strong>{t('计费模式', 'Billing mode')}</BillingText>
    <View style={[styles.mode, { backgroundColor: colors.bubble + '65' }]}>
      <BillingText muted>{t('自用模式', 'Self-use mode')}</BillingText>
    </View>
  </View>;
  const credit = summary.periodCreditUSD ?? current?.periodCreditUSD ?? 0;
  const used = summary.periodUsedUSD ?? 0;
  const progress = credit > 0 ? Math.max(0, Math.min(100, used / credit * 100)) : 0;
  const shortDate = new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit' });
  const fullDate = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const formatDate = (formatter: Intl.DateTimeFormat, date?: string | null) => {
    const value = date ? Date.parse(date) : NaN;
    return Number.isFinite(value) ? formatter.format(value) : '—';
  };
  const entitlements = [...(summary.subscriptionEntitlements ?? [])].sort((left, right) =>
    Date.parse(left.currentPeriodStartAt || left.startAt) - Date.parse(right.currentPeriodStartAt || right.startAt) || left.id - right.id);
  const allowance = formatPlanCredit(credit, display);
  const amountUsed = formatPlanCredit(used, display);
  return <View style={styles.section}>
    <View style={styles.subscriptionHeader}>
      <View style={styles.currentPlan}>
        <BillingText strong>{t('当前订阅', 'Current subscription')}</BillingText>
        <Text style={[styles.planName, { color: colors.foreground }]}>{current?.name || t('未订阅', 'No subscription')}</Text>
        <BillingText muted>{current
          ? priceLabel(defaultPrice(current), display, t) + ' · ' + t(`${allowance} 月额度`, `${allowance} monthly credit`)
          : t('当前没有可用订阅方案', 'No subscription plan is available.')}</BillingText>
      </View>
      <View style={styles.actions}>{redeem}
        <BillingAction icon={Banknote} label={t('订阅', 'Subscribe')} disabled={!canChoosePlan} onPress={() => openDialog('plans')} />
      </View>
    </View>
    {entitlements.length > 0 && <View style={styles.entitlements}>
      <BillingText strong>{t('订阅权益', 'Subscription entitlements')}</BillingText>
      <BillingText muted>{t(`${entitlements.length} 段`, `${entitlements.length} segments`)}</BillingText>
      {entitlements.map((item) => {
        const start = formatDate(fullDate, item.currentPeriodStartAt || item.startAt);
        const end = formatDate(fullDate, item.currentPeriodEndAt);
        const itemCredit = formatPlanCredit(item.plan.periodCreditUSD, display);
        return <View key={item.id} style={styles.entitlement}>
          <BillingText strong={item.isCurrent} muted={!item.isCurrent}>{item.plan.name || item.plan.code}</BillingText>
          <BillingText muted>{start} – {end} · {t(`${itemCredit} 额度`, `${itemCredit} credit`)}</BillingText>
        </View>;
      })}
    </View>}
    <BillingDivider />
    <View style={[styles.periodCard, { backgroundColor: colors.bubble + '65' }]}>
      <View style={styles.row}>
        <View style={{ gap: 3 }}>
          <BillingText strong>{t('套餐使用情况', 'Plan usage')}</BillingText>
          <BillingText muted>{summary.periodStartAt && summary.periodEndAt
            ? formatDate(shortDate, summary.periodStartAt) + ' – ' + formatDate(shortDate, summary.periodEndAt)
            : t('当前计费周期', 'Current billing period')}</BillingText>
        </View>
        <BillingText strong muted>{Math.round(progress)}%</BillingText>
      </View>
      <View style={{ gap: 6 }}>
        <View style={styles.row}>
          <BillingText muted>{t(`已使用 ${amountUsed}`, `Used ${amountUsed}`)}</BillingText>
          <BillingText muted>{t(`总额度 ${allowance}`, `Total ${allowance}`)}</BillingText>
        </View>
        <View accessibilityRole="progressbar" accessibilityLabel={t('套餐使用情况', 'Plan usage')}
          accessibilityValue={{ min: 0, max: 100, now: Math.round(progress) }} style={[styles.track, { backgroundColor: colors.bubble }]}>
          <View style={[styles.track, { width: `${progress}%`, backgroundColor: colors.foreground + 'b3' }]} />
        </View>
      </View>
    </View>
    <View style={styles.row}>
      <View style={styles.inlineLabels}>
        <BillingText strong>{t('超额按量', 'Overage billing')}</BillingText>
        <BillingText muted>{t(`可用余额 ${balance}`, `Available balance ${balance}`)}</BillingText>
      </View>
      {topUp}
    </View>
  </View>;
}

export function SubscriptionSettings({ session, openPlans = false }: { session: SessionHost; openPlans?: boolean }) {
  const t = useSettingsText();
  const { width } = useWindowDimensions();
  const toast = useSettingsToast();
  const switchAction = useSettingAction();
  const redemptionAction = useSettingAction();
  const [dialog, setDialog] = useState<SubscriptionDialog | undefined>(openPlans ? 'plans' : undefined);
  const [selectedPlan, setSelectedPlan] = useState<number>();
  useEffect(() => { if (openPlans) setDialog('plans'); }, [openPlans]);
  const config = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<BillingConfigDataResponse>(session, '/billing/config', 'GET', undefined, signal), [session]));
  const overview = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<BillingOverviewDataResponse>(session, '/billing/overview', 'GET', undefined, signal), [session]));
  const plans = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<BillingPlanResponse[]>(session, '/billing/plans', 'GET', undefined, signal), [session]));
  const settings = config.value?.config;
  const summary = overview.value?.overview;
  const display: BillingDisplayOptions = { currency: normalizeBillingDisplayCurrency(settings?.displayCurrency), usdToCnyRate: settings?.usdToCNYRate };
  const activePlans = plans.value?.filter((plan) => plan.isActive);
  const isViewerPlan = (plan: BillingPlanResponse) => plan.id === session.user.subscriptionPlanID || plan.code === session.user.subscriptionTier;
  const current = summary?.plan ?? activePlans?.find(isViewerPlan);
  const protectedRank = Math.max(isFreePlan(current) ? 0 : planRank(current),
    ...(summary?.subscriptionEntitlements ?? []).map(({ plan }) => isFreePlan(plan) ? 0 : planRank(plan)));
  const paymentAvailable = settings?.paymentProviders?.some((provider) => provider === 'stripe' || provider === 'epay') ?? false;
  const update = () => { overview.retry(); void session.reloadUser().catch(() => {}); };
  const checkout = useMobileCheckout(session, update);
  const canPay = checkout.canStart && !checkout.action.busy;
  const close = () => setDialog(undefined);
  const closeDialog = () => { if (!checkout.action.busy && !switchAction.busy && !redemptionAction.busy) close(); };
  const pickPlan = (choice: PlanPayment) => {
    setSelectedPlan(choice.plan.id);
    if (choice.price.amountCents > 0) {
      setDialog(choice);
      return;
    }
    void switchAction.run(async () => {
      await settingRequest(session, '/billing/subscriptions', 'POST', { priceID: choice.price.id, cycles: 1 });
      update();
    }, t('订阅方案已更新', 'Subscription plan updated'));
  };
  const title = dialog === 'plans' ? t('订阅方案', 'Subscription plans')
    : dialog === 'redeem' ? t('兑换码', 'Redemption code')
    : dialog ? paymentTitle(dialog, t) : '';
  const wide = width >= 768;
  return <SettingsSection title={t('订阅', 'Subscription')}>
    {!settings ? <ResourceState error={config.error} retry={config.retry} />
      : !summary ? <ResourceState error={overview.error} retry={overview.retry} />
      : <SubscriptionSummary mode={settings.mode} summary={summary} current={current} display={display} locale={session.user.locale || undefined}
        paymentAvailable={paymentAvailable} canPay={canPay} canChoosePlan={!!activePlans?.length || !!plans.error} openDialog={setDialog} />}
    <CheckoutStatus payment={checkout} />
    <BillingDivider />
    <SubscriptionActivity session={session} wide={wide} />
    <BillingDivider />
    <UsageTrend session={session} display={display} wide={wide} />
    <BillingDivider />
    <UsageLog session={session} display={display} />
    {dialog && <SettingDialog title={title} onClose={closeDialog} maxWidth={dialog === 'plans' ? 1040 : 440}>
      {dialog === 'plans' ? !settings ? <ResourceState error={config.error} retry={config.retry} />
        : !summary ? <ResourceState error={overview.error} retry={overview.retry} />
        : <PlanSelection plans={activePlans} plansError={plans.error} retry={plans.retry} current={current}
          isCurrent={(plan) => plan.id === current?.id || isViewerPlan(plan)} protectedRank={protectedRank} display={display}
          selected={selectedPlan} switchAction={switchAction} canPay={paymentAvailable && canPay}
          paymentMessage={!paymentAvailable
            ? t('支付渠道未开启。', 'Payment methods are unavailable.')
            : checkout.loadError
              ? t('暂时无法读取此设备的付款记录。', 'Could not load this device’s payment record.')
              : checkout.loaded && !checkout.canStart
              ? t('请先处理最近一笔付款。', 'Finish your latest payment first.') : undefined}
          onSelect={pickPlan} />
        : dialog === 'redeem' ? <RedemptionForm session={session} close={close} action={redemptionAction} complete={() => {
          close();
          update();
          toast.show(t('兑换成功', 'Code redeemed'));
        }} />
        : settings && <PaymentSelection config={settings} display={display} balance={summary?.account?.balanceUSD ?? 0}
          payment={dialog} close={close} checkout={checkout} />}
    </SettingDialog>}
  </SettingsSection>;
}

const styles = StyleSheet.create({
  section: { gap: 16 },
  subscriptionHeader: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 9 },
  currentPlan: { gap: 4, flex: 1, minWidth: 120 },
  planName: { fontSize: 15, fontWeight: '600', lineHeight: 21 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, alignItems: 'center' },
  inlineLabels: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 3, flexShrink: 1 },
  periodCard: { borderRadius: 8, padding: 12, gap: 11 },
  track: { height: 8, borderRadius: 4, overflow: 'hidden' },
  mode: { borderRadius: 7, paddingVertical: 4, paddingHorizontal: 8 },
  entitlements: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 },
  entitlement: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 6, rowGap: 2, alignItems: 'center' },
  dialogActions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8, paddingTop: 5 },
});
