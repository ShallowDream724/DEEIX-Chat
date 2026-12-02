import type { BillingConfigResponse, BillingPlanResponse, BillingPriceResponse, CreateCheckoutRequest } from '@deeix/api-contract';
import {
  formatBillingDisplayAmountFromUSD, formatBillingDisplayBalanceFromUSD, type BillingDisplayOptions,
} from '@deeix/core/billing/billing-display';
import { Check } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useMobileTheme } from '../theme/mobile-theme';
import { ActionState, ResourceState, type useSettingAction, useSettingsText } from './controls';
import { useSettingsMessages } from './messages';
import type { useMobileCheckout } from './mobile-checkout';
import { colorOpacity, SettingsButton, SettingsTextInput } from './settings-layout';
import { BillingText } from './subscription-ui';

type Plan = BillingPlanResponse;
type Price = BillingPriceResponse;
type PaymentMethod = NonNullable<CreateCheckoutRequest['paymentProvider']>;
type PaymentChannel = { provider: PaymentMethod; type?: string; label: string };
type Labels = ReturnType<typeof useSettingsText>;
type SubscriptionMessages = ReturnType<typeof useSettingsMessages>['subscriptionPage'];
type PlanAction = 'current' | 'unavailable' | 'renew' | 'subscribe' | 'switch' | 'upgrade' | 'freeBlocked';
export type PlanPayment = { plan: Plan; price: Price; action: PlanAction; startsAfterHigher: boolean };

export const isFreePlan = (plan?: Plan | null) => plan?.code.trim() === 'free';

export function planRank(plan?: Plan | null) {
  if (!plan) return 0;
  if (Number.isFinite(plan.sortOrder) && plan.sortOrder > 0) return plan.sortOrder;
  switch (plan.code) {
    case 'free': return 10;
    case 'pro': return 20;
    case 'max': return 30;
    case 'ultra': return 40;
    default: return plan.periodCreditUSD;
  }
}

export function defaultPrice(plan?: Plan | null) {
  return plan?.prices?.find((price) => price.isDefault) ?? plan?.prices?.[0];
}

export function priceLabel(price: Price | undefined, display: BillingDisplayOptions, t: Labels) {
  if (!price) return '—';
  const currency = price.currency?.trim().toUpperCase() || 'USD';
  const amount = price.amountCents / 100;
  const value = currency === 'USD'
    ? formatPlanCredit(amount, display)
    : new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
  const interval = price.billingInterval === 'lifetime' ? t('永久', 'lifetime') :
    price.billingInterval === 'year' ? t('年', 'year') : t('月', 'month');
  return value + ' / ' + interval;
}

export function formatPlanCredit(amount: number, display: BillingDisplayOptions) {
  return formatBillingDisplayAmountFromUSD(amount, display, { maximumFractionDigits: 2 });
}

function resolvePlanAction(plan: Plan, price: Price | undefined, isCurrent: boolean, current: Plan | null | undefined, protectedRank: number): PlanAction {
  if (isCurrent) return isFreePlan(plan) || !price ? 'current' : 'renew';
  if (isFreePlan(plan) && protectedRank > 0) return 'freeBlocked';
  if (!price) return 'unavailable';
  if (!price.amountCents) return 'switch';
  if (!current || isFreePlan(current)) return 'subscribe';
  return protectedRank > planRank(plan) || planRank(plan) <= planRank(current) ? 'renew' : 'upgrade';
}

function planFeatures(plan: Plan, display: BillingDisplayOptions, t: Labels) {
  const credit = formatPlanCredit(plan.periodCreditUSD, display);
  const fallback = [t(`${credit} 月额度`, `${credit} monthly credit`), t('免费模型不计入额度', 'Free models do not count toward the credit.')];
  let parsed: unknown;
  try { parsed = JSON.parse(plan.featureJSON || 'null'); } catch { /* invalid plan data uses the default features */ }
  const raw = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' && 'features' in parsed ? parsed.features : null;
  if (Array.isArray(raw)) {
    const features = raw.filter((feature): feature is string => typeof feature === 'string' && !!feature.trim());
    return features.length ? features : fallback;
  }
  return plan.description ? [plan.description, ...fallback] : fallback;
}

export function PlanSelection({ plans, plansError, retry, current, isCurrent, protectedRank, display, selected, switchAction,
  canPay, paymentMessage, onSelect }: {
  plans?: Plan[]; plansError?: string; retry: () => void; current?: Plan | null; isCurrent: (plan: Plan) => boolean; protectedRank: number;
  display: BillingDisplayOptions; selected?: number; switchAction: ReturnType<typeof useSettingAction>;
  canPay: boolean; paymentMessage?: string; onSelect: (choice: PlanPayment) => void;
}) {
  const t = useSettingsText();
  const { colors, mutedSurface } = useMobileTheme();
  const { width } = useWindowDimensions();
  const wide = width >= 1280;
  const columns = wide ? 4 : 1;
  const { actions, plans: planMessages } = useSettingsMessages().subscriptionPage;
  if (!plans) return <ResourceState error={plansError} retry={retry} />;
  if (!plans.length) return <BillingText muted>{t('暂无可订阅方案', 'No subscription plans available.')}</BillingText>;
  return <>
    <View style={[styles.planList, wide && styles.planListWide]}>
      {Array.from({ length: Math.ceil(plans.length / columns) }, (_, rowIndex) => {
        const rowPlans = plans.slice(rowIndex * columns, (rowIndex + 1) * columns);
        return (
          <View key={rowIndex} style={styles.planRow}>
            {rowPlans.map((plan) => {
              const price = defaultPrice(plan);
              const currentPlan = isCurrent(plan);
              const highlighted = currentPlan || selected === plan.id;
              const action = resolvePlanAction(plan, price, currentPlan, current, protectedRank);
              const primary = action === 'subscribe' || action === 'upgrade' || action === 'renew';
              const disabled = switchAction.busy || !price || action === 'current' || action === 'freeBlocked' || price.amountCents > 0 && !canPay;
              return (
                <View key={plan.id} style={[
                  styles.plan, wide ? styles.planWide : styles.planCompact,
                  { backgroundColor: colorOpacity(mutedSurface, .3), borderColor: highlighted ? colors.foreground : 'transparent' },
                ]}>
                  <View style={[styles.planTitle, !wide && styles.planTitleCompact]}>
                    <Text accessibilityRole="header" numberOfLines={1} style={[styles.planName, wide && styles.planNameWide, { color: colors.foreground }]}>
                      {plan.name || plan.code}
                    </Text>
                    {wide ? <Text style={[styles.planPrice, { color: colors.foreground }]}>{priceLabel(price, display, t)}</Text>
                      : <BillingText muted>{priceLabel(price, display, t)}</BillingText>}
                  </View>
                  <SettingsButton label={switchAction.busy && selected === plan.id ? actions.processing : planMessages.actions[action]}
                    style={!wide && styles.planCompactButton} disabled={disabled}
                    variant={primary ? 'primary' : action === 'current' ? 'secondary' : 'outline'} onPress={() => {
                      if (price) onSelect({ plan, price, action, startsAfterHigher: protectedRank > planRank(plan) });
                    }} />
                  {wide && <View style={styles.planFeatures}>
                    {planFeatures(plan, display, t).slice(0, 6).map((feature, index) => <View key={index} style={styles.feature}>
                      <Check size={14} strokeWidth={1.6} color={colors.foreground} accessible={false} style={styles.featureIcon} />
                      <View style={styles.featureCopy}><BillingText muted style={styles.featureText}>{feature}</BillingText></View>
                    </View>)}
                  </View>}
                </View>
              );
            })}
            {Array.from({ length: columns - rowPlans.length }, (_, index) => <View key={'empty-' + index} style={styles.emptyCell} />)}
          </View>
        );
      })}
    </View>
    {!!paymentMessage && plans.some((plan) => (defaultPrice(plan)?.amountCents ?? 0) > 0) && <BillingText muted>{paymentMessage}</BillingText>}
    <ActionState state={switchAction} />
  </>;
}

export function paymentTitle(payment: PlanPayment | 'topup', messages: SubscriptionMessages) {
  if (payment === 'topup') return messages.topUp.title;
  if (payment.action === 'renew') return messages.payment.renewTitle;
  if (payment.action === 'upgrade') return messages.payment.upgradeTitle;
  return messages.payment.title;
}

export function paymentDescription(payment: PlanPayment | 'topup', display: BillingDisplayOptions, messages: SubscriptionMessages, t: Labels) {
  if (payment === 'topup') return messages.topUp.description;
  const description = payment.plan.name + ' · ' + priceLabel(payment.price, display, t);
  const impact = payment.action === 'upgrade' ? messages.payment.upgradeDescription
    : payment.action === 'renew' ? payment.startsAfterHigher ? messages.payment.renewAfterHigherDescription : messages.payment.renewDescription
    : undefined;
  return impact ? description + '\n' + impact : description;
}

function getPaymentChannels(config: BillingConfigResponse, t: Labels): PaymentChannel[] {
  const providers = config.paymentProviders ?? [];
  const labels: Record<string, string> = { alipay: t('支付宝', 'Alipay'), wxpay: t('微信支付', 'WeChat Pay'), qqpay: t('QQ 钱包', 'QQ Wallet') };
  const types = config.epayTypes?.filter((item) => !!item.type.trim());
  const epay = types?.length ? types : [{ type: 'alipay', name: labels.alipay }, { type: 'wxpay', name: labels.wxpay }];
  return [
    ...(providers.includes('stripe') ? [{ provider: 'stripe' as const, label: 'Stripe' }] : []),
    ...(providers.includes('epay') ? epay.map(({ type, name }) => ({
      provider: 'epay' as const, type, label: name || labels[type] || t(`自定义 · ${type}`, `Custom · ${type}`),
    })) : []),
  ];
}

export function PaymentSelection({ config, display, balance, payment, close, checkout }: {
  config: BillingConfigResponse; display: BillingDisplayOptions; balance: number; payment: PlanPayment | 'topup';
  close: () => void; checkout: ReturnType<typeof useMobileCheckout>;
}) {
  const { colors, mutedSurface } = useMobileTheme();
  const t = useSettingsText();
  const messages = useSettingsMessages().subscriptionPage;
  const { action } = checkout;
  const topUp = payment === 'topup';
  const channels = getPaymentChannels(config, t);
  const channelKey = (channel: PaymentChannel) => channel.provider + ':' + (channel.type ?? '');
  const [choice, setChoice] = useState('');
  const [amount, setAmount] = useState('20');
  const selected = channels.find((entry) => channelKey(entry) === choice) ?? channels[0];
  const configuredRate = Number(display.usdToCnyRate);
  const rate = Number.isFinite(configuredRate) && configuredRate > 0 ? configuredRate : 7.2;
  const inputCurrency = display.currency === 'CNY' ? 'CNY' : 'USD';
  const normalizedAmount = amount.trim().replace(',', '.');
  const numericAmount = /^\d*(?:\.\d*)?$/.test(normalizedAmount) ? Number(normalizedAmount) : NaN;
  const minorUnits = Math.round(numericAmount * 100);
  const validAmount = Number.isSafeInteger(minorUnits) && (inputCurrency === 'CNY' ? Math.round(minorUnits / rate) : minorUnits) > 0;
  const providerAmount = (provider: PaymentMethod) => {
    const baseCurrency = payment === 'topup' ? inputCurrency : payment.price.currency?.trim().toUpperCase() || 'USD';
    const baseAmount = payment === 'topup' ? minorUnits : payment.price.amountCents;
    const currency = provider === 'epay' || inputCurrency === 'CNY' ? 'CNY' : baseCurrency;
    if (baseCurrency !== currency && (baseCurrency !== 'USD' || currency !== 'CNY')) return '—';
    const payAmount = baseCurrency === currency ? baseAmount : Math.round(baseAmount * rate);
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(payAmount / 100);
  };
  const submit = () => {
    if (!selected || !checkout.canStart || action.busy || payment === 'topup' && !validAmount) return;
    void checkout.start({
      cycles: 1,
      orderType: payment === 'topup' ? 'topup' : 'subscription',
      ...(payment === 'topup' ? { amountMinorUnits: minorUnits } : { priceID: payment.price.id }),
      paymentProvider: selected.provider,
      epayType: selected.type,
    }, close);
  };
  const currentBalance = formatBillingDisplayBalanceFromUSD(balance, display);
  const channelRows = topUp ? Array.from({ length: Math.ceil(channels.length / 2) }, (_, index) =>
    channels.slice(index * 2, index * 2 + 2)) : [channels];
  return <>
    {topUp && <View style={styles.paymentField}>
      <View style={styles.labelRow}>
        <BillingText muted>{messages.topUp.amount}</BillingText>
        <BillingText muted lines={1}>{messages.topUp.currentBalance.replace('{value}', currentBalance)}</BillingText>
      </View>
      <View>
        <SettingsTextInput accessibilityLabel={messages.topUp.amountAria} style={styles.amountInput}
          value={amount} onChangeText={setAmount} keyboardType="decimal-pad" editable={!action.busy} />
        <View pointerEvents="none" accessible={false} style={styles.amountPrefix}>
          <BillingText muted>{inputCurrency === 'CNY' ? '¥' : '$'}</BillingText>
        </View>
      </View>
    </View>}
    {channels.length > 0 ? <View style={styles.paymentChannels}>
      {topUp && <BillingText muted>{messages.payment.method}</BillingText>}
      <View accessibilityRole="radiogroup" accessibilityLabel={messages.payment.method} style={styles.paymentChannels}>
        {channelRows.map((row, index) => (
          <View key={index} style={[styles.paymentChannels, topUp && styles.channelRow]}>
            {row.map((channel) => {
              const checked = selected && channelKey(selected) === channelKey(channel);
              return <Pressable key={channelKey(channel)} accessibilityRole="radio" accessibilityState={{ checked, disabled: action.busy }}
                disabled={action.busy} onPress={() => setChoice(channelKey(channel))}
                style={({ pressed }) => [styles.channel, topUp && styles.topUpChannel, {
                  backgroundColor: checked || pressed ? colorOpacity(mutedSurface, .25) : 'transparent',
                  borderColor: checked ? colors.foreground : colors.border,
                }]}>
                <View style={[styles.channelLabel, topUp && styles.topUpChannelLabel]}>
                  <BillingText strong={!topUp || checked} muted={topUp && !checked} style={topUp && styles.topUpChannelName}>{channel.label}</BillingText>
                  <BillingText muted={!topUp || !checked} style={topUp && styles.topUpChannelAmount}>
                    {!topUp || validAmount ? providerAmount(channel.provider) : '—'}
                  </BillingText>
                </View>
                {!topUp && checked && <Check size={16} color={colors.foreground} accessible={false} />}
              </Pressable>;
            })}
            {topUp && row.length === 1 && <View style={styles.emptyCell} />}
          </View>
        ))}
      </View>
    </View> : <BillingText muted>{t('支付渠道未开启', 'Payment methods are disabled.')}</BillingText>}
    <ActionState state={action} />
    <View style={styles.dialogActions}>
      <SettingsButton label={messages.actions.cancel} small variant="ghost" disabled={action.busy} onPress={close} />
      <SettingsButton small variant="primary" label={action.busy ? messages.actions.processing : topUp ? messages.topUp.confirm : messages.payment.continue}
        disabled={action.busy || !checkout.canStart || !selected || payment === 'topup' && !validAmount} onPress={submit} />
    </View>
  </>;
}

const styles = StyleSheet.create({
  planList: { gap: 8 },
  planListWide: { paddingTop: 16, gap: 16 },
  planRow: { flexDirection: 'row', gap: 16 },
  plan: { flex: 1, minWidth: 0, gap: 12, borderRadius: 6, borderWidth: 1, padding: 12 },
  planWide: { borderRadius: 8, borderWidth: 2, padding: 20, gap: 24, minHeight: 416 },
  planCompact: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  planCompactButton: { paddingHorizontal: 12 },
  planTitle: { minWidth: 0, gap: 12 },
  planTitleCompact: { flex: 1, gap: 4 },
  planName: { fontSize: 14, lineHeight: 20, fontWeight: '500' },
  planNameWide: { fontSize: 18, lineHeight: 28, fontWeight: '600' },
  planPrice: { fontSize: 24, lineHeight: 32, fontWeight: '600', fontVariant: ['tabular-nums'] },
  planFeatures: { gap: 12 },
  feature: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  featureIcon: { marginTop: 2 },
  featureCopy: { flex: 1 },
  featureText: { lineHeight: 20 },
  emptyCell: { flex: 1 },
  paymentField: { gap: 6 },
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  amountInput: { paddingLeft: 28 },
  amountPrefix: { position: 'absolute', left: 12, top: 0, bottom: 0, justifyContent: 'center' },
  paymentChannels: { gap: 8 },
  channelRow: { flexDirection: 'row' },
  channel: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    borderWidth: 1, borderRadius: 8, padding: 12 },
  topUpChannel: { flex: 1, minWidth: 0, minHeight: 36, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
  topUpChannelLabel: { alignItems: 'center', gap: 0 },
  topUpChannelName: { textAlign: 'center' },
  topUpChannelAmount: { fontSize: 11, lineHeight: 14, textAlign: 'center', fontVariant: ['tabular-nums'], opacity: .8 },
  channelLabel: { flex: 1, minWidth: 0, gap: 4 },
  dialogActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
});
