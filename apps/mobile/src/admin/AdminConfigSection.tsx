import type { ModelResponse, PatchItem, SettingsPatchSettingsRequest } from '@deeix/api-contract';
import { useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { readData, type SessionHost } from '../session/host';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { settingRequest, useSettingsResource } from '../settings/api';
import {
  ActionState, ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup,
  SettingInput, SettingItem, SettingNote, SettingPicker, SettingSwitch, useSettingAction, useSettingsText,
} from '../settings/controls';
import { AdminEPayEditor, AdminInputLimitsEditor, parseEPayMethods, parseLimitConfig } from './AdminStructuredConfig';
import {
  getConfigGroups, isAvailableChatModel, modelDefaults, multiChoices, resolveConfigGroups, selectChoices,
  type ConfigField, type Localized, type SettingItem as ServerSettingItem, type SettingsGrouped,
} from './config-schema';

const settingsPath = '/admin/settings';
const readOnlyFields = new Set(['file.embedding_model_signature']);
const megabyteFields = new Set([
  'storage.user_storage_quota_bytes', 'storage.max_upload_file_bytes', 'file.image_max_bytes',
  'file.doc_max_bytes', 'file.audio_max_bytes', 'file.video_max_bytes', 'file.generated_image_max_bytes',
  'file.file_full_context_max_bytes',
]);
const decimalFields = new Set([
  'billing.prepaid_amount_usd', 'billing.usd_to_cny_rate', 'chat.rag_min_similarity',
  'speech.asr_cny_per_hour', 'speech.tts_cny_per_10000_characters',
]);
const multilineFields = new Set([
  'auth.email_registration_allowed_domains', 'file.allowed_mime_types', 'personal_provider.blocked_hosts',
  'speech.mimo_style',
]);
const fieldHelp: Record<string, Localized> = {
  'auth.email_registration_allowed_domains': ['每行或逗号分隔，留空允许所有域名。', 'Separate domains by line breaks or commas. Leave blank to allow all domains.'],
  'auth.login_max_failures': ['设为 0 可关闭锁定。', 'Set to 0 to disable lockouts.'],
  'auth.login_lock_minutes': ['设为 0 可关闭锁定。', 'Set to 0 to disable lockouts.'],
  'billing.prepaid_amount_usd': ['设为 0 时，根据剩余并发槽位分配可用预算。', 'Set to 0 to allocate available budget across remaining request slots.'],
  'billing.native_tool_pricing_json': ['按工具标识配置纳美元单价、计费单位、价格说明和是否计费。', 'Configure nanodollar prices, billing units, price labels, and billable status by tool identifier.'],
  'billing.epay_types': ['为每种支付方式填写名称（name）和平台类型（type）。', 'Provide the name and provider type for each payment method.'],
  'chat.vision_inspect_model': ['选择已启用、有可用渠道且支持图像输入的聊天模型。', 'Choose an active chat model with an enabled source and image input.'],
  'chat.context_compact_trigger_percent': ['设为 0 可关闭按 Token 预算触发的压缩。', 'Set to 0 to disable token-budget-based compaction.'],
  'chat.conversation_title_prompt': ['用 {{MESSAGES}} 插入对话消息。留空使用内置提示词。', 'Use {{MESSAGES}} to insert chat messages. Leave blank for the built-in prompt.'],
  'chat.conversation_labels_prompt': ['用 {{MESSAGES}} 插入对话消息。留空使用内置提示词。', 'Use {{MESSAGES}} to insert chat messages. Leave blank for the built-in prompt.'],
  'chat.default_system_prompt': ['对所有聊天任务生效。留空则不注入。', 'Applies to chat tasks. Leave blank to skip injection.'],
  'chat.skills_prompt': ['留空使用内置提示词。', 'Leave blank for the built-in prompt.'],
  'chat.compact_system_prompt': ['支持 {{FROM_TURN}} 和 {{TO_TURN}}。留空使用内置提示词。', 'Supports {{FROM_TURN}} and {{TO_TURN}}. Leave blank for the built-in prompt.'],
  'chat.compact_light_prompt': ['支持 {{FROM_TURN}} 和 {{TO_TURN}}。留空使用内置提示词。', 'Supports {{FROM_TURN}} and {{TO_TURN}}. Leave blank for the built-in prompt.'],
  'chat.model_option_allowed_paths': ['按协议填写参数路径。默认规则应用于所有协议。', 'List option paths by protocol. Default rules apply to all protocols.'],
  'chat.model_option_denied_paths': ['按协议填写参数路径。默认规则应用于所有协议。', 'List option paths by protocol. Default rules apply to all protocols.'],
  'file.input_limits': ['填写系统默认值和渠道覆盖。0 表示不追加上限，留空继承。', 'Set default limits and per-channel overrides. Zero adds no limit. Blank values inherit.'],
  'file.image_max_bytes': ['留空继承默认附件大小。', 'Leave blank to inherit the default attachment size.'],
  'file.doc_max_bytes': ['留空继承默认附件大小。', 'Leave blank to inherit the default attachment size.'],
  'file.audio_max_bytes': ['留空或设为 0 可继承默认附件大小。', 'Leave blank or set to 0 to inherit the default attachment size.'],
  'file.video_max_bytes': ['留空或设为 0 可继承默认附件大小。', 'Leave blank or set to 0 to inherit the default attachment size.'],
  'file.image_max_dimension': ['设为 0 时保留原始尺寸。', 'Set to 0 to keep original dimensions.'],
  'file.allowed_mime_types': ['使用英文逗号分隔。', 'Use commas to separate MIME types.'],
  'file.file_full_context_max_bytes': ['留空或设为 0 取消大小上限。', 'Leave blank or set to 0 for no size limit.'],
  'file.full_context_max_tokens': ['留空或设为 0 取消 Token 上限。', 'Leave blank or set to 0 for no token limit.'],
  'storage.user_storage_quota_bytes': ['设为 0 时不限制用户存储。', 'Set to 0 for unlimited storage.'],
  'personal_provider.blocked_hosts': ['每行或逗号分隔，支持 *.example.com 匹配子域名。', 'Separate hosts by line breaks or commas. Use *.example.com to match subdomains.'],
};

type Draft = Record<string, { value: string; clear?: true }>;
type Translate = ReturnType<typeof useSettingsText>;
type ValidationDetails = { field?: string; fields?: string[]; rule?: string; param?: string };

export function hasAdminConfig(section: string) {
  return Boolean(getConfigGroups(section));
}

export function AdminConfigSection({ session, section }: { session: SessionHost; section: string }) {
  return hasAdminConfig(section)
    ? <ConfigEditor key={`${session.origin}:${session.sessionID}:${section}`} session={session} section={section} />
    : null;
}

async function loadModels(session: SessionHost, signal: AbortSignal) {
  const models: ModelResponse[] = [];
  for (let page = 1; ; page++) {
    const { results, total } = await settingRequest<{ results?: ModelResponse[]; total?: number }>(
      session, `/admin/llm/models?page=${page}&page_size=100&only_active=true&sort=sortOrder_asc`, 'GET', undefined, signal,
    );
    if (!results?.length) return models;
    models.push(...results);
    if (models.length >= (total ?? models.length)) return models;
  }
}

function ConfigEditor({ session, section }: { session: SessionHost; section: string }) {
  const t = useSettingsText();
  const capabilities = useMobileCapabilities(session);
  const load = useCallback(async (signal: AbortSignal): Promise<SettingsGrouped> => {
    const namespace = getConfigGroups(section)?.[0]?.namespace;
    if (!namespace || section === 'files') return settingRequest(session, settingsPath, 'GET', undefined, signal);
    const items = await settingRequest<ServerSettingItem[]>(session, `${settingsPath}/${namespace}`, 'GET', undefined, signal);
    return { [namespace]: items };
  }, [section, session]);
  const data = useSettingsResource(load);
  const loadModelOptions = useCallback((signal: AbortSignal) => loadModels(session, signal), [session]);
  const modelData = useSettingsResource(loadModelOptions, section === 'vision' || section === 'conversation');
  const modelOptions = useMemo(() => {
    const options = new Map<string, { value: string; label: string }>();
    for (const model of modelData.value ?? []) {
      const name = model.platformModelName?.trim();
      if (name && isAvailableChatModel(model, section === 'vision')) options.set(name, { value: name, label: name });
    }
    return [...options.values()];
  }, [modelData.value, section]);
  const [saved, setSaved] = useState<SettingsGrouped>();
  const [draft, setDraft] = useState<Draft>({});
  const [saveGroup, setSaveGroup] = useState<string>();
  const saving = useSettingAction();
  const settings = saved ?? data.value;
  const groups = useMemo(() => resolveConfigGroups(section, settings ?? {}), [section, settings]);
  const fields = groups.flatMap((group) => group.fields);

  function valueFor(field: ConfigField) {
    return draft[field.id]?.value ?? initialValue(field);
  }

  function update(field: ConfigField, value: string, clear?: true) {
    setDraft((current) => {
      const next = { ...current };
      if (clear || (field.sensitive ? value.trim() : value !== initialValue(field))) next[field.id] = { value, clear };
      else delete next[field.id];
      return next;
    });
  }

  const liveValue = (id: string) => {
    const field = fields.find((item) => item.id === id);
    return field ? valueFor(field) : '';
  };
  const visionEnabled = section === 'vision' && checkedValue(liveValue('chat.vision_inspect_enabled'));
  const visionModel = liveValue('chat.vision_inspect_model');
  const visionConfigured = modelOptions.some((option) => option.value === visionModel);
  const modelRequired = visionEnabled && !visionConfigured;
  const hasVisionScenario = ['chat.vision_suggestions_enabled', 'chat.vision_questions_enabled']
    .some((id) => checkedValue(liveValue(id)));
  const isLocked = (id: string) => (id.startsWith('desktop.') && !capabilities.desktopDownload) ||
    (!capabilities.billingGating && (id === 'billing.mode' || id === 'billing.payment_providers'));
  const dirtyFields = fields.filter((field) => draft[field.id] && !isLocked(field.id));

  async function save(group: string) {
    setSaveGroup(group);
    await saving.run(async () => {
      const items = dirtyFields.map((field): PatchItem => {
        const change = draft[field.id];
        return change.clear ? { namespace: field.namespace, key: field.key, clear: true }
          : { namespace: field.namespace, key: field.key, value: validatedValue(field, change.value, t) };
      });
      const body: SettingsPatchSettingsRequest = { items };
      const response = await session.request(`/api/v1${settingsPath}`, { method: 'PATCH', body: JSON.stringify(body) });
      if (!response.ok) {
        const error = await response.json().catch(() => null) as { details?: ValidationDetails } | null;
        throw new Error(patchMessage(response.status, error?.details, fields, t));
      }
      const confirmed = await readData<SettingsGrouped>(response);
      setSaved(confirmed);
      setDraft({});
    }, t('配置已保存。', 'Settings saved.'));
  }

  if (!settings) return <ResourceState error={data.error} retry={data.retry} />;
  if (!groups.length) return <SettingNote>{t('当前服务未提供此处的配置项。', 'This server provides no settings for this section.')}</SettingNote>;

  return <View style={styles.section}>
    {groups.map(({ title, fields: currentFields }) => {
      const groupDirty = currentFields.some((field) => dirtyFields.includes(field));
      const otherChanges = groupDirty && dirtyFields.some((field) => !currentFields.includes(field));
      return <SettingGroup key={title[1]} title={t(...title)}>
        {currentFields.map((field) => <ConfigFieldControl key={field.id} session={session} field={field}
          value={valueFor(field)} clear={draft[field.id]?.clear} disabled={saving.busy || isLocked(field.id)}
          locked={isLocked(field.id)} models={modelOptions} modelResource={modelData} onChange={(value, clear) => update(field, value, clear)} />)}
        {currentFields.some((field) => field.id === 'chat.vision_inspect_model') && modelRequired && modelData.value &&
          <SettingNote error>{visionModel
            ? t('已保存的模型不可用，请选择其他模型。', 'The saved model is unavailable. Select another model.')
            : t('启用拍照分析前请选择模型。', 'Select a model before enabling camera analysis.')}</SettingNote>}
        {currentFields.some((field) => field.id === 'chat.vision_questions_enabled') && visionEnabled && !hasVisionScenario &&
          <SettingNote>{t('请开启至少一种拍照场景，用户才能使用图像分析。', 'Enable at least one camera scenario to make image analysis available.')}</SettingNote>}
        {groupDirty && <SettingActions>
          <SettingButton label={otherChanges ? t('保存全部配置', 'Save all settings') : t('保存配置', 'Save settings')} primary
            disabled={saving.busy || modelRequired} onPress={() => { void save(title[1]); }} />
          <SettingButton label={t('撤销更改', 'Discard changes')} disabled={saving.busy} onPress={() => {
            setSaveGroup(undefined);
            setDraft((current) => {
              const next = { ...current };
              for (const field of currentFields) delete next[field.id];
              return next;
            });
          }} />
        </SettingActions>}
        {saveGroup === title[1] && <ActionState state={saving} />}
      </SettingGroup>;
    })}
  </View>;
}

function ConfigFieldControl({ session, field, value, clear, locked, disabled, models, modelResource, onChange }: {
  session: SessionHost; field: ConfigField; value: string; clear?: true; disabled: boolean; locked: boolean;
  models: { value: string; label: string }[];
  modelResource: { value?: ModelResponse[]; error?: string; retry: () => void };
  onChange: (value: string, clear?: true) => void;
}) {
  const t = useSettingsText();
  const label = t(...field.label);
  const hint = fieldHelp[field.id];
  const detail = locked ? t('当前服务模式已锁定此设置。', 'This setting is locked in the current server mode.') : hint && t(...hint);

  if (field.sensitive) {
    const status = clear ? t('保存后清除已存密钥。', 'Saving will clear the stored credential.')
      : field.configured && !value ? t('已配置，留空保留现有密钥。', 'Configured. Leave blank to keep the stored credential.') : undefined;
    return <View style={styles.field}>
      <SettingInput label={label} value={value} autoCapitalize="none" autoCorrect={false} secureTextEntry
        editable={!disabled} onChangeText={onChange} />
      {!!(status || detail) && <SettingNote>{status || detail}</SettingNote>}
      {field.configured && <SettingActions>
        {clear ? <SettingButton label={t('撤销清除', 'Undo clear')} disabled={disabled} onPress={() => onChange('')} />
          : <SettingButton label={t('清除密钥', 'Clear credential')} danger disabled={disabled} onPress={() => onChange('', true)} />}
      </SettingActions>}
    </View>;
  }

  if (readOnlyFields.has(field.id)) return <SettingItem title={label} detail={value || t('尚未生成', 'Not generated yet')} />;
  if (field.valueType === 'bool') return <SettingSwitch label={label} detail={detail} disabled={disabled}
    value={checkedValue(value)} onChange={(next) => onChange(String(next))} />;

  const modelDefault = modelDefaults[field.id];
  const choices = selectChoices[field.id];
  if (choices || modelDefault) {
    const options = (choices ?? [modelDefault]).map(([key, zh, en]) => ({ value: key, label: t(zh, en) }));
    if (modelDefault) options.push(...models.filter((model) => model.value !== modelDefault[0]));
    if (!options.some((option) => option.value === value)) {
      options.unshift({ value, label: modelDefault ? t('已保存的模型不可用', 'Saved model is unavailable') : t('当前选项', 'Current selection') });
    }
    return <View style={styles.field}>
      <SettingPicker label={label} options={options} value={value} onChange={onChange}
        search={!!modelDefault} disabled={disabled || Boolean(modelDefault && !modelResource.value)} />
      {!!detail && <SettingNote>{detail}</SettingNote>}
      {modelDefault && !modelResource.value && <ResourceState error={modelResource.error} retry={modelResource.retry} />}
      {modelDefault && modelResource.value && !models.length && <SettingNote>{t('没有可选模型，请先在模型管理中配置可用渠道。', 'No eligible models. Add an active model and source in Models.')}</SettingNote>}
    </View>;
  }

  const multiple = multiChoices[field.id];
  if (multiple) {
    const selected = value.split(',').map((item) => item.trim().toLowerCase());
    return <View style={styles.field}>
      <SettingItem title={label} detail={detail} />
      <View style={styles.inset}>
        {multiple.options.map(([key, zh, en]) => <SettingSwitch key={key} label={t(zh, en)}
          disabled={disabled} value={selected.includes(key)} onChange={(checked) => {
            const next = new Set(selected.filter((current) => current && current !== multiple.empty));
            if (checked) next.add(key);
            else next.delete(key);
            onChange([...next].join(',') || multiple.empty);
          }} />)}
      </View>
    </View>;
  }

  if (isJSON(field)) return <ConfigJSON session={session} field={field} label={label} detail={detail}
    value={value} disabled={disabled} onChange={onChange} />;
  const numeric = field.valueType === 'int' || decimalFields.has(field.id);
  const multiline = field.key.endsWith('_prompt') || multilineFields.has(field.id);
  return <View style={styles.field}>
    <SettingInput label={label} value={value} editable={!disabled} multiline={multiline}
      autoCapitalize="none" autoCorrect={false} keyboardType={numeric ? (decimalFields.has(field.id) || megabyteFields.has(field.id) ? 'decimal-pad' : 'numbers-and-punctuation') : 'default'}
      onChangeText={onChange} />
    {!!detail && <SettingNote>{detail}</SettingNote>}
  </View>;
}

function ConfigJSON({ session, field, label, detail, value, disabled, onChange }: {
  session: SessionHost; field: ConfigField; label: string; detail?: string; value: string; disabled: boolean; onChange: (value: string) => void;
}) {
  const t = useSettingsText();
  const [draft, setDraft] = useState<string | null>(null);
  const [structuredOpen, setStructuredOpen] = useState(false);
  const [error, setError] = useState(false);
  const limits = useMemo(() => field.id === 'file.input_limits' ? parseLimitConfig(value) : null, [field.id, value]);
  const payment = useMemo(() => field.id === 'billing.epay_types' ? parseEPayMethods(value) : null, [field.id, value]);
  function openJSON() {
    setError(false);
    setDraft(value);
  }
  return <View style={styles.field}>
    <SettingItem title={label} detail={detail}>
      <SettingButton label={t('编辑', 'Edit')} disabled={disabled} onPress={() => {
        if (limits || payment) setStructuredOpen(true);
        else openJSON();
      }} />
    </SettingItem>
    {structuredOpen && limits && <AdminInputLimitsEditor session={session} label={label} initial={limits}
      defaults={parseLimitConfig(field.defaultValue ?? '')} onApply={onChange} onClose={() => setStructuredOpen(false)} />}
    {structuredOpen && payment && <AdminEPayEditor label={label} initial={payment} onApply={onChange} onClose={() => setStructuredOpen(false)} />}
    {draft !== null && <SettingDialog title={label} onClose={() => setDraft(null)}>
      {!!detail && <SettingNote>{detail}</SettingNote>}
      <SettingInput label={t('配置内容（JSON）', 'Configuration (JSON)')} value={draft} multiline
        autoCapitalize="none" autoCorrect={false} style={styles.jsonInput} onChangeText={(text) => { setError(false); setDraft(text); }} />
      {error && <SettingNote error>{t('请输入格式正确的 JSON。', 'Enter valid JSON.')}</SettingNote>}
      <SettingActions>
        <SettingButton label={t('应用修改', 'Apply changes')} primary onPress={() => {
          try {
            if (draft !== value) {
              const parsed: unknown = JSON.parse(draft);
              if (parsed === null || typeof parsed !== 'object') throw new Error();
              onChange(draft.trim());
            }
            setDraft(null);
          } catch { setError(true); }
        }} />
        <SettingButton label={t('取消', 'Cancel')} onPress={() => setDraft(null)} />
      </SettingActions>
    </SettingDialog>}
  </View>;
}

function isJSON(field: ConfigField) {
  return field.valueType === 'json' || field.id === 'billing.epay_types';
}

function checkedValue(value: string) {
  return /^(1|t|true)$/i.test(value.trim());
}

function initialValue(field: ConfigField) {
  if (field.sensitive) return '';
  if (!megabyteFields.has(field.id) || !/^\d+$/.test(field.value)) return field.value;
  const padded = field.value.padStart(7, '0');
  const fraction = padded.slice(-6).replace(/0+$/, '');
  return `${padded.slice(0, -6)}${fraction ? `.${fraction}` : ''}`;
}

function validatedValue(field: ConfigField, value: string, t: Translate) {
  const label = t(...field.label);
  if (megabyteFields.has(field.id) && value.trim()) {
    if (!/^\d+(?:\.\d{1,6})?$/.test(value.trim())) {
      throw new Error(t(`${label}须为非负数，最多保留 6 位小数。`, `${label} must be non-negative with at most 6 decimal places.`));
    }
    const [whole, fraction = ''] = value.trim().split('.');
    return `${whole}${fraction.padEnd(6, '0')}`.replace(/^0+(?=\d)/, '');
  }
  if (field.valueType === 'int' && value.trim() && !/^-?\d+$/.test(value.trim())) {
    throw new Error(t(`${label}须为整数。`, `${label} must be a whole number.`));
  }
  if (decimalFields.has(field.id) && (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) || !Number.isFinite(Number(value)))) {
    throw new Error(t(`${label}须为有效的非负数。`, `${label} must be a valid non-negative number.`));
  }
  return value;
}

function patchMessage(status: number, details: ValidationDetails | undefined, fields: ConfigField[], t: Translate) {
  if (status === 403 || status === 409) return t('当前权限或服务模式不允许修改这些设置。', 'Current permissions or server mode prevent these changes.');
  if (status >= 500) return t('服务暂时无法保存配置，请重试。', 'The server could not save the settings. Try again.');
  const ids = [details?.field, ...(details?.fields ?? [])].flatMap((item) => item ? [item.replace(':', '.')] : []);
  const labels = fields.filter((field) => ids.includes(field.id)).map((field) => t(...field.label));
  const label = labels.join(t('、', ', '));
  if (!label) return t('服务未接受这些设置，请检查输入后重试。', 'The server rejected these settings. Check the values and try again.');
  const bounds = details?.param?.match(/^(-?[\d.]+),(-?[\d.]+)$/);
  if (details?.rule?.endsWith('_range') && bounds && !fields.some((field) => ids.includes(field.id) && megabyteFields.has(field.id))) {
    return t(`${label}须在 ${bounds[1]} 到 ${bounds[2]} 之间。`, `${label} must be between ${bounds[1]} and ${bounds[2]}.`);
  }
  if (details?.rule === 'required') return t(`请填写${label}。`, `Enter a value for ${label}.`);
  return t(`请检查${label}的设置。`, `Check the settings for ${label}.`);
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  field: { gap: 5, paddingVertical: 3 },
  inset: { marginStart: 14 },
  jsonInput: { minHeight: 180, fontFamily: 'monospace' },
});
