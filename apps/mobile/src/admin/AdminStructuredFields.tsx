import type { ModelOptionPolicyResponse, NativeToolDefinitionResponse } from '@deeix/api-contract';
import { imagePricingFromForm, imagePricingToForm, parseImagePricing } from '@deeix/core/billing/image-pricing';
import { createSchedulePeriodForm, normalizeSchedulePeriods, parseSchedulePricing, schedulePeriodsToForm, stringifySchedulePricing, WEEKDAY_ORDER } from '@deeix/core/billing/schedule-pricing';
import { CodeXml, Copy, Pencil } from 'lucide-react-native';
import { useCallback, useState, type ReactNode } from 'react';
import { StyleSheet, View, type TextInputProps } from 'react-native';
import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import {
  ResourceState, SettingActions, SettingButton, SettingItem, useSettingsText, type SettingOption,
} from '../settings/controls';
import {
  AdminConfigButton, AdminConfigDialog, AdminConfigField, AdminConfigHint as SettingNote, AdminConfigInput, AdminConfigList,
  AdminConfigSectionFrame, AdminConfigSelect, AdminConfigSwitch,
} from './AdminConfigLayout';
import { AdminImagePriceFields } from './AdminNativeToolPricing';
import { AdminModelCapabilityPresets } from './AdminModelCapabilityPresets';
import { AdminModelParameters, applyModelParameters, modelParameters, parametersValid } from './AdminModelParameters';
import { RelationInput, adminRequest } from './AdminResourceForm';
import { asRows, fieldChoices, fieldLabel, isRow, parseChoices } from './admin-resource-data';
import type { AdminRow, LocalLabel, Relation } from './admin-types';

type EditorName = 'rules' | 'imagePricingJSON' | 'tieredPricingJSON' | 'schedulePricingJSON' | 'capabilitiesJSON' | 'policy' | 'headersJSON' | 'protocolDefaultsJSON';
export function supportsStructuredField(name: string): name is EditorName {
  return name === 'rules' || name === 'imagePricingJSON' || name === 'tieredPricingJSON' || name === 'schedulePricingJSON' ||
    name === 'capabilitiesJSON' || name === 'policy' || name === 'headersJSON' || name === 'protocolDefaultsJSON';
}

type EditorProps = { session: SessionHost; value: string; onApply: (value: string) => void };

export function AdminStructuredField({ name, value, session, resourceDraft, disabled, onChange }: {
  name: EditorName; value: string; session: SessionHost; resourceDraft?: AdminRow; disabled?: boolean; onChange: (value: string) => void;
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
    <AdminConfigField label={title}
      detail={value && value !== '[]' && value !== '{}' ? t('已配置', 'Configured') : t('未配置', 'Not configured')}
      control={<AdminConfigButton label={t('编辑', 'Edit')} icon={Pencil} disabled={disabled} onPress={() => setMode('structured')} />} />
    {mode && <AdminConfigDialog title={title} onClose={close} maxWidth={mode === 'advanced' ? 600 : 560} actions={
      mode === 'structured' ? <AdminConfigButton label={t('高级 JSON', 'Advanced JSON')} icon={CodeXml} ghost
        onPress={() => { setRaw(value); setMode('advanced'); }} /> : undefined
    }>
      {mode === 'advanced' ? <>
        <AdminConfigInput label={t('高级 JSON', 'Advanced JSON')} value={raw} onChangeText={(next) => { setRaw(next); setInvalid(false); }}
          multiline autoCapitalize="none" autoCorrect={false} style={styles.advanced} />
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
        {name === 'capabilitiesJSON' && <CapabilitiesEditor {...props} resourceDraft={resourceDraft} />}
        {name === 'policy' && <ModerationEditor {...props} />}
        {name === 'headersJSON' && <HeadersEditor {...props} />}
        {name === 'protocolDefaultsJSON' && <ProtocolDefaultsEditor {...props} />}
      </>}
    </AdminConfigDialog>}
  </>;
}

function parse(value: string): unknown {
  try { return JSON.parse(value); } catch { return undefined; }
}

function objectValue(value: string): AdminRow { const parsed = parse(value); return isRow(parsed) ? parsed : {}; }

function ApplyButton({ onApply, disabled }: { onApply: () => void; disabled?: boolean }) {
  const t = useSettingsText();
  return <View style={styles.apply}><AdminConfigButton primary label={t('应用', 'Apply')} onPress={onApply} disabled={disabled} /></View>;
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

function ImageEditor({ value, onApply }: EditorProps) {
  const [draft, setDraft] = useState(() => imagePricingToForm(parseImagePricing(value)));
  const parsed = imagePricingFromForm(draft);
  return <>
    <AdminImagePriceFields value={draft} onChange={setDraft} />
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
function CapabilitiesEditor({ session, value, onApply, resourceDraft }: EditorProps & { resourceDraft?: AdminRow }) {
  const t = useSettingsText();
  const [draft, setDraft] = useState(() => objectValue(value));
  const [parameters, setParameters] = useState(() => modelParameters(draft));
  const [parametersTouched, setParametersTouched] = useState(false);
  const [toolsTouched, setToolsTouched] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const [invalidSource, setInvalidSource] = useState(Boolean(value.trim() && !isRow(parse(value))));
  const [context, setContext] = useState(() => draft._deeixContextWindowMode === 'auto' ? '' : String(readLimit(draft, contextAliases) ?? ''));
  const [output, setOutput] = useState(() => String(readLimit(draft, outputAliases) ?? ''));
  const [reasoning, setReasoning] = useState<AdminRow | null>(() => isRow(draft.reasoning) ? draft.reasoning : null);
  const [modalities, setModalities] = useState<string[] | null>(() => Array.isArray(draft.inputModalities) ? parseChoices(draft.inputModalities) : null);
  const [tab, setTab] = useState('limits');
  const loadNativeTools = useCallback((signal: AbortSignal) =>
    settingRequest<ModelOptionPolicyResponse>(session, '/settings/model-option-policy', 'GET', undefined, signal), [session]);
  const catalog = useSettingsResource(loadNativeTools, tab === 'tools');
  const protocols = parseChoices(resourceDraft?.protocolsJSON ?? resourceDraft?.protocols);
  const promptCacheSupported = !protocols.length || protocols.some((protocol) => protocol === 'openai_chat_completions' || protocol === 'openai_responses') || isRow(draft.promptCache);
  const isImageModel = parseChoices(resourceDraft?.kindsJSON ?? resourceDraft?.kinds).some((kind) => kind === 'image_gen' || kind === 'image_edit') || isRow(draft.image);
  const promptCache = isRow(draft.promptCache) ? draft.promptCache : {};
  const tools = asRows(draft.nativeTools);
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
  function replace(next: string) {
    const parsed = objectValue(next);
    setDraft(parsed);
    setParameters(modelParameters(parsed));
    setParametersTouched(false);
    setToolsTouched(false);
    setContext(parsed._deeixContextWindowMode === 'auto' ? '' : String(readLimit(parsed, contextAliases) ?? ''));
    setOutput(String(readLimit(parsed, outputAliases) ?? ''));
    setReasoning(isRow(parsed.reasoning) ? parsed.reasoning : null);
    setModalities(Array.isArray(parsed.inputModalities) ? parseChoices(parsed.inputModalities) : null);
    setInvalidSource(false);
    setPresetOpen(false);
  }
  const parametersOK = !parametersTouched || parametersValid(parameters);
  const toolIDs = new Set<string>();
  const enabledTools = tools.filter((tool) => tool.enabled !== false);
  const toolsOK = !toolsTouched || enabledTools.every((tool) => {
    const key = String(tool.key ?? '').trim();
    const payload = nativeToolPayload(tool);
    if (!key || toolIDs.has(key) || !parseChoices(tool.protocols).length || !payload || (!tool.type && !payload.type)) return false;
    toolIDs.add(key);
    return true;
  });
  function apply() {
    const next = { ...draft };
    if (parametersTouched) applyModelParameters(next, parameters);
    if (toolsTouched) {
      if (enabledTools.length) next.nativeTools = enabledTools.map((tool) => ({
        ...tool, key: String(tool.key).trim(), enabled: true, payload: nativeToolPayload(tool),
      }));
      else delete next.nativeTools;
    }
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
    {invalidSource && <SettingNote error>{t('已保存的能力格式无效，请先通过高级 JSON 修正。', 'Correct the saved capability data in Advanced JSON.')}</SettingNote>}
    <AdminConfigButton label={t('复用模板', 'Reuse template')} icon={Copy} ghost onPress={() => setPresetOpen(true)} />
    {presetOpen && <AdminModelCapabilityPresets session={session} resourceDraft={resourceDraft} onApply={replace} onClose={() => setPresetOpen(false)} />}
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
      {isImageModel && <SettingSwitch label={t('图像流式调用', 'Image streaming calls')} value={!isRow(draft.image) || draft.image.stream !== false}
        onChange={(enabled) => setDraft((previous) => {
          const next = { ...previous };
          const image = isRow(next.image) ? { ...next.image } : {};
          if (enabled) delete image.stream;
          else image.stream = false;
          if (Object.keys(image).length) next.image = image;
          else delete next.image;
          return next;
        })} />}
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
    {tab === 'params' && <>
      <AdminModelParameters rows={parameters} onChange={(next) => { setParameters(next); setParametersTouched(true); }} />
      {promptCacheSupported && <PromptCacheFields value={promptCache} onChange={(next) => setDraft((previous) => {
        const result = { ...previous };
        if (Object.keys(next).length) result.promptCache = next;
        else delete result.promptCache;
        return result;
      })} />}
    </>}
    {tab === 'tools' && <>
      <CapabilityRows rows={tools} onChange={(next) => { update('nativeTools', next); setToolsTouched(true); }}
        catalog={catalog.value?.nativeTools ?? []} protocols={protocols} />
      {!catalog.value && <ResourceState error={catalog.error} retry={catalog.retry} />}
    </>}
    {(!limitsValid || !reasoningValid) && <SettingNote error>{t('请检查 Token 限制和推理设置。', 'Check token limits and reasoning settings.')}</SettingNote>}
    {!parametersOK && <SettingNote error>{t('请检查参数路径、选项和锁定参数的默认值。', 'Check parameter paths, options, and default values for locked parameters.')}</SettingNote>}
    {!toolsOK && <SettingNote error>{t('请检查工具标识、工具类型和 Payload JSON。', 'Check tool keys, types, and payload JSON.')}</SettingNote>}
    <ApplyButton disabled={!limitsValid || !reasoningValid || !parametersOK || !toolsOK || invalidSource} onApply={apply} />
  </>;
}

function PromptCacheFields({ value, onChange }: { value: AdminRow; onChange: (value: AdminRow) => void }) {
  const t = useSettingsText();
  const availability = value.enabled === true ? 'enabled' : value.enabled === false ? 'disabled' : 'auto';
  const mode = value.mode === 'explicit' ? 'explicit' : 'implicit';
  const update = (enabled: string, mode: string) => {
    const next = { ...value };
    delete next.retention;
    if (enabled === 'auto') delete next.enabled;
    else next.enabled = enabled === 'enabled';
    if (enabled !== 'disabled' && mode === 'explicit') {
      next.mode = 'explicit';
      next.ttl = '30m';
    } else {
      delete next.mode;
      delete next.ttl;
    }
    onChange(next);
  };
  return <SettingGroup title={t('OpenAI 缓存配置', 'OpenAI cache configuration')}>
    <SettingNote>{t('隐式缓存适用于支持自动缓存的 OpenAI 模型；显式断点仅 GPT-5.6 及后续模型支持。', 'Implicit caching is available on OpenAI models with automatic caching. Explicit breakpoints are available on GPT-5.6 and newer models.')}</SettingNote>
    <SettingPicker label={t('启用策略', 'Availability')} value={availability} onChange={(next) => update(next, mode)} options={[
      { value: 'auto', label: t('自动', 'Automatic') }, { value: 'enabled', label: t('开启', 'Enabled') },
      { value: 'disabled', label: t('关闭', 'Disabled') },
    ]} />
    {availability !== 'disabled' && <SettingPicker label={t('缓存模式', 'Cache mode')} value={mode} onChange={(next) => update(availability, next)} options={[
      { value: 'implicit', label: t('隐式', 'Implicit') }, { value: 'explicit', label: t('显式（GPT-5.6+）', 'Explicit (GPT-5.6+)') },
    ]} />}
    {availability !== 'disabled' && mode === 'explicit' && <AdminConfigField label={t('缓存时长', 'Cache duration')}
      control={<SettingNote>30m</SettingNote>} />}
  </SettingGroup>;
}

function nativeToolPayload(tool: AdminRow): AdminRow | undefined {
  if (typeof tool.payload === 'string' && tool.payload.trim()) {
    const parsed = parse(tool.payload);
    return isRow(parsed) ? parsed : undefined;
  }
  return isRow(tool.payload) ? tool.payload : {};
}

function CapabilityRows({ rows, catalog, protocols, onChange }: {
  rows: AdminRow[]; catalog: NativeToolDefinitionResponse[]; protocols: string[]; onChange: (rows: AdminRow[]) => void;
}) {
  const t = useSettingsText();
  const allProtocols = (fieldChoices({ name: 'protocol', type: 'string' }) ?? []).map(([value, label]) => ({ value, label: t(...label) }));
  const known = new Set(rows.map((item) => item.key));
  const choices = new Map<string, { entry: NativeToolDefinitionResponse; protocols: Set<string> }>();
  for (const entry of catalog) {
    if (known.has(entry.toolKey)) continue;
    const group = choices.get(entry.toolKey);
    if (group) group.protocols.add(entry.protocol);
    else choices.set(entry.toolKey, { entry, protocols: new Set([entry.protocol]) });
  }
  const recommended = (allowed: ReadonlySet<string>) => protocols.some((item) => allowed.has(item));
  const options = [...choices.values()].sort((left, right) => Number(recommended(right.protocols)) - Number(recommended(left.protocols)))
    .map(({ entry }) => ({ value: entry.toolKey, label: [entry.provider, entry.label || entry.type || entry.toolKey].filter(Boolean).join(' · ') }));
  const update = (index: number, patch: AdminRow) => onChange(rows.map((item, at) => at === index ? { ...item, ...patch } : item));
  return <>
    <SettingNote>{t('配置该模型允许使用的官方原生工具；只有管理员在这里开启的官方工具才会进入会话配置。', 'Configure the official native tools available to this model. Tools enabled here can be selected in conversations.')}</SettingNote>
    {!!options.length && <SettingPicker label={t('添加官方原生工具', 'Add official native tool')} value="" search options={options} onChange={(key) => {
      const chosen = choices.get(key);
      if (!chosen) return;
      const { entry } = chosen;
      onChange([...rows, { key, protocols: [...chosen.protocols], provider: entry.provider, type: entry.type,
        label: entry.label, description: entry.description, payload: entry.payload, enabled: true, defaultEnabled: entry.defaultEnabled }]);
    }} />}
    {rows.map((row, index) => <SettingGroup key={index} title={String(row.label || row.key || t('自定义官方工具', 'Custom official tool'))}>
      <SettingInput label={t('工具 Key', 'Tool key')} value={String(row.key ?? '')} autoCapitalize="none" onChangeText={(key) => update(index, { key })} />
      <SettingInput label={t('厂商', 'Provider')} value={String(row.provider ?? '')} onChangeText={(provider) => update(index, { provider })} />
      <SettingInput label={t('显示名称', 'Display name')} value={String(row.label ?? '')} onChangeText={(label) => update(index, { label })} />
      <SettingInput label={t('说明', 'Description')} value={String(row.description ?? '')} onChangeText={(description) => update(index, { description })} />
      <SettingInput label={t('上游工具类型', 'Upstream tool type')} value={String(row.type ?? '')} onChangeText={(type) => update(index, { type })} />
      <SettingPicker label={t('适用协议', 'Protocols')} value="" search onChange={(protocol) => {
        update(index, { protocols: [...new Set([...parseChoices(row.protocols), protocol])] });
      }} options={allProtocols} />
      {parseChoices(row.protocols).map((protocol) => <SettingItem key={protocol} title={allProtocols.find((item) => item.value === protocol)?.label ?? protocol}>
        <SettingButton label={t('移除', 'Remove')} onPress={() => update(index, { protocols: parseChoices(row.protocols).filter((item) => item !== protocol) })} />
      </SettingItem>)}
      <SettingInput label="Payload JSON" value={typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload ?? {}, null, 2)}
        multiline autoCapitalize="none" autoCorrect={false} style={styles.monoInput} onChangeText={(payload) => update(index, { payload })} />
      <SettingSwitch label={t('启用', 'Enabled')} value={row.enabled === true} onChange={(enabled) => update(index, { enabled })} />
      <SettingSwitch label={t('默认开启', 'Default enabled')} value={row.defaultEnabled === true} onChange={(defaultEnabled) => update(index, { defaultEnabled })} />
      <SettingButton label={t('移除', 'Remove')} danger onPress={() => onChange(rows.filter((_, at) => at !== index))} />
    </SettingGroup>)}
    <SettingActions><SettingButton label={t('自定义官方工具', 'Custom official tool')}
      onPress={() => onChange([...rows, { key: '', type: '', payload: {}, enabled: true, defaultEnabled: false, protocols: [] }])} /></SettingActions>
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
  const [presetIssue, setPresetIssue] = useState('');
  const duplicate = new Set(rows.map((row) => row.key.trim().toLowerCase())).size !== rows.length;

  function insertPreset(id: string) {
    const preset = headerPresets.find((option) => option.id === id);
    if (!preset) return;
    const current = new Map(rows.map((row) => [row.key.trim().toLowerCase(), row.value]));
    if (id === 'affinity' && preset.values.some(([key, value]) => current.has(key.toLowerCase()) && current.get(key.toLowerCase()) !== value)) {
      setPresetIssue(t('已有同名请求头且值不同。', 'A header with the same name already has a different value.'));
      return;
    }
    const additions = preset.values.flatMap(([key, value]) => current.has(key.toLowerCase()) ? [] : [{ key, value }]);
    setPresetIssue(additions.length ? '' : t('所选请求头已存在。', 'The selected headers already exist.'));
    if (additions.length) setRows((previous) => [...previous, ...additions]);
  }

  return <>
    <SettingPicker label={t('快速填充请求头', 'Quick fill headers')} value=""
      options={headerPresets.map(({ id, label }) => ({ value: id, label: t(...label) }))} onChange={insertPreset} />
    {presetIssue && <SettingNote>{presetIssue}</SettingNote>}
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

const headerPresets: readonly { id: string; label: LocalLabel; values: readonly (readonly [string, string])[] }[] = [
  { id: 'conversation', label: ['会话 ID', 'Conversation ID'], values: [['X-Conversation-Id', '${DEEIX_CONVERSATION_ID}']] },
  { id: 'session', label: ['会话认证 ID', 'Session ID'], values: [['X-Session-Id', '${DEEIX_SESSION_ID}']] },
  { id: 'request', label: ['请求 ID', 'Request ID'], values: [['X-Request-Id', '${DEEIX_REQUEST_ID}']] },
  { id: 'openai', label: ['OpenAI 客户端请求 ID', 'OpenAI client request ID'], values: [['X-Client-Request-Id', '${DEEIX_UPSTREAM_REQUEST_ID}']] },
  { id: 'affinity', label: ['Codex 兼容会话亲和请求头', 'Codex-compatible affinity headers'], values: [
    ['session-id', '${DEEIX_SESSION_ID}'], ['thread-id', '${DEEIX_CONVERSATION_ID}'], ['x-client-request-id', '${DEEIX_CONVERSATION_ID}'],
  ] },
];

const defaultProtocols: readonly [key: string, title: LocalLabel, choices: readonly string[]][] = [
  ['chat', ['对话', 'Chat'], ['openai_chat_completions', 'openai_responses', 'deepseek_responses', 'anthropic_messages',
    'google_generate_content', 'gemini_interactions', 'xai_responses', 'openrouter_chat_completions', 'openrouter_responses', 'chat01_chat_completions']],
  ['audio', ['音频', 'Audio'], ['openai_chat_completions', 'openai_responses', 'anthropic_messages', 'google_generate_content',
    'xai_responses', 'openrouter_chat_completions', 'openrouter_responses']],
  ['image_gen', ['图片生成', 'Image generation'], ['openai_image_generations', 'google_image_generation', 'gemini_interactions', 'xai_image', 'openrouter_images']],
  ['image_edit', ['图片编辑', 'Image editing'], ['openai_image_edits', 'google_image_generation', 'gemini_interactions', 'xai_image_edits', 'openrouter_images']],
  ['video_gen', ['视频生成', 'Video generation'], ['openai_video_generations', 'gemini_interactions', 'xai_video']],
  ['video_extension', ['视频延长', 'Video extension'], ['xai_video_extensions']],
];

function ProtocolDefaultsEditor({ value, onApply }: EditorProps) {
  const t = useSettingsText();
  const [draft, setDraft] = useState(() => objectValue(value));
  const labels = new Map(fieldChoices({ name: 'protocol', type: 'string' }) ?? []);
  return <>
    {defaultProtocols.map(([kind, name, choices]) => {
      const current = typeof draft[kind] === 'string' ? draft[kind] : '';
      const protocolChoices = current && !choices.includes(current) ? [...choices, current] : choices;
      return <SettingPicker key={kind} label={t(...name)} value={current}
        onChange={(value) => setDraft((previous) => {
          const next = { ...previous };
          if (value) next[kind] = value;
          else delete next[kind];
          return next;
        })} options={[
        { value: '', label: t('系统默认', 'System default') },
        ...protocolChoices.map((value) => {
          const label = labels.get(value);
          return { value, label: label ? t(...label) : value };
        }),
      ]} />;
    })}
    <SettingNote>{t('新增路由时按模型类型选择默认协议。', 'Choose a default protocol by model kind when adding routes.')}</SettingNote>
    <ApplyButton onApply={() => onApply(JSON.stringify(draft))} />
  </>;
}

function SettingInput(props: TextInputProps & { label: string }) {
  return <AdminConfigField label={props.label} stacked control={<AdminConfigInput {...props} />} />;
}

function SettingPicker({ label, ...props }: {
  label: string; value: string; options: readonly SettingOption[]; onChange: (value: string) => void; search?: boolean;
}) {
  return <AdminConfigField label={label} control={<AdminConfigSelect label={label} {...props} />} />;
}

function SettingSwitch({ label, ...props }: {
  label: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean;
}) {
  return <AdminConfigField label={label} control={<AdminConfigSwitch label={label} {...props} />} />;
}

function SettingGroup({ title, children }: { title: string; children: ReactNode }) {
  return <AdminConfigSectionFrame title={title}><AdminConfigList inset>{children}</AdminConfigList></AdminConfigSectionFrame>;
}

const styles = StyleSheet.create({
  header: { gap: 8 },
  apply: { alignItems: 'flex-end' },
  monoInput: { fontFamily: 'monospace' },
  advanced: { height: 260, fontFamily: 'monospace' },
});
