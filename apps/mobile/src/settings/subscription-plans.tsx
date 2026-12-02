import type { BillingConfigResponse, BillingPlanResponse, BillingPriceResponse, CreateCheckoutRequest } from '@deeix/api-contract';
import {
  formatBillingDisplayAmountFromUSD, formatBillingDisplayBalanceFromUSD, type BillingDisplayOptions,
} from '@deeix/core/billing/billing-display';
import { Check } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useMobileTheme } from '../theme/mobile-theme';
import { ActionState, ResourceState, SettingInput, type useSettingAction, useSettingsText } from './controls';
import type { useMobileCheckout } from './mobile-checkout';
import { BillingAction, BillingHeading, BillingText } from './subscription-ui';

type Plan = BillingPlanResponse;
type Price = BillingPriceResponse;
type PaymentMethod = NonNullable<CreateCheckoutRequest['paymentProvider']>;
type PaymentChannel = { provider: PaymentMethod; type?: string; label: string };
type Labels = ReturnType<typeof useSettingsText>;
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
  const { colors } = useMobileTheme();
  const { width } = useWindowDimensions();
  const columns = width >= 1100 ? 4 : width >= 720 ? 2 : 1;
  const actionLabels = {
    current: t('当前方案', 'Current plan'),
    unavailable: t('不可用', 'Unavailable'),
    renew: t('续费', 'Renew'),
    subscribe: t('订阅', 'Subscribe'),
    switch: t('切换', 'Switch'),
    upgrade: t('升级', 'Upgrade'),
    freeBlocked: t('基础方案', 'Base plan'),
  };
  if (!plans) return <ResourceState error={plansError} retry={retry} />;
  if (!plans.length) return <BillingText muted>{t('暂无可订阅方案', 'No subscription plans available.')}</BillingText>;
  return <>
    {Array.from({ length: Math.ceil(plans.length / columns) }, (_, rowIndex) => (
      <View key={rowIndex} style={styles.planRow}>
        {plans.slice(rowIndex * columns, (rowIndex + 1) * columns).map((plan) => {
          const price = defaultPrice(plan);
          const currentPlan = isCurrent(plan);
          const highlighted = currentPlan || selected === plan.id;
          const action = resolvePlanAction(plan, price, currentPlan, current, protectedRank);
          const primary = action === 'subscribe' || action === 'upgrade' || action === 'renew';
          const disabled = switchAction.busy || !price || action === 'current' || action === 'freeBlocked' || price.amountCents > 0 && !canPay;
          return <View key={plan.id} style={[
            styles.plan, columns === 1 && styles.planCompact,
            { backgroundColor: colors.bubble + '54', borderColor: highlighted ? colors.foreground : 'transparent' },
          ]}>
            <View style={[styles.planTitle, columns === 1 && { flex: 1 }]}>
              <BillingHeading>{plan.name || plan.code}</BillingHeading>
              {columns === 1 ? <BillingText muted>{priceLabel(price, display, t)}</BillingText>
                : <Text style={[styles.planPrice, { color: colors.foreground }]}>{priceLabel(price, display, t)}</Text>}
            </View>
            <BillingAction label={switchAction.busy && selected === plan.id ? t('处理中', 'Processing') : actionLabels[action]}
              disabled={disabled} primary={primary} onPress={() => {
                if (price) onSelect({ plan, price, action, startsAfterHigher: protectedRank > planRank(plan) });
              }} />
            {columns > 1 && <View style={styles.planFeatures}>
              {planFeatures(plan, display, t).slice(0, 6).map((feature, index) => <View key={index} style={styles.feature}>
                <Check size={14} strokeWidth={1.6} color={colors.foreground} accessible={false} />
                <View style={{ flex: 1 }}><BillingText muted>{feature}</BillingText></View>
              </View>)}
            </View>}
          </View>;
        })}
        {rowIndex === Math.floor(plans.length / columns) && Array.from({ length: columns - plans.length % columns }, (_, index) =>
          <View key={'empty-' + index} style={{ flex: 1 }} />)}
      </View>
    ))}
    {!!paymentMessage && plans.some((plan) => (defaultPrice(plan)?.amountCents ?? 0) > 0) && <BillingText muted>{paymentMessage}</BillingText>}
    <ActionState state={switchAction} />
  </>;
}

export function paymentTitle(payment: PlanPayment | 'topup', t: Labels) {
  if (payment === 'topup') return t('充值', 'Top up');
  if (payment.action === 'renew') return t('续费订阅', 'Renew subscription');
  if (payment.action === 'upgrade') return t('升级订阅', 'Upgrade subscription');
  return t('选择支付方式', 'Payment method');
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
  const { colors } = useMobileTheme();
  const t = useSettingsText();
  const { action } = checkout;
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
  const description = payment === 'topup' ? t('输入充值金额并确认支付方式。', 'Enter a top-up amount and confirm the payment method.')
    : payment.plan.name + ' · ' + priceLabel(payment.price, display, t);
  const effect = payment !== 'topup' && (payment.action === 'upgrade'
    ? t('升级后更高方案立即生效，未用权益会顺延保留。', 'The higher plan takes effect immediately. Unused entitlement time is carried forward.')
    : payment.action === 'renew' && (payment.startsAfterHigher
      ? t('已购的更高方案到期后，本次续费的方案生效。', 'The renewed plan takes effect after your higher-tier subscription ends.')
      : t('续费会追加当前方案的可用时间。', 'Renewal adds time to the current plan.')));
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
  return <>
    <BillingText muted>{description}</BillingText>
    {effect && <BillingText muted>{effect}</BillingText>}
    {payment === 'topup' && <>
      <BillingText muted>{t(`当前余额 ${currentBalance}`, `Current balance ${currentBalance}`)}</BillingText>
      <SettingInput label={t('充值金额', 'Amount') + ' (' + (inputCurrency === 'CNY' ? '¥' : '$') + ')'}
        value={amount} onChangeText={setAmount} keyboardType="decimal-pad" editable={!action.busy} />
    </>}
    {channels.map((channel) => {
      const checked = selected && channelKey(selected) === channelKey(channel);
      return <Pressable key={channelKey(channel)} accessibilityRole="radio" accessibilityState={{ checked, disabled: action.busy }}
        disabled={action.busy} onPress={() => setChoice(channelKey(channel))}
        style={({ pressed }) => [styles.channel, {
          backgroundColor: checked || pressed ? colors.bubble + '54' : colors.background,
          borderColor: checked ? colors.foreground : colors.border,
        }]}>
        <View style={styles.channelLabel}>
          <BillingText strong>{channel.label}</BillingText>
          {(payment !== 'topup' || validAmount) && <BillingText muted>{providerAmount(channel.provider)}</BillingText>}
        </View>
        {checked && <Check size={16} color={colors.foreground} accessible={false} />}
      </Pressable>;
    })}
    {!channels.length && <BillingText muted>{t('支付渠道未开启', 'Payment methods are disabled.')}</BillingText>}
    <ActionState state={action} />
    <View style={styles.dialogActions}>
      <BillingAction label={t('取消', 'Cancel')} disabled={action.busy} onPress={close} />
      <BillingAction primary label={payment === 'topup' ? t('充值', 'Top up') : t('继续支付', 'Continue payment')}
        disabled={action.busy || !checkout.canStart || !selected || payment === 'topup' && !validAmount} onPress={submit} />
    </View>
  </>;
}

const styles = StyleSheet.create({
  planRow: { flexDirection: 'row', gap: 8 },
  plan: { flex: 1, minWidth: 0, gap: 14, borderRadius: 8, borderWidth: 1, padding: 12 },
  planCompact: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  planTitle: { minWidth: 0, gap: 4 },
  planPrice: { fontSize: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
  planFeatures: { gap: 9 },
  feature: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  channel: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8,
    borderWidth: 1, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 9 },
  channelLabel: { flex: 1, minWidth: 0, gap: 3 },
  dialogActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, paddingTop: 5 },
});
