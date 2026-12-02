import { IMAGE_PRICING_DISPLAY_FIELDS, emptyImagePricingForm, imagePricingFromForm, imagePricingToForm, parseImagePricing } from '@deeix/core/billing/image-pricing';
import { createSchedulePeriodForm, normalizeSchedulePeriods, parseSchedulePricing, schedulePeriodsToForm, stringifySchedulePricing, WEEKDAY_ORDER } from '@deeix/core/billing/schedule-pricing';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { useSettingsResource } from '../settings/api';
import {
  ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingInput, SettingItem, SettingNote, SettingPicker,
  SettingSwitch, useSettingsText,
} from '../settings/controls';
import { RelationInput, adminRequest } from './AdminResourceForm';
import { asRows, fieldChoices, fieldLabel, isRow, parseChoices } from './admin-resource-data';
import type { AdminRow, LocalLabel, Relation } from './admin-types';

type EditorName = 'rules' | 'imagePricingJSON' | 'tieredPricingJSON' | 'schedulePricingJSON' | 'capabilitiesJSON' | 'policy' | 'headersJSON' | 'protocolDefaultsJSON';
export function supportsStructuredField(name: string): name is EditorName {
  return name === 'rules' || name === 'imagePricingJSON' || name === 'tieredPricingJSON' || name === 'schedulePricingJSON' ||
    name === 'capabilitiesJSON' || name === 'policy' || name === 'headersJSON' || name === 'protocolDefaultsJSON';
}

type EditorProps = { session: SessionHost; value: string; onApply: (value: string) => void };

export function AdminStructuredField({ name, value, session, disabled, onChange }: {
  name: EditorName; value: string; session: SessionHost; disabled?: boolean; onChange: (value: string) => void;
}) {
  const t = useSettingsText();
  const [mode, setMode] = useState<'structured' | 'advanced'>();
  const [raw, setRaw] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const title = t(...fieldLabel(name));
  const close = () => { setMode(undefined); setInvalid(false); };
  function onApply(next: string) { onChange(next); close(); }
  const props = { session, value, onApply };
  return <>
    <SettingItem title={title} detail={value && value !== '[]' && value !== '{}' ? t('已配置', 'Configured') : t('未配置', 'Not configured')}>
      <SettingButton label={t('编辑', 'Edit')} disabled={disabled} onPress={() => setMode('structured')} />
    </SettingItem>
    {mode && <SettingDialog title={title} onClose={close}>
      {mode === 'advanced' ? <>
        <SettingInput label={t('高级 JSON', 'Advanced JSON')} value={raw} onChangeText={(next) => { setRaw(next); setInvalid(false); }}
          multiline autoCapitalize="none" autoCorrect={false} />
        {invalid && <SettingNote error>{t('请检查 JSON 格式。', 'Check the JSON format.')}</SettingNote>}
        <ApplyButton onApply={() => {
          try {
            if (raw.trim()) {
              const parsed: unknown = JSON.parse(raw);
              if (name === 'rules' ? !Array.isArray(parsed) : !isRow(parsed)) throw new Error();
            }
            onApply(raw);
          } catch { setInvalid(true); }
        }} />
      </> : <>
        {name === 'rules' && <RulesEditor {...props} />}
        {name === 'imagePricingJSON' && <ImageEditor {...props} />}
        {name === 'tieredPricingJSON' && <TierEditor {...props} />}
        {name === 'schedulePricingJSON' && <ScheduleEditor {...props} />}
        {name === 'capabilitiesJSON' && <CapabilitiesEditor {...props} />}
        {name === 'policy' && <ModerationEditor {...props} />}
        {name === 'headersJSON' && <HeadersEditor {...props} />}
        {name === 'protocolDefaultsJSON' && <ProtocolDefaultsEditor {...props} />}
        <SettingButton label={t('高级 JSON', 'Advanced JSON')} onPress={() => { setRaw(value); setMode('advanced'); }} />
      </>}
    </SettingDialog>}
  </>;
}

function parse(value: string): unknown {
  try { return JSON.parse(value); } catch { return undefined; }
}

function objectValue(value: string): AdminRow { const parsed = parse(value); return isRow(parsed) ? parsed : {}; }

function ApplyButton({ onApply, disabled }: { onApply: () => void; disabled?: boolean }) {
  const t = useSettingsText();
  return <SettingActions><SettingButton primary label={t('应用', 'Apply')} onPress={onApply} disabled={disabled} /></SettingActions>;
}

const ruleOptions: readonly [string, LocalLabel][] = [
  ['all', ['全部模型', 'All models']], ['vendor', ['模型厂商', 'Model vendor']],
  ['protocol', ['协议', 'Protocol']], ['upstream', ['上游渠道', 'Upstream']],
];
const ruleRelations: Record<string, Relation> = {
  vendor: { path: '/admin/llm/model-vendors', key: 'key', title: 'name', search: 'q', paged: true },
  upstream: { path: '/admin/llm/upstreams', key: 'id', title: 'name', search: 'q', paged: true },
};
function RulesEditor({ session, value, onApply }: EditorProps) {
  const t = useSettingsText();
  const [rows, setRows] = useState(() => asRows(parse(value)));
  const [kind, setKind] = useState('vendor');
  const [operand, setOperand] = useState('');
  const relation = ruleRelations[kind];
  const nextValue = kind === 'all' ? '' : operand;
  const duplicate = rows.some((row) => row.type === kind && row.value === nextValue);
  return <>
    {rows.map((row, index) => <SettingItem key={index} title={t(...(ruleOptions.find(([key]) => key === row.type)?.[1] ?? ['规则', 'Rule']))}
      detail={String(row.value ?? '')}>
      <SettingButton label={t('移除', 'Remove')} danger onPress={() => setRows(rows.filter((_, at) => at !== index))} />
    </SettingItem>)}
    <SettingPicker label={t('匹配条件', 'Matches')} value={kind} onChange={(kind) => { setKind(kind); setOperand(''); }}
      options={ruleOptions.map(([value, name]) => ({ value, label: t(...name) }))} />
    {relation && <RelationInput {...{ session, relation }} draft={{}} label={t('选择匹配项', 'Select match')}
      value={operand} onChange={(next) => setOperand(String(next ?? ''))} />}
    {kind === 'protocol' && <SettingPicker label={t('协议', 'Protocol')} search value={operand} onChange={setOperand}
      options={(fieldChoices({ name: 'protocol', type: 'string' }) ?? []).map(([value, name]) => ({ value, label: t(...name) }))} />}
    <SettingActions><SettingButton label={t('添加规则', 'Add rule')} disabled={duplicate || (kind !== 'all' && (!operand || rows.some((row) => row.type === 'all')))}
      onPress={() => setRows(kind === 'all' ? [{ type: kind, value: '' }] : [...rows, { type: kind, value: operand }])} /></SettingActions>
    <ApplyButton onApply={() => onApply(JSON.stringify(rows))} />
  </>;
}

const imageLabels: Record<string, LocalLabel> = {
  textInput: ['文本输入', 'Text input'], textOutput: ['文本输出', 'Text output'], imageInput: ['图片输入', 'Image input'],
  imageOutput: ['图片输出', 'Image output'], cachedTextInput: ['缓存文本输入', 'Cached text input'], cachedImageInput: ['缓存图片输入', 'Cached image input'],
};
function ImageEditor({ value, onApply }: EditorProps) {
  const t = useSettingsText();
  const [draft, setDraft] = useState(() => imagePricingToForm(parseImagePricing(value)));
  const parsed = imagePricingFromForm(draft);
  return <>
    <SettingSwitch label={t('启用图片 Token 定价', 'Enable image token pricing')} value={draft !== null}
      onChange={(enabled) => setDraft(enabled ? emptyImagePricingForm() : null)} />
    {draft && <SettingNote>{t('单位为美元 / 百万 Token。', 'Prices are USD per million tokens.')}</SettingNote>}
    {draft && IMAGE_PRICING_DISPLAY_FIELDS.map(([field, key]) => <SettingInput key={field} label={t(...imageLabels[key])}
      value={draft[field] ?? ''} onChangeText={(value) => setDraft({ ...draft, [field]: value })} keyboardType="decimal-pad" />)}
    {draft && parsed === undefined && <SettingNote>{t('填入五项必填价格。文本输出价格可以留空。', 'Enter the five required prices. Text output pricing is optional.')}</SettingNote>}
    <ApplyButton disabled={parsed === undefined} onApply={() => onApply(parsed ? JSON.stringify(parsed) : '')} />
  </>;
}

const tierFields = ['upToTokens', 'inputUSDPerMTokens', 'cacheReadUSDPerMTokens', 'cacheWriteUSDPerMTokens', 'outputUSDPerMTokens'] as const;
const tierDefault = Object.fromEntries(tierFields.map((field) => [field, '0']));
function TierEditor({ value, onApply }: EditorProps) {
  const t = useSettingsText();
  const [rows, setRows] = useState<Record<string, string>[]>(() => asRows(objectValue(value).tiers).map((row) =>
    Object.fromEntries(tierFields.map((field) => [field, String(row[field] ?? '0')]))));
  const numbers = rows.map((row) => Object.fromEntries(tierFields.map((field) => [field, row[field].trim() ? Number(row[field]) : NaN])));
  const valid = numbers.every((row, index) => Object.values(row).every((value) => Number.isFinite(value) && value >= 0) &&
    Number.isSafeInteger(row.upToTokens) && (index === numbers.length - 1 ? row.upToTokens === 0
      : row.upToTokens > (numbers[index - 1]?.upToTokens ?? 0)));
  return <>
    <SettingNote>{t('按 Token 上限从低到高填写。最后一档的上限为 0，覆盖其余用量。', 'Enter increasing token thresholds. Set the final threshold to 0 to cover all remaining usage.')}</SettingNote>
    {rows.map((row, index) => <SettingGroup key={index} title={t(`第 ${index + 1} 档`, `Tier ${index + 1}`)}>
      {tierFields.map((key) => <SettingInput key={key}
        label={key === 'upToTokens' ? t('Token 上限', 'Token threshold') : t(...fieldLabel(key))}
        value={row[key]} keyboardType="decimal-pad"
        onChangeText={(value) => setRows(rows.map((current, at) => at === index ? { ...current, [key]: value } : current))} />)}
      <SettingButton label={t('移除该档', 'Remove tier')} danger onPress={() => setRows(rows.filter((_, at) => at !== index))} />
    </SettingGroup>)}
    <SettingActions><SettingButton label={t('添加价格档', 'Add tier')} onPress={() => {
      setRows(!rows.length ? [{ ...tierDefault, upToTokens: '200000' }, tierDefault] : [...rows.slice(0, -1), tierDefault, ...rows.slice(-1)]);
    }} /></SettingActions>
    {!valid && <SettingNote error>{t('请检查档位上限和非负价格。', 'Check the thresholds and non-negative prices.')}</SettingNote>}
    <ApplyButton disabled={!valid} onApply={() => onApply(rows.length ? JSON.stringify({ tiers: numbers }) : '')} />
  </>;
}

const weekdays: readonly LocalLabel[] = [
  ['周日', 'Sun'], ['周一', 'Mon'], ['周二', 'Tue'], ['周三', 'Wed'], ['周四', 'Thu'], ['周五', 'Fri'], ['周六', 'Sat'],
];
function ScheduleEditor({ value, onApply }: EditorProps) {
  const t = useSettingsText();
  const [periods, setPeriods] = useState(() => schedulePeriodsToForm(parseSchedulePricing(value)));
  const { periods: normalized, issues } = normalizeSchedulePeriods(periods);
  return <>
    <SettingNote>{t('时段按服务器当地时间计算，可跨午夜，时段不能重叠。', 'Times follow the server clock. Periods can cross midnight and must not overlap.')}</SettingNote>
    {periods.map((row, index) => {
      const update = (patch: Partial<typeof row>) => setPeriods(periods.map((item) => item.id === row.id ? { ...item, ...patch } : item));
      return <SettingGroup key={row.id} title={t(`计费时段 ${index + 1}`, `Pricing period ${index + 1}`)}>
        <SettingInput label={t('名称', 'Name')} value={row.name} onChangeText={(name) => update({ name })} />
        <SettingActions>{WEEKDAY_ORDER.map((day) => <SettingButton key={day} label={t(...weekdays[day])} primary={row.weekdays.includes(day)}
          onPress={() => update({ weekdays: row.weekdays.includes(day) ? row.weekdays.filter((item) => item !== day) : [...row.weekdays, day] })} />)}</SettingActions>
        <SettingInput label={t('开始时间', 'Start time')} value={row.start} placeholder="09:00" onChangeText={(start) => update({ start })} />
        <SettingInput label={t('结束时间', 'End time')} value={row.end} placeholder="18:00" onChangeText={(end) => update({ end })} />
        <SettingInput label={t('价格倍率（%）', 'Price multiplier (%)')} value={row.ratePercent} keyboardType="number-pad"
          onChangeText={(ratePercent) => update({ ratePercent })} />
        {issues.has(row.id) && <SettingNote error>{t('请检查名称、日期、时段或倍率。', 'Check the name, weekdays, time period, and multiplier.')}</SettingNote>}
        <SettingButton label={t('移除时段', 'Remove period')} danger onPress={() => setPeriods(periods.filter((item) => item.id !== row.id))} />
      </SettingGroup>;
    })}
    <SettingActions><SettingButton label={t('添加时段', 'Add period')} disabled={periods.length >= 32}
      onPress={() => setPeriods([...periods, createSchedulePeriodForm()])} /></SettingActions>
    <ApplyButton disabled={issues.size > 0} onApply={() => onApply(stringifySchedulePricing(normalized))} />
  </>;
}

const modalityNames: readonly [string, LocalLabel][] = [
  ['text', ['文本', 'Text']], ['image', ['图片', 'Image']], ['pdf', ['PDF', 'PDF']],
  ['audio', ['音频', 'Audio']], ['video', ['视频', 'Video']], ['document', ['文档', 'Document']], ['attachment', ['附件', 'Attachment']],
];
const reasoningLevels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
const reasoningFormats = ['openai', 'anthropic_effort', 'anthropic_budget', 'gemini_level', 'gemini_budget', 'qwen', 'toggle'];
const contextAliases = ['contextWindow', 'context_window', 'contextWindowTokens', 'context_window_tokens'];
const outputAliases = ['maxOutputTokens', 'max_output_tokens'];
function readLimit(draft: AdminRow, keys: string[]) {
  return keys.map((key) => draft[key]).find((value) => Number(value) > 0);
}
function CapabilitiesEditor({ value, onApply }: EditorProps) {
  const t = useSettingsText();
  const [draft, setDraft] = useState(() => objectValue(value));
  const [context, setContext] = useState(() => draft._deeixContextWindowMode === 'auto' ? '' : String(readLimit(draft, contextAliases) ?? ''));
  const [output, setOutput] = useState(() => String(readLimit(draft, outputAliases) ?? ''));
  const [reasoning, setReasoning] = useState<AdminRow | null>(() => isRow(draft.reasoning) ? draft.reasoning : null);
  const [modalities, setModalities] = useState<string[] | null>(() => Array.isArray(draft.inputModalities) ? parseChoices(draft.inputModalities) : null);
  const [tab, setTab] = useState('limits');
  const levels = parseChoices(reasoning?.levels);
  const budgets = isRow(reasoning?.budgets) ? reasoning.budgets : {};
  const hasBudget = typeof reasoning?.format === 'string' && (reasoning.format.endsWith('_budget') || reasoning.format === 'qwen');
  const contextValue = Number(context);
  const outputValue = Number(output);
  const limitsValid = (!context || Number.isSafeInteger(contextValue) && contextValue >= 4096 && contextValue <= 16_000_000) &&
    (!output || Number.isSafeInteger(outputValue) && outputValue > 0) && (!context || !output || outputValue < contextValue);
  const reasoningValid = !reasoning || levels.includes(String(reasoning.default)) &&
    (reasoning.format === 'qwen' || !hasBudget || levels.filter((level) => level !== 'none')
      .every((level) => Number.isSafeInteger(Number(budgets[level])) && Number(budgets[level]) > 0));
  const update = (key: string, next: unknown) => setDraft((previous) => ({ ...previous, [key]: next }));
  function apply() {
    const next = { ...draft };
    if (context || draft._deeixContextWindowMode !== 'auto') {
      for (const key of [...contextAliases, '_deeixContextWindowMode']) delete next[key];
      if (context) next.contextWindow = contextValue;
    }
    for (const key of outputAliases) delete next[key];
    if (output) next.maxOutputTokens = outputValue;
    if (modalities) next.inputModalities = modalities;
    else delete next.inputModalities;
    if (reasoning) next.reasoning = {
      ...reasoning, budgets: Object.fromEntries(Object.entries(budgets).filter(([key, value]) => levels.includes(key) && Number(value) > 0)
        .map(([key, value]) => [key, Number(value)])),
    };
    else delete next.reasoning;
    onApply(Object.keys(next).length ? JSON.stringify(next) : '');
  }
  return <>
    {value.trim() && !isRow(parse(value)) && <SettingNote error>{t('已保存的能力格式无效，请先通过高级 JSON 修正。', 'Correct the saved capability data in Advanced JSON.')}</SettingNote>}
    <SettingActions>
      <SettingButton label={t('模型能力', 'Capabilities')} primary={tab === 'limits'} onPress={() => setTab('limits')} />
      <SettingButton label={t('参数', 'Parameters')} primary={tab === 'params'} onPress={() => setTab('params')} />
      <SettingButton label={t('原生工具', 'Native tools')} primary={tab === 'tools'} onPress={() => setTab('tools')} />
    </SettingActions>
    {tab === 'limits' && <>
      <SettingInput label={t('上下文窗口（Token）', 'Context window (tokens)')} value={context} onChangeText={setContext}
        keyboardType="number-pad" placeholder={t('自动', 'Automatic')} />
      <SettingActions>{[64_000, 128_000, 256_000, 500_000, 1_000_000].map((size) => <SettingButton key={size}
        label={size === 1_000_000 ? '1M' : `${size / 1000}K`} onPress={() => setContext(String(size))} />)}</SettingActions>
      <SettingInput label={t('最大输出（Token）', 'Maximum output (tokens)')} value={output} onChangeText={setOutput}
        keyboardType="number-pad" placeholder={t('自动', 'Automatic')} />
      <SettingSwitch label={t('自定义输入类型', 'Customize input modalities')} value={modalities !== null}
        onChange={(custom) => setModalities(custom ? ['text'] : null)} />
      {modalities && modalityNames.map(([key, label]) => <SettingSwitch key={key} label={t(...label)} disabled={key === 'text'}
        value={modalities.includes(key)} onChange={(enabled) => setModalities(enabled ? [...modalities, key] : modalities.filter((item) => item !== key))} />)}
      <SettingSwitch label={t('自定义推理等级', 'Customize reasoning levels')} value={reasoning !== null}
        onChange={(custom) => setReasoning(custom ? { format: 'openai', levels: ['medium'], default: 'medium' } : null)} />
      {reasoning && <>
        <SettingPicker label={t('推理协议', 'Reasoning format')} value={String(reasoning.format)} onChange={(format) => setReasoning({ ...reasoning, format })}
          options={reasoningFormats.map((value) => ({ value, label: value.replace(/_/g, ' ') }))} />
        {reasoningLevels.map((level) => <View key={level}>
          <SettingSwitch label={level} value={levels.includes(level)} onChange={(enabled) => {
            const next = enabled ? [...levels, level] : levels.filter((entry) => entry !== level);
            setReasoning({ ...reasoning, levels: reasoningLevels.filter((entry) => next.includes(entry)),
              default: next.includes(String(reasoning.default)) ? reasoning.default : next.includes('medium') ? 'medium' : next.find((entry) => entry !== 'none') ?? next[0] });
          }} />
          {hasBudget && level !== 'none' && levels.includes(level) && <SettingInput label={t(`${level} 的预算（Token）`, `${level} budget (tokens)`)}
            value={String(budgets[level] ?? '')} keyboardType="number-pad"
            onChangeText={(value) => setReasoning({ ...reasoning, budgets: { ...budgets, [level]: value } })} />}
        </View>)}
        <SettingPicker label={t('默认推理等级', 'Default reasoning level')} value={String(reasoning.default ?? '')}
          onChange={(value) => setReasoning({ ...reasoning, default: value })} options={levels.map((value) => ({ value, label: value }))} />
      </>}
    </>}
    {tab === 'params' && <CapabilityRows value={draft.optionControls} field="optionControls" onChange={(next) => update('optionControls', next)} />}
    {tab === 'tools' && <CapabilityRows value={draft.nativeTools} field="nativeTools" onChange={(next) => update('nativeTools', next)} />}
    {(!limitsValid || !reasoningValid) && <SettingNote error>{t('请检查 Token 限制和推理设置。', 'Check token limits and reasoning settings.')}</SettingNote>}
    <ApplyButton disabled={!limitsValid || !reasoningValid || Boolean(value.trim() && !isRow(parse(value)))} onApply={apply} />
  </>;
}

function CapabilityRows({ value, field, onChange }: {
  value: unknown; field: 'optionControls' | 'nativeTools'; onChange: (rows: AdminRow[]) => void;
}) {
  const t = useSettingsText();
  const tools = field === 'nativeTools';
  const rows = asRows(value);
  const update = (index: number, patch: AdminRow) => onChange(rows.map((item, at) => at === index ? { ...item, ...patch } : item));
  return <>
    {rows.map((row, index) => <SettingGroup key={index} title={String(row.label || row[tools ? 'key' : 'path'] || (tools
      ? t('原生工具', 'Native tool') : t('参数控件', 'Parameter control')))}>
      <SettingInput label={tools ? t('工具标识', 'Tool key') : t('上游参数路径', 'Upstream parameter path')}
        value={String(row[tools ? 'key' : 'path'] ?? '')}
        autoCapitalize="none" onChangeText={(value) => update(index, tools ? { key: value } : { path: value })} />
      <SettingInput label={t('显示名称', 'Display name')} value={String(row.label ?? '')} onChangeText={(label) => update(index, { label })} />
      <SettingInput label={t('说明', 'Description')} value={String(row.description ?? '')} onChangeText={(description) => update(index, { description })} />
      {tools ? <>
        <SettingInput label={t('上游工具类型', 'Upstream tool type')} value={String(row.type ?? '')}
          onChangeText={(type) => update(index, { type, payload: { ...(isRow(row.payload) ? row.payload : {}), type } })} />
        <SettingPicker label={t('选择协议', 'Select protocol')} value="" search
          onChange={(protocol) => update(index, { protocols: [...new Set([...parseChoices(row.protocols), protocol])] })}
          options={(fieldChoices({ name: 'protocol', type: 'string' }) ?? []).map(([value, label]) => ({ value, label: t(...label) }))} />
        {parseChoices(row.protocols).map((protocol) => <SettingItem key={protocol} title={protocol}>
          <SettingButton label={t('移除', 'Remove')} onPress={() => update(index, { protocols: parseChoices(row.protocols).filter((item) => item !== protocol) })} />
        </SettingItem>)}
        <SettingSwitch label={t('启用', 'Enabled')} value={row.enabled === true} onChange={(enabled) => update(index, { enabled })} />
        <SettingSwitch label={t('默认开启', 'Default enabled')} value={row.defaultEnabled === true} onChange={(defaultEnabled) => update(index, { defaultEnabled })} />
      </> : <>
        <SettingPicker label={t('控件类型', 'Control type')} value={String(row.type ?? 'text')} onChange={(type) => update(index, { type })}
          options={[
            { value: 'text', label: t('文本', 'Text') }, { value: 'select', label: t('选项', 'Select') },
            { value: 'number', label: t('数字', 'Number') }, { value: 'boolean', label: t('开关', 'Switch') },
          ]} />
        {row.type === 'select' && <SettingInput label={t('选项（用逗号分隔）', 'Options (comma-separated)')}
          value={parseChoices(row.options).join(',')} onChangeText={(value) => update(index, { options: value.split(',') })}
          autoCapitalize="none" />}
      </>}
      <SettingButton label={t('移除', 'Remove')} danger onPress={() => onChange(rows.filter((_, at) => at !== index))} />
    </SettingGroup>)}
    <SettingActions><SettingButton label={tools ? t('添加工具', 'Add tool') : t('添加参数', 'Add parameter')}
      onPress={() => onChange([...rows, tools ? { key: '', type: '', enabled: true, defaultEnabled: false, protocols: [] } : { path: '', type: 'text' }])} /></SettingActions>
  </>;
}

const policySurfaces: readonly [string, 'text' | 'image', LocalLabel][] = [
  ['inputTextCategories', 'text', ['输入文本', 'Input text']],
  ['outputTextCategories', 'text', ['输出文本', 'Output text']],
  ['inputImageCategories', 'image', ['输入图片', 'Input images']],
  ['outputImageCategories', 'image', ['输出图片', 'Output images']],
];
function ModerationEditor({ session, value, onApply }: EditorProps) {
  const t = useSettingsText();
  const [draft, setDraft] = useState(() => objectValue(value));
  const load = useCallback((signal: AbortSignal) => adminRequest(session, '/admin/content-moderation/config', 'GET', undefined, signal), [session]);
  const result = useSettingsResource(load);
  if (!isRow(result.value)) return <ResourceState error={result.error} retry={result.retry} />;
  const catalog = isRow(result.value.categories) ? result.value.categories : {};
  return <>
    {policySurfaces.map(([key, modality, label]) => {
      const selected = parseChoices(draft[key]);
      const categories = [...new Set([...parseChoices(catalog[modality]), ...selected])];
      return <SettingGroup key={key} title={t(...label)}>
        {categories.map((category) => <SettingSwitch key={category} label={category} value={selected.includes(category)}
          onChange={(enabled) => setDraft({ ...draft, [key]: enabled ? [...selected, category] : selected.filter((item) => item !== category) })} />)}
      </SettingGroup>;
    })}
    <ApplyButton onApply={() => onApply(JSON.stringify(Object.fromEntries(policySurfaces.map(([key]) => [key, parseChoices(draft[key])]))))} />
  </>;
}

function HeadersEditor({ value, onApply }: EditorProps) {
  const t = useSettingsText();
  const [rows, setRows] = useState(() => Object.entries(objectValue(value)).map(([key, value]) => ({ key, value: String(value) })));
  const duplicate = new Set(rows.map((row) => row.key.toLowerCase())).size !== rows.length;
  return <>
    {rows.map((row, index) => <View style={styles.header} key={index}>
      <SettingInput label={t('请求头名称', 'Header name')} value={row.key} autoCapitalize="none"
        onChangeText={(key) => setRows(rows.map((item, at) => at === index ? { ...item, key } : item))} />
      <SettingInput label={t('请求头值', 'Header value')} value={row.value} autoCapitalize="none"
        secureTextEntry={/token|authorization|secret|api-key/i.test(row.key)}
        onChangeText={(value) => setRows(rows.map((item, at) => at === index ? { ...item, value } : item))} />
      <SettingButton label={t('移除', 'Remove')} danger onPress={() => setRows(rows.filter((_, at) => at !== index))} />
    </View>)}
    <SettingActions><SettingButton label={t('添加请求头', 'Add header')} onPress={() => setRows([...rows, { key: '', value: '' }])} /></SettingActions>
    <ApplyButton disabled={duplicate || rows.some((row) => !/^[!#$%&'*+.\^_`|~0-9A-Za-z-]+$/.test(row.key.trim()))}
      onApply={() => onApply(JSON.stringify(Object.fromEntries(rows.map((row) => [row.key.trim(), row.value]))))} />
  </>;
}

function ProtocolDefaultsEditor({ value, onApply }: EditorProps) {
  const t = useSettingsText();
  const [draft, setDraft] = useState(() => objectValue(value));
  const kinds: readonly [string, LocalLabel][] = [
    ['chat', ['对话', 'Chat']], ['image_gen', ['图片生成', 'Image generation']], ['image_edit', ['图片编辑', 'Image editing']],
    ['video_gen', ['视频生成', 'Video generation']], ['video_extension', ['视频延长', 'Video extension']],
  ];
  return <>
    {kinds.map(([kind, name]) => <SettingPicker key={kind} label={t(...name)} value={String(draft[kind] ?? '')}
      onChange={(value) => setDraft((previous) => {
        const next = { ...previous };
        if (value) next[kind] = value;
        else delete next[kind];
        return next;
      })} search options={[
      { value: '', label: t('自动', 'Automatic') },
      ...(fieldChoices({ name: 'protocol', type: 'string' }) ?? []).map(([value, label]) => ({ value, label: t(...label) })),
    ]} />)}
    <ApplyButton onApply={() => onApply(JSON.stringify(draft))} />
  </>;
}

const styles = StyleSheet.create({ header: { gap: 8 } });
