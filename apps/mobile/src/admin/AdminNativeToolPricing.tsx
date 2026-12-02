import { parseImagePricing } from '@deeix/core/billing/image-pricing';
import { useState } from 'react';
import type { SessionHost } from '../session/host';
import { ActionState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingInput, SettingItem, SettingSwitch, useSettingAction, useSettingsText } from '../settings/controls';
import { AdminStructuredField } from './AdminStructuredFields';
import { adminRequest } from './AdminResourceForm';
import { asRows } from './admin-resource-data';
import type { AdminRow } from './admin-types';

export function AdminNativeToolPricing({ session, config, onSaved }: { session: SessionHost; config: AdminRow; onSaved: () => void }) {
  const t = useSettingsText();
  const [open, setOpen] = useState(false);
  return <>
    <SettingItem title={t('原生工具计费', 'Native tool billing')} detail={config.nativeToolBillingEnabled === true ? t('已启用', 'Enabled') : t('已停用', 'Disabled')}>
      <SettingButton label={t('编辑', 'Edit')} onPress={() => setOpen(true)} />
    </SettingItem>
    {open && <ToolPrices {...{ session, config }} onClose={() => setOpen(false)}
      onSaved={() => { setOpen(false); onSaved(); }} />}
  </>;
}

function ToolPrices({ session, config, onClose, onSaved }: { session: SessionHost; config: AdminRow; onClose: () => void; onSaved: () => void }) {
  const t = useSettingsText();
  const [enabled, setEnabled] = useState(config.nativeToolBillingEnabled === true);
  const [selected, setSelected] = useState<string>();
  const [items, setItems] = useState(() => asRows(config.nativeToolPricing).map((item) => ({
    key: String(item.toolKey), label: String(item.label ?? item.toolKey), description: String(item.description ?? ''),
    type: String(item.type ?? ''), original: Number(item.priceNanousd ?? 0), price: String(Number(item.priceNanousd ?? 0) / 1_000_000_000),
    imagePricingJSON: String(item.imagePricingJSON ?? ''),
  })));
  const action = useSettingAction();
  const valid = items.every((item) => item.price.trim() && Number(item.price) >= 0 && Number.isSafeInteger(Math.round(Number(item.price) * 1_000_000_000)));
  const save = () => void action.run(async () => {
    const mode = typeof config.mode === 'string' ? config.mode : 'self';
    const nativeToolPricing = items.map((item) => {
      const priceNanousd = Math.round(Number(item.price) * 1_000_000_000);
      return {
        toolKey: item.key, priceNanousd, unit: 'call', priceLabel: '', imagePricingJSON: item.imagePricingJSON,
        billable: Boolean(parseImagePricing(item.imagePricingJSON)) || priceNanousd > 0,
      };
    });
    await adminRequest(session, '/admin/billing/config', 'PATCH', { mode, nativeToolBillingEnabled: enabled, nativeToolPricing });
    onSaved();
  });
  return <SettingDialog title={t('原生工具价格', 'Native tool pricing')} onClose={() => { if (!action.busy) onClose(); }}>
    <SettingSwitch label={t('启用原生工具计费', 'Enable native tool billing')} value={enabled} onChange={setEnabled} disabled={action.busy} />
    {items.map((item) => selected !== item.key ? <SettingItem key={item.key} title={item.label} detail={`$${item.price}`}>
      <SettingButton label={t('编辑', 'Edit')} disabled={action.busy} onPress={() => setSelected(item.key)} />
    </SettingItem> : <SettingGroup key={item.key} title={item.label}>
      <SettingInput label={t('单次调用（美元）', 'Per call (USD)')} value={item.price} keyboardType="decimal-pad" editable={!action.busy}
        onChangeText={(price) => setItems((rows) => rows.map((row) => row.key === item.key ? { ...row, price } : row))} />
      {(item.key.includes('image') || item.type.includes('image') || item.imagePricingJSON) && <AdminStructuredField name="imagePricingJSON"
        session={session} value={item.imagePricingJSON} disabled={action.busy}
        onChange={(imagePricingJSON) => setItems((rows) => rows.map((row) => row.key === item.key ? { ...row, imagePricingJSON } : row))} />}
      <SettingButton label={t('折叠', 'Collapse')} onPress={() => setSelected(undefined)} />
    </SettingGroup>)}
    <SettingActions>
      <SettingButton label={t('保存价格', 'Save prices')} primary disabled={!valid || action.busy} onPress={save} />
    </SettingActions>
    <ActionState state={action} />
  </SettingDialog>;
}
