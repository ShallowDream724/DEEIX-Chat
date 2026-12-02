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
  ActionState, ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingItem,
  SettingNote, useSettingAction, useSettingsText, useSettingsToast,
} from './controls';
import { useMobileCheckout } from './mobile-checkout';
import { useSettingsMessages } from './messages';
import { colorOpacity, SettingsButton, SettingsSectionHeader, SettingsTextInput } from './settings-layout';
import { SubscriptionActivity } from './subscription-activity';
import { defaultPrice, formatPlanCredit, isFreePlan, PaymentSelection, paymentDescription, paymentTitle, planRank, PlanSelection, priceLabel,
  type PlanPayment } from './subscription-plans';
import { BillingDivider, BillingMetricTiles, BillingText } from './subscription-ui';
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
  const { redemption, actions } = useSettingsMessages().subscriptionPage;
  const [code, setCode] = useState('');
  const redeem = () => {
    if (action.busy || !code.trim()) return;
    void action.run(async () => {
      await settingRequest(session, '/billing/redemptions', 'POST', { code: code.trim() });
      complete();
    });
  };
  return <>
    <View style={styles.dialogField}>
      <BillingText muted>{redemption.code}</BillingText>
      <SettingsTextInput accessibilityLabel={redemption.code} style={styles.redemptionInput} value={code} onChangeText={setCode}
        autoCapitalize="none" autoCorrect={false} autoComplete="off" editable={!action.busy}
        returnKeyType="done" onSubmitEditing={redeem} />
    </View>
    <ActionState state={action} />
    <View style={styles.dialogActions}>
      <SettingsButton label={actions.cancel} small variant="ghost" disabled={action.busy} onPress={close} />
      <SettingsButton label={action.busy ? actions.processing : redemption.confirm} small variant="primary"
        disabled={action.busy || !code.trim()} onPress={redeem} />
    </View>
  </>;
}

function SubscriptionSummary({ mode, summary, current, display, locale, canPay, paymentAvailable, canChoosePlan, openDialog }: {
  mode: BillingConfigDataResponse['config']['mode']; summary: BillingOverviewDataResponse['overview']; current?: BillingPlanResponse | null;
  display: BillingDisplayOptions; locale?: string; canPay: boolean; paymentAvailable: boolean; canChoosePlan: boolean;
  openDialog: (dialog: SubscriptionDialog) => void;
}) {
  const { colors, mutedSurface } = useMobileTheme();
  const { width, fontScale } = useWindowDimensions();
  const t = useSettingsText();
  const messages = useSettingsMessages().subscriptionPage;
  const { currentSubscription, entitlements: entitlementLabels, periodUsage, periodOverage, usageBilling, selfMode, redemption } = messages;
  const sectionGap = width >= 1280 ? 32 : width >= 768 ? 28 : 24;
  const compact = width < 640;
  const stackPlan = width / fontScale < 340;
  const cardColor = colorOpacity(mutedSurface, .35);
  const balance = formatBillingDisplayBalanceFromUSD(summary.account?.balanceUSD ?? 0, display);
  const redeem = <SettingsButton icon={Ticket} label={redemption.open} onPress={() => openDialog('redeem')} />;
  const topUp = paymentAvailable && <SettingsButton icon={Banknote} label={usageBilling.topUp} disabled={!canPay}
    onPress={() => openDialog('topup')} />;
  if (mode === 'usage') return <View style={{ gap: width >= 768 ? 20 : 16 }}>
    <View style={[styles.row, !compact && styles.wideHeader, compact && styles.compactRow]}>
      <BillingText strong>{usageBilling.title}</BillingText>
      <View style={styles.actions}>{redeem}{topUp}</View>
    </View>
    <BillingMetricTiles items={[
      { label: usageBilling.balanceLabel, value: balance, icon: Wallet },
      { label: usageBilling.totalSpentLabel, value: formatBillingDisplayBalanceFromUSD(summary.totalSpentUSD, display), icon: Coins },
    ]} />
  </View>;
  if (mode !== 'period') return <View style={[styles.row, compact && styles.compactRow]}>
    <BillingText strong>{selfMode.title}</BillingText>
    <View style={[styles.mode, { backgroundColor: cardColor }]}>
      <BillingText muted>{selfMode.value}</BillingText>
    </View>
  </View>;
  const credit = summary.periodCreditUSD ?? current?.periodCreditUSD ?? 0;
  const used = summary.periodUsedUSD ?? 0;
  const progress = credit > 0 ? Math.max(0, Math.min(100, used / credit * 100)) : 0;
  const shortDate = new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit' });
  const fullDate = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const formatDate = (formatter: Intl.DateTimeFormat, date?: string | null) => {
    const value = date ? Date.parse(date) : NaN;
    return Number.isFinite(value) ? formatter.format(value) : '-';
  };
  const entitlements = [...(summary.subscriptionEntitlements ?? [])].sort((left, right) =>
    Date.parse(left.currentPeriodStartAt || left.startAt) - Date.parse(right.currentPeriodStartAt || right.startAt) || left.id - right.id);
  const allowance = formatPlanCredit(credit, display);
  const amountUsed = formatPlanCredit(used, display);
  return <View style={{ gap: sectionGap }}>
    <View style={[styles.subscriptionHeader, width >= 768 && styles.wideHeader, stackPlan && styles.compactRow]}>
      <View style={[styles.currentPlan, stackPlan && styles.stackedPlan]}>
        <BillingText strong>{currentSubscription.title}</BillingText>
        <Text numberOfLines={1} style={[styles.planName, { color: colors.foreground }]}>{current?.name || currentSubscription.none}</Text>
        <BillingText muted>{current
          ? priceLabel(defaultPrice(current), display, t) + ' · ' + messages.plans.features.monthlyCredit.replace('{credit}', allowance)
          : currentSubscription.empty}</BillingText>
      </View>
      <View style={styles.actions}>{redeem}
        <SettingsButton icon={Banknote} label={currentSubscription.subscribe} disabled={!canChoosePlan} onPress={() => openDialog('plans')} />
      </View>
    </View>
    {entitlements.length > 0 && <View style={styles.entitlements}>
      <BillingText strong>{entitlementLabels.title}</BillingText>
      <BillingText muted>{entitlementLabels.count.replace('{count}', String(entitlements.length))}</BillingText>
      {entitlements.map((item) => {
        const start = formatDate(fullDate, item.currentPeriodStartAt || item.startAt);
        const end = formatDate(fullDate, item.currentPeriodEndAt);
        const itemCredit = formatPlanCredit(item.plan.periodCreditUSD, display);
        const dateRange = entitlementLabels.range.replace('{start}', start).replace('{end}', end);
        const creditLabel = entitlementLabels.credit.replace('{credit}', itemCredit);
        return <View key={item.id} style={styles.entitlement}>
          <Text style={[styles.entitlementSeparator, { color: colorOpacity(colors.muted, .5) }]}>/</Text>
          <BillingText strong={item.isCurrent} muted={!item.isCurrent}>{item.plan.name || item.plan.code}</BillingText>
          <BillingText muted>{dateRange} · {creditLabel}</BillingText>
        </View>;
      })}
    </View>}
    <BillingDivider />
    <View style={[styles.periodCard, { backgroundColor: cardColor, gap: width >= 768 ? 16 : 12 }]}>
      <View style={[styles.row, width >= 768 && styles.wideHeader, styles.periodHeader]}>
        <View style={styles.periodDescription}>
          <BillingText strong>{periodUsage.title}</BillingText>
          <BillingText muted>{summary.periodStartAt && summary.periodEndAt
            ? formatDate(shortDate, summary.periodStartAt) + ' - ' + formatDate(shortDate, summary.periodEndAt)
            : periodUsage.currentPeriod}</BillingText>
        </View>
        <BillingText strong muted>{Math.round(progress)}%</BillingText>
      </View>
      <View style={styles.periodCounts}>
        <View style={[styles.row, styles.wideHeader]}>
          <BillingText muted>{periodUsage.used.replace('{value}', amountUsed)}</BillingText>
          <BillingText muted>{periodUsage.total.replace('{value}', allowance)}</BillingText>
        </View>
        <View accessibilityRole="progressbar" accessibilityLabel={periodUsage.title}
          accessibilityValue={{ min: 0, max: 100, now: Math.round(progress) }} style={[styles.track, { backgroundColor: mutedSurface }]}>
          <View style={[styles.track, { width: `${progress}%`, backgroundColor: colorOpacity(colors.foreground, .7) }]} />
        </View>
      </View>
    </View>
    <View style={[styles.row, !compact && styles.wideHeader, compact && styles.compactRow]}>
      <View style={styles.inlineLabels}>
        <BillingText strong>{periodOverage.title}</BillingText>
        <BillingText muted>{periodOverage.balance.replace('{value}', balance)}</BillingText>
      </View>
      {topUp}
    </View>
  </View>;
}

export function SubscriptionSettings({ session, openPlans = false }: { session: SessionHost; openPlans?: boolean }) {
  const t = useSettingsText();
  const messages = useSettingsMessages().subscriptionPage;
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
  const title = dialog === 'plans' ? messages.plans.title
    : dialog === 'redeem' ? messages.redemption.title
    : dialog ? paymentTitle(dialog, messages) : '';
  const description = dialog === 'redeem' ? messages.redemption.description
    : dialog && dialog !== 'plans' ? paymentDescription(dialog, display, messages, t) : undefined;
  const wide = width >= 768;
  const extraWide = width >= 1280;
  const sectionInset = { paddingHorizontal: extraWide ? 4 : 2 };
  const sectionGap = { gap: extraWide ? 32 : wide ? 28 : 24 };
  return <View style={sectionGap}>
    <SettingsSectionHeader title={messages.title} style={styles.headerInset} />
    <View style={[sectionInset, sectionGap]}>
      {!settings ? <ResourceState error={config.error} retry={config.retry} />
        : !summary ? <ResourceState error={overview.error} retry={overview.retry} />
        : <SubscriptionSummary mode={settings.mode} summary={summary} current={current} display={display} locale={session.user.locale || undefined}
          paymentAvailable={paymentAvailable} canPay={canPay} canChoosePlan={!!activePlans?.length || !!plans.error} openDialog={setDialog} />}
      <CheckoutStatus payment={checkout} />
    </View>
    <View style={[sectionInset, sectionGap]}>
      <BillingDivider />
      <SubscriptionActivity session={session} wide={wide} />
      <BillingDivider />
      <UsageTrend session={session} display={display} wide={wide} />
      <BillingDivider />
      <UsageLog session={session} display={display} />
    </View>
    {dialog && <SettingDialog workspace title={title} description={description} onClose={closeDialog}
      maxWidth={dialog === 'plans' ? extraWide ? 1040 : 560 : 420}>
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
  </View>;
}

const styles = StyleSheet.create({
  headerInset: { paddingHorizontal: 4 },
  subscriptionHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  wideHeader: { gap: 16 },
  currentPlan: { gap: 4, flex: 1, minWidth: 0 },
  stackedPlan: { width: '100%', flex: 0 },
  planName: { fontSize: 14, fontWeight: '600', lineHeight: 20 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  compactRow: { flexDirection: 'column', alignItems: 'flex-start' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', flexShrink: 0, maxWidth: '100%', gap: 8, alignItems: 'center' },
  inlineLabels: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 3, flexShrink: 1 },
  periodCard: { borderRadius: 6, padding: 12 },
  periodHeader: { alignItems: 'flex-start' },
  periodDescription: { flexShrink: 1, gap: 4 },
  periodCounts: { gap: 8 },
  track: { height: 8, borderRadius: 4, overflow: 'hidden' },
  mode: { borderRadius: 7, paddingVertical: 4, paddingHorizontal: 8 },
  entitlements: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingHorizontal: 4, columnGap: 8, rowGap: 4 },
  entitlement: { flexDirection: 'row', flexShrink: 1, flexWrap: 'wrap', columnGap: 8, rowGap: 4, alignItems: 'center' },
  entitlementSeparator: { fontSize: 12, lineHeight: 16, includeFontPadding: false },
  dialogField: { gap: 4 },
  redemptionInput: { fontFamily: 'monospace' },
  dialogActions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 },
});
