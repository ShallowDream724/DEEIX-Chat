import type { UpstreamListResponseDoc } from '@deeix/api-contract';
import { Plus, Trash2 } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import { ResourceState, useSettingsText } from '../settings/controls';
import { AdminConfigButton, AdminConfigDialog, AdminConfigField, AdminConfigHint, AdminConfigInput, AdminConfigList, AdminConfigSelect } from './AdminConfigLayout';
import { AdminAction } from './AdminPageControls';
import type { ConfigField, Localized } from './config-schema';

type LimitField = readonly [key: string, unit: 'count' | 'mb' | 'pages', ...label: Localized];
const limitFields: readonly LimitField[] = [
  ["messageFileCount","count","单条消息附件数量","Attachments per message"],
  ["attachmentCount","count","完整请求附件数量","Attachments per request"],
  ["attachmentSingleBytes","mb","单个附件大小","Single attachment"],
  ["attachmentBytes","mb","附件总大小","Total attachment size"],
  ["requestBytes","mb","最终请求体","Final request payload"],
  ["imageCount","count","图片数量","Image count"],
  ["imageSingleBytes","mb","单张图片大小","Single image"],
  ["imageBytes","mb","图片总大小","Total image size"],
  ["nativeCount","count","原生文件数量","Native file count"],
  ["nativeBytes","mb","原生文件总大小","Total native file size"],
  ["pdfSingleBytes","mb","单份 PDF 大小","Single PDF"],
  ["pdfBytes","mb","PDF 总大小","Total PDF size"],
  ["pdfPages","pages","PDF 总页数","PDF pages"],
  ["nonPDFBytes","mb","原生音视频大小","Native audio and video size"],
];

const inputLimitDescriptions: Record<string, Localized> = {
  messageFileCount: ["所选渠道单条消息允许添加的附件总数，包含图片和文件。","Maximum attachments per message on this channel, including images and files."],
  attachmentCount: ["完整请求中的图片与原件总数，包含历史附件。","Maximum images and original files across the complete request, including history."],
  attachmentSingleBytes: ["单张处理后图片或单个文件原件的大小上限，按编码前字节计。","Maximum prepared image or original file size before encoding."],
  attachmentBytes: ["完整请求中处理后图片与文件原件的合计大小，包含历史附件。","Combined prepared image and original file size across the complete request, including history."],
  requestBytes: ["序列化后请求体的上限，包含编码后的附件、文本、工具及其他参数。","Maximum serialized request body, including encoded attachments, text, tools and other parameters."],
  imageCount: ["完整请求中允许携带的图片总数。","Maximum images across the complete request."],
  imageSingleBytes: ["单张处理后图片发送副本的大小上限，按 Base64 编码前字节计。","Maximum prepared image size, measured before Base64 encoding."],
  imageBytes: ["请求中所有处理后图片发送副本的合计大小，按 Base64 编码前字节计。","Combined prepared image size across the request, measured before Base64 encoding."],
  nativeCount: ["直接发送给模型的文件总数，包含 PDF、音频和视频。","Maximum files sent directly to the model, including PDFs, audio and video."],
  nativeBytes: ["直接发送给模型的所有文件的原始大小合计上限。","Combined original size of files sent directly to the model."],
  pdfSingleBytes: ["单份原生 PDF 的原始大小上限。","Maximum original size of one native PDF."],
  pdfBytes: ["请求中所有原生 PDF 的原始大小合计上限。","Combined original size of native PDFs in the request."],
  pdfPages: ["请求中所有原生 PDF 的合计页数上限。","Maximum total pages across native PDFs in the request."],
  nonPDFBytes: ["PDF 以外原生文件的原始大小合计上限。","Combined original size of native files other than PDFs."],
};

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

export function AdminInputLimitsEditor({ session, field, value, disabled, onChange, onInvalid }: {
  session: SessionHost; field: ConfigField; value: string; disabled?: boolean;
  onChange: (value: string) => void; onInvalid: (invalid: boolean) => void;
}) {
  const t = useSettingsText();
  const load = useCallback((signal: AbortSignal) => listUpstreams(session, signal), [session]);
  const upstreams = useSettingsResource(load);
  const [scope, setScope] = useState('');
  const [edits, setEdits] = useState<Record<string, string>>({});
  const config = parseLimitConfig(value);
  const baseline = field.value;
  const saved = parseLimitConfig(baseline);
  const defaults = parseLimitConfig(field.defaultValue ?? '');
  const options = [{ value: '', label: t('系统默认', 'System default') }, ...(upstreams.value ?? [])];
  useEffect(() => { setEdits({}); }, [baseline]);
  for (const id of Object.keys(config?.upstreams ?? {})) {
    if (!options.some((option) => option.value === id)) options.push({ value: id, label: t(`渠道 #${id}`, `Channel #${id}`) });
  }
  const invalid = !config || Object.entries(edits).some(([id, raw]) => {
    const unit = limitFields.find(([key]) => id.endsWith(`:${key}`))?.[1];
    return unit !== undefined && toLimit(raw, unit) === undefined;
  });
  useEffect(() => { onInvalid(invalid); }, [invalid, onInvalid]);

  function update(key: string, unit: LimitField[1], raw: string) {
    setEdits((current) => ({ ...current, [`${scope}:${key}`]: raw }));
    const parsed = toLimit(raw, unit);
    if (!config || parsed === undefined) return;
    const values = { ...(scope ? config.upstreams[scope] : config.defaults), [key]: parsed };
    if (parsed === null) delete values[key];
    if (!scope) onChange(JSON.stringify({ ...config, defaults: values }));
    else {
      const next = { ...config.upstreams };
      if (Object.keys(values).length) next[scope] = values;
      else delete next[scope];
      onChange(JSON.stringify({ ...config, upstreams: next }));
    }
  }

  const scopeLabel = t('配置范围', 'Scope');
  const unlimited = t('不限制', 'Unlimited');
  return <AdminConfigList>
    <AdminConfigField label={scopeLabel}
      detail={t('留空时使用默认上限；设置为 0 表示不限制。', 'Leave blank to inherit the default limit. Set to 0 for no limit.')}
      control={<AdminConfigSelect label={scopeLabel} value={scope} options={options} onChange={setScope}
        disabled={disabled || (!upstreams.value && !upstreams.error)} />} />
    {!upstreams.value && <ResourceState error={upstreams.error} retry={upstreams.retry} />}
    {!config && <AdminConfigHint error>{t('已保存的输入预算配置无效。请修正后重新加载，当前配置未被替换。', 'Saved input budgets are invalid. Fix the configuration and reload. The current configuration has been preserved.')}</AdminConfigHint>}
    {config && limitFields.map(([key, unit, zh, en]) => {
      const label = t(zh, en);
      const current = scope ? config.upstreams[scope]?.[key] : config.defaults[key];
      const original = scope ? saved?.upstreams[scope]?.[key] : saved?.defaults[key];
      const inherited = (scope ? config.defaults[key] : undefined) ?? defaults?.defaults[key];
      const raw = edits[`${scope}:${key}`] ?? formatLimit(current, unit);
      const suffix = unit === 'mb' ? 'MB' : unit === 'pages' ? t('页', 'pages') : t('个', 'items');
      const detail = inputLimitDescriptions[key];
      return <AdminConfigField key={key} label={label} detail={detail && t(...detail)}
        control={<AdminConfigInput label={label} value={raw} suffix={suffix} zeroLabel={unlimited}
          placeholder={inherited === 0 ? unlimited : formatLimit(inherited, unit)} dirty={raw !== formatLimit(original, unit)}
          keyboardType={unit === 'mb' ? 'decimal-pad' : 'number-pad'} editable={!disabled} onChangeText={(next) => update(key, unit, next)} />}>
        {toLimit(raw, unit) === undefined && <AdminConfigHint error>{t('请输入非负整数；MB 最多支持 6 位小数。', 'Enter a non-negative integer. MB supports up to six decimal places.')}</AdminConfigHint>}
      </AdminConfigField>;
    })}
    {config && invalid && <AdminConfigHint error>{t('请先修正所有范围中的无效数值，再保存。', 'Fix invalid values in all scopes before saving.')}</AdminConfigHint>}
  </AdminConfigList>;
}

export function AdminEPayEditor({ label, initial, onApply, onClose }: EditorProps<EPayMethod[]>) {
  const t = useSettingsText();
  const [methods, setMethods] = useState(() => initial.map((method, id) => ({ ...method, id })));
  const nextID = useRef(initial.length);
  const normalized = methods.map(({ name, type }) => ({ name: name.trim(), type: type.trim() }));
  const valid = normalized.length > 0 && normalized.length <= 10 && normalized.every(({ name, type }) =>
    !!name && /^[a-zA-Z0-9_-]{1,32}$/.test(type),
  ) && new Set(normalized.map(({ type }) => type)).size === normalized.length;
  const nameLabel = t('显示名称', 'Display name');
  const typeLabel = t('平台支付类型', 'Provider payment type');

  return <AdminConfigDialog title={label} onClose={onClose} actions={<>
    <AdminConfigButton label={t('取消', 'Cancel')} ghost onPress={onClose} />
    <AdminConfigButton label={t('应用修改', 'Apply changes')} primary disabled={!valid} onPress={() => {
      if (JSON.stringify(normalized) !== JSON.stringify(initial)) onApply(JSON.stringify(normalized));
      onClose();
    }} />
  </>}>
    {methods.map(({ id, name, type }) => <AdminConfigList key={id} inset>
      <AdminConfigField label={nameLabel} control={<AdminConfigInput label={nameLabel} value={name} onChangeText={(value) => {
        setMethods((current) => current.map((item) => item.id === id ? { ...item, name: value } : item));
      }} />} />
      <AdminConfigField label={typeLabel} control={<AdminConfigInput label={typeLabel} value={type} autoCapitalize="none" autoCorrect={false}
        onChangeText={(value) => setMethods((current) => current.map((item) => item.id === id ? { ...item, type: value } : item))} />} />
      <View style={{ alignItems: 'flex-start' }}><AdminAction label={t('移除此方式', 'Remove payment method')} icon={Trash2} danger
        onPress={() => setMethods((current) => current.filter((item) => item.id !== id))} /></View>
    </AdminConfigList>)}
    {!valid && <AdminConfigHint error>{t('请填写显示名称与不同的平台支付类型。类型可使用字母、数字、下划线和连字符。', 'Enter a display name and unique provider type for each method. Types support letters, numbers, underscores, and hyphens.')}</AdminConfigHint>}
    <AdminConfigButton label={t('添加支付方式', 'Add payment method')} icon={Plus} disabled={methods.length >= 10} onPress={() => {
      const id = nextID.current++;
      setMethods((current) => [...current, { id, name: '', type: '' }]);
    }} />
  </AdminConfigDialog>;
}
