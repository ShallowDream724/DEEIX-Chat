import type { UpstreamListResponseDoc } from '@deeix/api-contract';
import { useCallback, useState } from 'react';

import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import {
  ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingInput,
  SettingNote, SettingPicker, useSettingsText,
} from '../settings/controls';
import type { Localized } from './config-schema';

type LimitField = readonly [key: string, unit: 'count' | 'mb' | 'pages', ...label: Localized];
const limitFields: readonly LimitField[] = [
  ['messageFileCount', 'count', '每条消息的附件数量', 'Attachments per message'],
  ['attachmentCount', 'count', '请求的附件总数', 'Total attachments per request'],
  ['attachmentSingleBytes', 'mb', '单个附件大小', 'Size per attachment'],
  ['attachmentBytes', 'mb', '附件总大小', 'Total attachment size'],
  ['requestBytes', 'mb', '编码后请求大小', 'Encoded request size'],
  ['imageCount', 'count', '图片数量', 'Number of images'],
  ['imageSingleBytes', 'mb', '单张图片大小', 'Size per image'],
  ['imageBytes', 'mb', '图片总大小', 'Total image size'],
  ['nativeCount', 'count', '原生文件数量', 'Native file count'],
  ['nativeBytes', 'mb', '原生文件总大小', 'Total native file size'],
  ['pdfSingleBytes', 'mb', '单个 PDF 大小', 'Size per PDF'],
  ['pdfBytes', 'mb', 'PDF 总大小', 'Total PDF size'],
  ['pdfPages', 'pages', 'PDF 总页数', 'Total PDF pages'],
  ['nonPDFBytes', 'mb', '其他原生文件总大小', 'Other native file size'],
];

type Limits = Record<string, number | null>;
type LimitConfig = { defaults: Limits; upstreams: Record<string, Limits> };
type EPayMethod = { name: string; type: string };
type EditorProps<T> = { label: string; initial: T; onApply: (value: string) => void; onClose: () => void };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parse(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}

function validLimitValues(value: unknown): value is Limits {
  return record(value) && Object.entries(value).every(([key, limit]) =>
    limitFields.some(([known]) => known === key) &&
    (limit === null || (typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 0)),
  );
}

export function parseLimitConfig(value: string): LimitConfig | null {
  const config = parse(value);
  if (!record(config) || Object.keys(config).some((key) => key !== 'defaults' && key !== 'upstreams')) return null;
  if (!validLimitValues(config.defaults) || !record(config.upstreams)) return null;
  const upstreams: LimitConfig['upstreams'] = {};
  for (const [key, limits] of Object.entries(config.upstreams)) {
    if (!/^[1-9]\d*$/.test(key) || !validLimitValues(limits)) return null;
    upstreams[key] = limits;
  }
  return { defaults: config.defaults, upstreams };
}

export function parseEPayMethods(value: string): EPayMethod[] | null {
  const methods = parse(value);
  if (!Array.isArray(methods)) return null;
  if (!methods.every((item): item is EPayMethod => record(item) &&
    Object.keys(item).every((key) => key === 'name' || key === 'type') &&
    typeof item.name === 'string' && typeof item.type === 'string')) return null;
  return methods;
}

function toLimit(value: string, unit: LimitField[1]) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const isMB = unit === 'mb';
  if (!(isMB ? /^\d+(?:\.\d{1,6})?$/ : /^\d+$/).test(trimmed)) return undefined;
  const [whole, part = ''] = trimmed.split('.');
  const result = Number(isMB ? `${whole}${part.padEnd(6, '0')}` : whole);
  return Number.isSafeInteger(result) && (isMB || result <= 2_147_483_647) ? result : undefined;
}

function formatLimit(value: number | null | undefined, unit: LimitField[1]) {
  if (value == null) return '';
  if (unit !== 'mb') return String(value);
  const padded = String(value).padStart(7, '0');
  const remainder = padded.slice(-6).replace(/0+$/, '');
  return `${padded.slice(0, -6)}${remainder ? `.${remainder}` : ''}`;
}

async function listUpstreams(session: SessionHost, signal: AbortSignal) {
  const records: { value: string; label: string }[] = [];
  for (let page = 1; ; page++) {
    const { total, results } = await settingRequest<UpstreamListResponseDoc['data']>(
      session, `/admin/llm/upstreams?page=${page}&page_size=100`, 'GET', undefined, signal,
    );
    if (!results?.length) return records;
    records.push(...results.map(({ id, name }) => ({ value: String(id), label: name })));
    if (records.length >= total) return records;
  }
}

export function AdminInputLimitsEditor({ session, label, initial, defaults, onApply, onClose }: EditorProps<LimitConfig> & {
  session: SessionHost; defaults?: LimitConfig | null;
}) {
  const t = useSettingsText();
  const load = useCallback((signal: AbortSignal) => listUpstreams(session, signal), [session]);
  const upstreams = useSettingsResource(load);
  const [scope, setScope] = useState('');
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({});
  const options = [{ value: '', label: t('系统默认', 'System defaults') }, ...(upstreams.value ?? [])];
  for (const id of Object.keys(initial.upstreams)) {
    if (!options.some((option) => option.value === id)) options.push({ value: id, label: t(`渠道 #${id}`, `Channel #${id}`) });
  }
  const existing = scope ? initial.upstreams[scope] ?? {} : initial.defaults;
  const valid = Object.values(edits).every((changes) => limitFields.every(([key, unit]) =>
    changes[key] === undefined || toLimit(changes[key], unit) !== undefined,
  ));

  function apply() {
    const updated = { defaults: { ...initial.defaults }, upstreams: { ...initial.upstreams } };
    for (const [scopeKey, changes] of Object.entries(edits)) {
      const next = scopeKey ? { ...updated.upstreams[scopeKey] } : updated.defaults;
      for (const [key, unit] of limitFields) {
        if (changes[key] === undefined) continue;
        const limit = toLimit(changes[key], unit);
        if (limit == null) delete next[key];
        else next[key] = limit;
      }
      if (scopeKey && Object.keys(next).length) updated.upstreams[scopeKey] = next;
      else if (scopeKey) delete updated.upstreams[scopeKey];
    }
    if (JSON.stringify(updated) !== JSON.stringify(initial)) onApply(JSON.stringify(updated));
    onClose();
  }

  return <SettingDialog title={label} onClose={onClose}>
    <SettingPicker label={t('预算范围', 'Budget scope')} value={scope} options={options} onChange={setScope} search />
    {!upstreams.value && <ResourceState error={upstreams.error} retry={upstreams.retry} />}
    <SettingNote>{t('留空继承默认值，填 0 可移除此项额外上限。', 'Leave blank to inherit. Set 0 to remove the additional limit.')}</SettingNote>
    {limitFields.map(([key, unit, zh, en]) => {
      const inheritedEdit = edits['']?.[key];
      const inherited = scope
        ? (inheritedEdit === undefined ? initial.defaults[key] : toLimit(inheritedEdit, unit)) ?? defaults?.defaults[key]
        : defaults?.defaults[key];
      const suffix = unit === 'mb' ? ' (MB)' : unit === 'pages' ? t('（页）', ' (pages)') : '';
      const value = edits[scope]?.[key] ?? formatLimit(existing[key], unit);
      return <SettingInput key={`${scope}:${key}`} label={`${t(zh, en)}${suffix}`} value={value}
        placeholder={formatLimit(inherited, unit) || t('继承', 'Inherit')}
        keyboardType={unit === 'mb' ? 'decimal-pad' : 'number-pad'}
        onChangeText={(text) => setEdits((current) => ({ ...current, [scope]: { ...current[scope], [key]: text } }))} />;
    })}
    {!valid && <SettingNote error>{t('请输入非负数。大小最多保留 6 位小数，其余限制使用整数。', 'Enter non-negative values. Size limits allow up to six decimal places. Other limits use whole numbers.')}</SettingNote>}
    <SettingActions>
      <SettingButton label={t('应用修改', 'Apply changes')} primary disabled={!valid} onPress={apply} />
      <SettingButton label={t('取消', 'Cancel')} onPress={onClose} />
    </SettingActions>
  </SettingDialog>;
}

export function AdminEPayEditor({ label, initial, onApply, onClose }: EditorProps<EPayMethod[]>) {
  const t = useSettingsText();
  const [methods, setMethods] = useState(initial);
  const normalized = methods.map(({ name, type }) => ({ name: name.trim(), type: type.trim() }));
  const valid = normalized.length > 0 && normalized.length <= 10 && normalized.every(({ name, type }) =>
    !!name && /^[a-zA-Z0-9_-]{1,32}$/.test(type),
  ) && new Set(normalized.map(({ type }) => type)).size === normalized.length;

  return <SettingDialog title={label} onClose={onClose}>
    {methods.map((method, index) => <SettingGroup key={index} title={method.name || t('支付方式', 'Payment method')}>
      <SettingInput label={t('显示名称', 'Display name')} value={method.name} onChangeText={(name) => {
        setMethods((current) => current.map((item, position) => position === index ? { ...item, name } : item));
      }} />
      <SettingInput label={t('平台支付类型', 'Provider payment type')} value={method.type} autoCapitalize="none" autoCorrect={false}
        onChangeText={(type) => setMethods((current) => current.map((item, position) => position === index ? { ...item, type } : item))} />
      <SettingButton label={t('移除此方式', 'Remove payment method')} danger onPress={() => {
        setMethods((current) => current.filter((_, position) => position !== index));
      }} />
    </SettingGroup>)}
    {!valid && <SettingNote error>{t('请填写显示名称与不同的平台支付类型。类型可使用字母、数字、下划线和连字符。', 'Enter a display name and unique provider type for each method. Types support letters, numbers, underscores, and hyphens.')}</SettingNote>}
    <SettingActions>
      <SettingButton label={t('添加支付方式', 'Add payment method')} disabled={methods.length >= 10} onPress={() => {
        setMethods((current) => [...current, { name: '', type: '' }]);
      }} />
      <SettingButton label={t('应用修改', 'Apply changes')} primary disabled={!valid} onPress={() => {
        if (JSON.stringify(normalized) !== JSON.stringify(initial)) onApply(JSON.stringify(normalized));
        onClose();
      }} />
      <SettingButton label={t('取消', 'Cancel')} onPress={onClose} />
    </SettingActions>
  </SettingDialog>;
}
