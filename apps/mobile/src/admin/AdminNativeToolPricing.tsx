import type { BillingConfigDataResponse, BillingConfigRequest } from '@deeix/api-contract';
import {
  emptyImagePricingForm, imagePricingFromForm, imagePricingToForm, parseImagePricing, stringifyImagePricing, type ImagePricingForm,
} from '@deeix/core/billing/image-pricing';
import { CircleHelp, Save } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { settingRequest } from '../settings/api';
import { useSettingAction, useSettingsText, useSettingsToast } from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import {
  AdminConfigButton, AdminConfigCheckbox, AdminConfigDialog, AdminConfigField, AdminConfigHint, AdminConfigInput,
  AdminConfigSectionFrame, AdminConfigSwitch,
} from './AdminConfigLayout';
import { asRows } from './admin-resource-data';
import type { AdminRow, LocalLabel } from './admin-types';

const columns = [
  { key: 'provider', label: ['厂商', 'Provider'] as const, width: 112 },
  { key: 'label', label: ['工具', 'Tool'] as const, width: 180 },
  { key: 'type', label: ['类型', 'Type'] as const, width: 158 },
  { key: 'price', label: ['价格', 'Price'] as const, width: 320 },
] as const;

const imageFields: readonly [keyof ImagePricingForm, LocalLabel][] = [
  ['textInputUSDPerMTokens', ['文本输入', 'Text input']],
  ['textOutputUSDPerMTokens', ['文本输出', 'Text output']],
  ['imageInputUSDPerMTokens', ['图像输入', 'Image input']],
  ['imageOutputUSDPerMTokens', ['图像输出', 'Image output']],
  ['cachedTextInputUSDPerMTokens', ['文本缓存(读)', 'Cached text input']],
  ['cachedImageInputUSDPerMTokens', ['图像缓存(读)', 'Cached image input']],
];

export function AdminImagePriceFields({ value, onChange, disabled, alignEnd }: {
  value: ImagePricingForm | null; onChange: (value: ImagePricingForm | null) => void; disabled?: boolean; alignEnd?: boolean;
}) {
  const t = useSettingsText();
  const invalid = value !== null && Object.values(value).some((item) => item.trim()) && imagePricingFromForm(value) === undefined;
  return <View style={styles.imageForm}>
    <View style={alignEnd ? styles.right : undefined}>
      <AdminConfigCheckbox label={t('区分文本与图像用量', 'Separate text and image usage')} value={value !== null} disabled={disabled}
        onChange={(checked) => onChange(checked ? emptyImagePricingForm() : null)} />
    </View>
    {value && <View style={styles.imageGrid}>
      {imageFields.map(([key, label]) => {
        const name = t(...label) + ' / 1M';
        return <View key={key} style={styles.imageField}>
          <AdminConfigHint>{name}</AdminConfigHint>
          <AdminConfigInput label={name} value={value[key] ?? ''} keyboardType="decimal-pad" editable={!disabled}
            placeholder={key === 'textOutputUSDPerMTokens' ? '0' : undefined} onChangeText={(next) => onChange({ ...value, [key]: next })} />
        </View>;
      })}
    </View>}
    {invalid && <AdminConfigHint error>{t('请填写五项非负价格', 'Enter all five non-negative prices')}</AdminConfigHint>}
  </View>;
}

export function AdminNativeToolPricing({ session, config, onSaved }: { session: SessionHost; config: AdminRow; onSaved: () => void }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const toast = useSettingsToast();
  const [help, setHelp] = useState(false);
  const [enabledDraft, setEnabledDraft] = useState<boolean>();
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [imagePrices, setImagePrices] = useState<Record<string, ImagePricingForm | null>>({});
  const action = useSettingAction();
  const savedEnabled = config.nativeToolBillingEnabled === true;
  const enabled = enabledDraft ?? savedEnabled;
  const pricing = config.nativeToolPricing;
  const items = useMemo(() => asRows(pricing).map((item) => ({
    key: String(item.toolKey), label: String(item.label || item.type || item.toolKey),
    description: String(item.description || item.type || item.toolKey), provider: String(item.provider ?? ''),
    type: String(item.type || item.toolKey), priceNanousd: Number(item.priceNanousd ?? 0),
    imagePricing: imagePricingToForm(parseImagePricing(String(item.imagePricingJSON ?? ''))),
  })), [pricing]);
  const rows = items.map((item) => ({
    ...item, price: prices[item.key] ?? String(item.priceNanousd / 1_000_000_000),
    imageDraft: Object.hasOwn(imagePrices, item.key) ? imagePrices[item.key] : item.imagePricing,
  }));
  const invalid = rows.some(({ price, imageDraft }) => parsePrice(price) === null || imagePricingFromForm(imageDraft) === undefined);
  const changed = invalid || enabled !== savedEnabled || rows.some((item) => parsePrice(item.price) !== item.priceNanousd ||
    stringifyImagePricing(item.imagePricing) !== stringifyImagePricing(item.imageDraft));
  useEffect(() => {
    setEnabledDraft(undefined);
    setPrices({});
    setImagePrices({});
  }, [savedEnabled, pricing]);

  const save = () => void action.run(async () => {
    const { config: current } = await settingRequest<BillingConfigDataResponse>(session, '/admin/billing/config');
    const mode = current.mode === 'period' || current.mode === 'usage' ? current.mode : 'self';
    const nativeToolPricing = rows.map((item) => {
      const priceNanousd = parsePrice(item.price) ?? item.priceNanousd;
      const imagePricingJSON = stringifyImagePricing(item.imageDraft);
      return {
        toolKey: item.key, priceNanousd, unit: 'call', priceLabel: '', imagePricingJSON,
        billable: Boolean(imagePricingJSON) || priceNanousd > 0,
      };
    });
    const payload: BillingConfigRequest = { mode, nativeToolBillingEnabled: enabled, nativeToolPricing };
    await settingRequest<BillingConfigDataResponse>(session, '/admin/billing/config', 'PATCH', payload);
    toast.show(t('原生工具计费已保存', 'Native tool billing saved'));
    onSaved();
  });
  const label = t('原生工具计费', 'Native tool billing');
  const helpTitle = t('计费规则', 'Billing rules');
  return <AdminConfigSectionFrame title={t('工具定价', 'Tool pricing')}
    accessory={<Pressable accessibilityRole="button" accessibilityLabel={helpTitle} hitSlop={8} onPress={() => setHelp(true)}>
      <CircleHelp color={colors.muted} size={14} />
    </Pressable>}
    actions={changed && <AdminConfigButton label={action.busy ? t('保存中', 'Saving…') : t('保存', 'Save')} primary icon={Save}
      disabled={invalid || action.busy} onPress={save} />}>
    <AdminConfigField label={label} inlineControl
      detail={t('开启后，管理员启用的官方原生工具会按下方价格计入账单；自用模式仍只记录用量。', 'When enabled, administrator-enabled official native tools are billed using the prices below. Self-use mode still records usage only.')}
      control={<AdminConfigSwitch label={label} value={enabled} onChange={setEnabledDraft} disabled={action.busy} />} />
    {enabled && <ScrollView horizontal showsHorizontalScrollIndicator keyboardShouldPersistTaps="handled">
      <View>
        <View style={[styles.row, { borderBottomColor: colors.border }]}>
          {columns.map((column) => <View key={column.key} style={[styles.cell, { width: column.width }, column.key === 'price' && styles.right]}>
            <Text style={[styles.heading, { color: colors.foreground }]}>{t(column.label[0], column.label[1])}</Text>
          </View>)}
        </View>
        {rows.map((item) => <View key={item.key} style={[styles.row, { borderBottomColor: colors.border }]}>
          {columns.map((column) => <View key={column.key} style={[styles.cell, { width: column.width }]}>
            {column.key === 'price' ? <View style={styles.price}>
              {(item.type !== 'image_generation' || item.imageDraft === null) && <View style={styles.priceLine}>
                <AdminConfigHint>$</AdminConfigHint>
                <View style={styles.priceInput}><AdminConfigInput label={item.label + ' ' + t('价格', 'price')} value={item.price}
                  right keyboardType="decimal-pad" editable={!action.busy} style={styles.numericInput}
                  onChangeText={(next) => setPrices((current) => ({ ...current, [item.key]: next }))} /></View>
                <AdminConfigHint>{t('/ 次', '/ call')}</AdminConfigHint>
              </View>}
              {(item.type === 'image_generation' || item.imagePricing !== null) &&
                <AdminImagePriceFields value={item.imageDraft} alignEnd disabled={action.busy}
                  onChange={(next) => setImagePrices((current) => ({ ...current, [item.key]: next }))} />}
            </View> : <>
              <Text numberOfLines={1} style={[styles.value, column.key === 'type' && styles.mono,
                { color: column.key === 'label' ? colors.foreground : colors.muted }]}>{item[column.key]}</Text>
              {column.key === 'label' && <Text numberOfLines={1} style={[styles.description, { color: colors.muted }]}>{item.description}</Text>}
            </>}
          </View>)}
        </View>)}
      </View>
    </ScrollView>}
    {action.error && <AdminConfigHint error>{action.error}</AdminConfigHint>}
    {help && <AdminConfigDialog title={helpTitle} maxWidth={360} onClose={() => setHelp(false)}>
      <AdminConfigHint>{t('官方原生工具均按次数计费，设置为 0 时不进行计费。', 'Official native tools are billed per call. Set the price to 0 to disable billing.')}</AdminConfigHint>
      <AdminConfigHint>{t('原生工具定价由管理员统一配置，非自用模式下，将对成功执行的工具调用进行计费，失败调用不计费。', 'Native tool pricing is configured centrally by administrators. Outside self-use mode, only successful tool calls are billed.')}</AdminConfigHint>
    </AdminConfigDialog>}
  </AdminConfigSectionFrame>;
}

function parsePrice(value: string) {
  const price = Number(value.trim());
  const rounded = Math.round(price * 1_000_000_000);
  return price >= 0 && Number.isSafeInteger(rounded) ? rounded : null;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', borderBottomWidth: 1 },
  cell: { justifyContent: 'flex-start', paddingHorizontal: 8, paddingVertical: 6, minHeight: 30 },
  heading: { fontSize: 12, fontWeight: '500', includeFontPadding: false },
  value: { fontSize: 12, lineHeight: 17, includeFontPadding: false },
  mono: { fontFamily: 'monospace' },
  description: { fontSize: 11, lineHeight: 16, includeFontPadding: false },
  right: { alignItems: 'flex-end' },
  price: { gap: 12 },
  priceLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6, minHeight: 28 },
  priceInput: { width: 96 },
  numericInput: { height: 28, fontFamily: 'monospace' },
  imageForm: { gap: 12 },
  imageGrid: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 12 },
  imageField: { flexBasis: '46%', flexGrow: 1, gap: 4 },
});
