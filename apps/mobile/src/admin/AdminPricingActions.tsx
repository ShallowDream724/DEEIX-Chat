import { parseImagePricing } from '@deeix/core/billing/image-pricing';
import { normalizeSchedulePeriods, parseSchedulePricing, schedulePeriodsToForm, stringifySchedulePricing } from '@deeix/core/billing/schedule-pricing';
import { getDocumentAsync } from 'expo-document-picker';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { isAvailableAsync, shareAsync } from 'expo-sharing';
import { Download, FileJson, Upload } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import { clearCacheFile } from '../chat/ui/cache-file';
import type { SessionHost } from '../session/host';
import { ActionState, SettingActions, SettingButton, SettingDialog, SettingInput, SettingItem, SettingNote, useSettingAction, useSettingsText } from '../settings/controls';
import { AdminAction, AdminPopoverAction } from './AdminPageControls';
import { RelationInput, adminRequest } from './AdminResourceForm';
import { asRows, fieldLabel, isRow, parseChoices, responseRows, withQuery } from './admin-resource-data';
import type { AdminRow, Relation } from './admin-types';

const pricingPath = '/admin/billing/model-prices';
const modelPath = '/admin/llm/models';
const modelRelation: Relation = { path: modelPath, title: 'platformModelName', key: 'platformModelName', search: 'q', paged: true };
const prices = ['inputUSDPerMTokens', 'outputUSDPerMTokens', 'cacheReadUSDPerMTokens', 'cacheWriteUSDPerMTokens', 'callUSDPerCall', 'durationUSDPerSecond'];
const pricingModes = ['token', 'call', 'duration', 'tiered'];
const unitFields = ['prompt', 'completion', 'inputCacheRead', 'inputCacheWrite'];
const parse = (raw: unknown) => {
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw) as unknown; } catch { return undefined; }
};

async function listAll(session: SessionHost, path: string): Promise<AdminRow[]> {
  const rows: AdminRow[] = [];
  for (let page = 1; ; page++) {
    const payload = await adminRequest(session, withQuery(path, { page: String(page), page_size: '100' }));
    const items = responseRows(payload);
    rows.push(...items);
    if (!items.length || !(isRow(payload) && Number(payload.total) > rows.length)) return rows;
  }
}

export function exportedPricing(items: AdminRow[]) {
  return Object.fromEntries(items.filter((row) => row.platformModelName).map((item) => {
    const price = Object.fromEntries(prices.map((key) => [key, Number(item[key] ?? 0)]));
    const schedulePricing = parseSchedulePricing(item.schedulePricingJSON);
    const imagePricing = parseImagePricing(item.imagePricingJSON);
    return [String(item.platformModelName), {
      ...price, currency: item.currency || 'USD', isFree: item.isFree === true, pricingMode: item.pricingMode,
      cacheWritePriceBasis: item.cacheWritePriceBasis,
      ...(item.pricingMode === 'tiered' ? { tieredPricing: parse(item.tieredPricingJSON) ?? {} } : {}),
      ...(schedulePricing?.length ? { schedulePricing: { periods: schedulePricing } } : {}), ...(imagePricing ? { imagePricing } : {}),
    }];
  }));
}

type Translate = ReturnType<typeof useSettingsText>;
export function importedPricing(content: string, models: AdminRow[], t: Translate) {
  const payload = parse(content);
  if (!isRow(payload)) throw new Error(t('请选择按平台模型名称组织的定价 JSON 文件。', 'Choose a pricing JSON file keyed by platform model name.'));
  const names = new Map(models.map((model) => [model.platformModelName, model]));
  const valid: AdminRow[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const [rawName, entry] of Object.entries(payload)) {
    const name = rawName.trim();
    const model = names.get(name);
    if (!model || seen.has(name) || !isRow(entry) || !pricingModes.includes(String(entry.pricingMode))) {
      invalid.push(`${rawName} · ${!model ? t('找不到平台模型', 'Unknown platform model') : t('定价格式无效', 'Invalid pricing')}`);
      continue;
    }
    seen.add(name);
    try {
      const mode = entry.pricingMode;
      const amounts = Object.fromEntries(prices.map((key, index) => {
        const applies = index < 4 ? mode === 'token' : index === 4 ? mode === 'call' : mode === 'duration';
        const raw = entry[key];
        const number = applies && raw !== undefined && raw !== null && raw !== '' ? Number(raw) : 0;
        if ((applies && typeof raw === 'boolean') || !Number.isFinite(number) || number < 0) throw new Error(t(...fieldLabel(key)));
        return [key, number];
      }));
      if (mode === 'duration' && !parseChoices(model.kindsJSON).includes('video_gen')) throw new Error(t('按时长计费需要视频生成模型', 'Duration pricing requires a video generation model'));
      const tiers = parse(entry.tieredPricing ?? entry.tieredPricingJSON);
      if (mode === 'tiered' && (!isRow(tiers) || !asRows(tiers.tiers).length)) throw new Error(t('阶梯价格无效', 'Invalid tiered pricing'));
      const rawSchedule = entry.schedulePricing ?? entry.schedulePricingJSON;
      const schedule = parseSchedulePricing(Array.isArray(rawSchedule) ? { periods: rawSchedule } : rawSchedule);
      const normalized = normalizeSchedulePeriods(schedulePeriodsToForm(schedule));
      if ((rawSchedule && !schedule) || normalized.issues.size) throw new Error(t('分时价格无效', 'Invalid scheduled pricing'));
      const image = parseImagePricing(entry.imagePricing ?? entry.imagePricingJSON);
      if (image === undefined) throw new Error(t('图片价格无效', 'Invalid image pricing'));
      const cacheWritePriceBasis = entry.cacheWritePriceBasis;
      if (cacheWritePriceBasis !== undefined && cacheWritePriceBasis !== 'direct' && cacheWritePriceBasis !== 'anthropic_5m') {
        throw new Error(t('缓存写入价格口径无效', 'Invalid cache-write pricing basis'));
      }
      valid.push({
        ...amounts, cacheWritePriceBasis, platformModelName: name, pricingMode: mode, currency: entry.currency || 'USD', isFree: entry.isFree === true,
        imagePricingJSON: mode === 'token' && image ? JSON.stringify(image) : '',
        tieredPricingJSON: mode === 'tiered' ? JSON.stringify(tiers) : '',
        ...(rawSchedule ? { schedulePricingJSON: stringifySchedulePricing(normalized.periods) } : {}),
      });
    } catch (error) {
      invalid.push(`${name} · ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { valid, invalid };
}

export function officialPricingFor(model: string, offer: AdminRow, multiplier: number) {
  if (!model || !isRow(offer.pricing) || !Number.isFinite(multiplier) || multiplier <= 0) return undefined;
  const unit = offer.pricing;
  const amountsFor = (row: AdminRow) => {
    const amounts = unitFields.map((key, index) => {
      const raw = row[key];
      if (raw == null || String(raw).trim() === '') return index < 2 ? NaN : 0;
      const price = Number(raw);
      return Number.isFinite(price) && price >= 0 ? Number((price * 1_000_000 * multiplier).toFixed(6)) : NaN;
    });
    if (!amounts.every(Number.isFinite)) return undefined;
    return Object.fromEntries(prices.slice(0, 4).map((key, index) => [key, amounts[index]]));
  };
  const base = amountsFor(unit);
  if (!base) return undefined;
  const tiers: Array<AdminRow> = [];
  let current = base;
  let previous = 0;
  for (const override of asRows(unit.overrides)) {
    const threshold = Number(override.minPromptTokens);
    const next = amountsFor(override);
    if (!next || !Number.isSafeInteger(threshold) || threshold <= previous) continue;
    tiers.push({ ...current, upToTokens: threshold });
    previous = threshold;
    current = next;
  }
  if (tiers.length) tiers.push({ ...current, upToTokens: 0 });
  const isFree = (tiers.length ? tiers : [base]).every((row) => prices.slice(0, 4).every((field) => row[field] === 0));
  return {
    ...base, platformModelName: model, pricingMode: tiers.length ? 'tiered' : 'token', currency: 'USD', isFree,
    cacheWritePriceBasis: unit.cacheWritePriceBasis, callUSDPerCall: 0, durationUSDPerSecond: 0, imagePricingJSON: '',
    tieredPricingJSON: tiers.length ? JSON.stringify({ tiers }) : '',
  };
}

export function AdminPricingActions({ session, onSaved, compact, renderToolbar }: {
  session: SessionHost; onSaved: () => void; compact: boolean; renderToolbar: (fileActions: ReactNode) => ReactNode;
}) {
  const t = useSettingsText();
  const action = useSettingAction();
  const [preview, setPreview] = useState<ReturnType<typeof importedPricing>>();
  const [completed, setCompleted] = useState<number>();
  const importFile = () => void action.run(async () => {
    const selection = await getDocumentAsync({ type: ['application/json', 'text/plain'], copyToCacheDirectory: true });
    if (selection.canceled) return;
    const file = new File(selection.assets[0].uri);
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error(t('请选择不超过 5 MB 的定价文件。', 'Choose a pricing file of up to 5 MB.'));
      const [content, models] = await Promise.all([file.text(), listAll(session, modelPath)]);
      setCompleted(undefined);
      setPreview(importedPricing(content, models, t));
    } finally { clearCacheFile(file); }
  });
  const exportFile = () => void action.run(async () => {
    if (!await isAvailableAsync()) throw new Error(t('设备当前无法分享文件。', 'Sharing is unavailable on this device.'));
    const items = await listAll(session, pricingPath);
    if (!items.length) throw new Error(t('暂无可导出的定价。', 'No pricing to export.'));
    const folder = new Directory(Paths.cache, `deeix-pricing-${randomUUID()}`);
    folder.create();
    const file = new File(folder, 'model-pricing.json');
    try {
      file.write(JSON.stringify(exportedPricing(items), null, 2));
      await shareAsync(file.uri, { mimeType: 'application/json', dialogTitle: file.name });
    } finally {
      clearCacheFile(file);
      try { folder.delete(); } catch { /* Cache eviction can finish cleanup. */ }
    }
  });
  const apply = () => void action.run(async () => {
    if (!preview) return;
    const errors = [...preview.invalid];
    let count = 0;
    for (const row of preview.valid) {
      try { await adminRequest(session, pricingPath, 'PUT', row); count++; }
      catch (error) { errors.push(`${row.platformModelName} · ${error instanceof Error ? error.message : String(error)}`); }
    }
    setCompleted(count);
    setPreview({ valid: [], invalid: errors });
    if (count) onSaved();
  });
  const fileActions = (close?: () => void) => [
    { label: t('导出模型定价', 'Export model pricing'), icon: Download, run: exportFile },
    { label: t('导入模型定价', 'Import model pricing'), icon: Upload, run: importFile },
  ].map(({ label, icon, run }) => <AdminAction key={label} label={label} icon={icon}
    iconOnly={!close} menuItem={Boolean(close)} variant="toolbar" disabled={action.busy}
    onPress={() => { close?.(); run(); }} />);
  return <>
    {renderToolbar(compact ? <AdminPopoverAction label={t('导入和导出模型定价', 'Import and export model pricing')}
      icon={FileJson} iconOnly variant="toolbar" minWidth={232} disabled={action.busy}>{fileActions}</AdminPopoverAction> : fileActions())}
    {!preview && <ActionState state={action} />}
    {preview && <SettingDialog title={t('导入模型定价', 'Import model pricing')} onClose={() => { if (!action.busy) setPreview(undefined); }}>
      <SettingItem title={completed === undefined ? t('可导入', 'Ready to import') : t('已保存', 'Saved')} detail={String(completed ?? preview.valid.length)} />
      {preview.invalid.map((error, index) => <SettingNote error key={index}>{error}</SettingNote>)}
      {completed === undefined && preview.valid.map((row) => <SettingNote key={String(row.platformModelName)}>{String(row.platformModelName)}</SettingNote>)}
      <SettingActions>
        {completed === undefined && <SettingButton label={t('导入这些价格', 'Import these prices')} primary disabled={action.busy || !preview.valid.length} onPress={apply} />}
        <SettingButton label={t('关闭', 'Close')} disabled={action.busy} onPress={() => setPreview(undefined)} />
      </SettingActions>
      <ActionState state={action} />
    </SettingDialog>}
  </>;
}

export function OfficialPricingEditor({ session, offer, onSaved }: { session: SessionHost; offer: AdminRow; onSaved: () => void }) {
  const t = useSettingsText();
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState('');
  const [multiplier, setMultiplier] = useState('1');
  const action = useSettingAction();
  const payload = officialPricingFor(model, offer, Number(multiplier));
  return <>
    <SettingButton label={t('应用到平台模型', 'Apply to platform model')} onPress={() => setOpen(true)} />
    {open && <SettingDialog title={t('应用官方价格', 'Apply official pricing')} onClose={() => { if (!action.busy) setOpen(false); }}>
      <SettingItem title={t('官方模型', 'Official model')} detail={String(offer.name ?? offer.id ?? '')} />
      <RelationInput session={session} label={t('平台模型', 'Platform model')} relation={modelRelation} draft={{}} value={model}
        onChange={(next) => setModel(String(next ?? ''))} required disabled={action.busy} />
      <SettingInput label={t('价格倍率', 'Price multiplier')} value={multiplier} onChangeText={setMultiplier} keyboardType="decimal-pad" />
      {payload && prices.slice(0, 4).map((field) => <SettingItem key={field} title={t(...fieldLabel(field))} detail={String((payload as AdminRow)[field])} />)}
      <SettingButton label={t('保存价格', 'Save pricing')} primary disabled={!payload || action.busy} onPress={() => {
        if (!payload) return;
        void action.run(async () => { await adminRequest(session, pricingPath, 'PUT', payload); setOpen(false); onSaved(); });
      }} />
      <ActionState state={action} />
    </SettingDialog>}
  </>;
}
