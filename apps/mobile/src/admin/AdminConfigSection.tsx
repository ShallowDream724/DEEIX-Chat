import type { ModelResponse, PatchItem, ServerResponse, SettingsPatchSettingsRequest, ToolResponse } from '@deeix/api-contract';
import { parseModelOptionRuleMap } from '@deeix/core/model-controls/option-policy';
import { setStringAsync } from 'expo-clipboard';
import { ArrowRight, CircleHelp, Copy, Link2, Save } from 'lucide-react-native';
import { Fragment, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View, type LayoutRectangle } from 'react-native';

import { readData, type SessionHost } from '../session/host';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { settingRequest, useSettingsResource } from '../settings/api';
import { ResourceState, useSettingAction, useSettingsText, useSettingsToast } from '../settings/controls';
import { SettingsPopover } from '../settings/settings-layout';
import { AdminByokImportLink } from './AdminByokImportLink';
import { AdminOptionPolicyEditor } from './AdminOptionPolicy';
import {
  AdminConfigBadge, AdminConfigButton, AdminConfigCheckbox, AdminConfigDivider, AdminConfigField, AdminConfigHint,
  AdminConfigInput, AdminConfigList, AdminConfigSectionFrame, AdminConfigSelect, AdminConfigSwitch, AdminConfigTabs,
} from './AdminConfigLayout';
import { AdminEPayEditor, AdminInputLimitsEditor, parseEPayMethods } from './AdminStructuredConfig';
import { AdminServiceRuntimeField, serviceFields } from './AdminServiceRuntime';
import { AdminFishModelField, AdminFishVoiceField } from './AdminSpeechConfig';
import {
  configConditionMatches, getConfigGroups, getConfigNamespaces, isAvailableChatModel, modelDefaults, multiChoices,
  resolveConfigGroups, selectChoices,
  type ConfigField, type Localized, type SettingItem as ServerSettingItem, type SettingsGrouped,
} from './config-schema';

const settingsPath = '/admin/settings';
const readOnlyFields = new Set(['file.embedding_model_signature']);
const megabyteFields = new Set([
  'storage.user_storage_quota_bytes', 'storage.max_upload_file_bytes', 'file.image_max_bytes',
  'file.doc_max_bytes', 'file.audio_max_bytes', 'file.video_max_bytes', 'file.generated_image_max_bytes',
  'file.file_full_context_max_bytes', 'file.image_attachment_processor_max_bytes',
]);
const decimalFields = new Set([
  'billing.prepaid_amount_usd', 'billing.usd_to_cny_rate', 'chat.rag_min_similarity',
  'speech.asr_cny_per_hour', 'speech.tts_cny_per_10000_characters',
]);
const multilineFields = new Set([
  'auth.email_registration_allowed_domains', 'file.allowed_mime_types', 'personal_provider.blocked_hosts',
  'speech.mimo_style',
]);
const embeddingConnectionFields = ['file.embedding_enabled', 'file.embedding_host', 'file.rag_model'];
const embeddingDependentFields = ['chat.rag_enabled', 'chat.message_embedding_enabled', 'chat.semantic_context_enabled'];
const mistralDefaults: Record<string, string> = {
  'extract.mistral_ocr_base_url': 'https://api.mistral.ai/v1/ocr',
  'extract.mistral_ocr_model': 'mistral-ocr-latest',
  'extract.mistral_ocr_timeout_seconds': '60',
};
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
type ConfigProps = {
  session: SessionHost; section: string; slots?: Partial<Record<string, ReactNode>>;
  onNavigate?: (section: 'models' | 'upstreams') => void; hasImageAttachmentTools?: boolean;
};

export function hasAdminConfig(section: string) {
  return Boolean(getConfigGroups(section));
}

export function AdminConfigSection(props: ConfigProps) {
  const { session, section } = props;
  return hasAdminConfig(section)
    ? <ConfigEditor key={`${session.origin}:${session.sessionID}:${section}`} {...props} />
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

async function loadImageAttachmentTools(session: SessionHost, signal: AbortSignal) {
  const path = '/admin/mcp/servers';
  const { results: servers } = await settingRequest<{ results?: ServerResponse[] }>(session, path, 'GET', undefined, signal);
  const lists = await Promise.allSettled((servers ?? []).filter(({ toolCount }) => toolCount > 0).map(({ id }) =>
    settingRequest<{ results?: ToolResponse[] }>(session, `${path}/${id}/tools`, 'GET', undefined, signal)));
  return lists.some((result) => result.status === 'fulfilled' && result.value.results?.some((tool) => tool.attachmentInputMode === 'image'));
}

function ConfigEditor({ session, section, slots, onNavigate, hasImageAttachmentTools }: ConfigProps) {
  const t = useSettingsText();
  const toast = useSettingsToast();
  const capabilities = useMobileCapabilities(session);
  const load = useCallback(async (signal: AbortSignal): Promise<SettingsGrouped> => {
    const namespaces = getConfigNamespaces(section);
    if (namespaces.length !== 1) return settingRequest(session, settingsPath, 'GET', undefined, signal);
    const [namespace] = namespaces;
    return { [namespace]: await settingRequest<ServerSettingItem[]>(session, `${settingsPath}/${namespace}`, 'GET', undefined, signal) };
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
  const [paymentTab, setPaymentTab] = useState<'stripe' | 'epay'>('stripe');
  const [limitsInvalid, setLimitsInvalid] = useState(false);
  const [serviceRevision, setServiceRevision] = useState(0);
  const [importLinkOpen, setImportLinkOpen] = useState(false);
  const [securityPopover, setSecurityPopover] = useState<LayoutRectangle>();
  const securityTrigger = useRef<View>(null);
  const loadAttachmentTools = useCallback((signal: AbortSignal) => loadImageAttachmentTools(session, signal), [session]);
  const saving = useSettingAction();
  const settings = saved ?? data.value;
  const groups = useMemo(() => resolveConfigGroups(section, settings ?? {}), [section, settings]);
  const fields = groups.flatMap((group) => group.fields);

  function valueFor(field: ConfigField) {
    return draft[field.id]?.value ?? initialValue(field);
  }

  function update(field: ConfigField, value: string, clear?: true) {
    const candidate = (id: string) => id === field.id ? value : liveValue(id);
    if (section === 'files' && value === 'true' && embeddingDependentFields.includes(field.id) && !embeddingConfigured(candidate)) {
      toast.show(t('请先启用并配置 Embedding 服务。', 'Enable and configure the embedding service first.'));
      return;
    }
    if (field.id === 'chat.semantic_context_enabled' && value === 'true' && !checkedValue(candidate('chat.message_embedding_enabled'))) {
      toast.show(t('请先启用消息向量化。', 'Enable message embeddings first.'));
      return;
    }
    setDraft((current) => {
      const next = { ...current };
      function write(target: ConfigField, value: string, clear?: true) {
        if (clear || (target.sensitive ? value.trim() : value !== initialValue(target))) next[target.id] = { value, clear };
        else delete next[target.id];
      }
      write(field, value, clear);
      if (section === 'files') {
        const embeddingDisabled = embeddingConnectionFields.includes(field.id) && !embeddingConfigured(candidate);
        const messageEmbeddingDisabled = field.id === 'chat.message_embedding_enabled' && value === 'false';
        for (const entry of fields) {
          if ((embeddingDisabled && embeddingDependentFields.includes(entry.id)) ||
            (messageEmbeddingDisabled && entry.id === 'chat.semantic_context_enabled')) write(entry, 'false');
          if (field.id === 'extract.ocr_engine' && value === 'mistral' && mistralDefaults[entry.id] && !candidate(entry.id).trim()) {
            write(entry, mistralDefaults[entry.id]);
          }
        }
      }
      return next;
    });
  }

  const liveValue = (id: string) => {
    const field = fields.find((item) => item.id === id);
    return (field ? valueFor(field) : '') || defaults[id] || '';
  };
  const mcpEnabled = checkedValue(liveValue('mcp.mcp_enable'));
  const attachmentTools = useSettingsResource(loadAttachmentTools, section === 'tools' && mcpEnabled && hasImageAttachmentTools === undefined);
  const savedValue = (id: string) => fields.find((field) => field.id === id)?.value ?? '';
  const visionStatus = !checkedValue(savedValue('chat.vision_inspect_enabled')) ? t('已关闭', 'Disabled')
    : !savedValue('chat.vision_inspect_model') ? t('待选模型', 'Model required')
      : !modelOptions.some(({ value }) => value === savedValue('chat.vision_inspect_model')) ? t('模型不可用', 'Model unavailable')
        : !['chat.vision_suggestions_enabled', 'chat.vision_questions_enabled'].some((id) => checkedValue(savedValue(id)))
          ? t('无图像理解场景', 'No image understanding features') : t('已启用', 'Enabled');
  const modelRequired = section === 'vision' && checkedValue(liveValue('chat.vision_inspect_enabled')) &&
    !modelOptions.some(({ value }) => value === liveValue('chat.vision_inspect_model'));
  const isLocked = (id: string) => (id.startsWith('desktop.') && !capabilities.desktopDownload) ||
    (!capabilities.billingGating && (id === 'billing.mode' || id === 'billing.payment_providers'));
  const dirtyFields = fields.filter((field) => draft[field.id] && !isLocked(field.id));
  const providers = paymentProviders(liveValue('billing.payment_providers'));
  const stripeWebhook = `${session.origin}/api/v1/billing/payments/stripe/webhook`;
  const webhookLabel = t('Webhook 回调地址', 'Webhook endpoint');
  const hasSpeechKey = (role: 'asr' | 'tts') => {
    const key = `speech.deepseek_${role}_api_key`;
    return !draft[key]?.clear && (Boolean(liveValue(key).trim()) || fields.some((field) => field.id === key && field.configured));
  };
  const show = (field: ConfigField) => {
    if (field.id === 'billing.mode' && !capabilities.billingGating) return false;
    if (field.id === 'speech.deepseek_asr_credentials_source' && !hasSpeechKey('tts') && liveValue(field.id) !== 'tts') return false;
    if (field.id === 'speech.deepseek_tts_credentials_source' && !hasSpeechKey('asr') && liveValue(field.id) !== 'asr') return false;
    return !field.when || configConditionMatches(field.when, liveValue) || (field.id === 'desktop.download_url' && Boolean(draft[field.id]));
  };

  async function save(group: string, changes: readonly ConfigField[], immediate?: { field: ConfigField; value: string }) {
    setSaveGroup(group);
    await saving.run(async () => {
      const items = changes.map((field): PatchItem => {
        const change = immediate?.field.id === field.id ? { value: immediate.value } : draft[field.id];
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
      setSaved({ ...settings, ...confirmed });
      if (section === 'files') setServiceRevision((previous) => previous + 1);
      setDraft((current) => {
        const next = { ...current };
        for (const field of changes) delete next[field.id];
        return next;
      });
      toast.show(t('配置已保存。', 'Settings saved.'));
    });
  }

  if (!settings) return <ResourceState error={data.error} retry={data.retry} />;
  if (!groups.length) return <AdminConfigHint>{t('当前服务未提供此处的配置项。', 'This server provides no settings for this section.')}</AdminConfigHint>;

  const blocks: { key: string; node: ReactNode }[] = [];
  for (const { id, title, fields: groupFields } of groups) {
    if ((!capabilities.desktopDownload && id === 'desktop-download') || (!capabilities.billingGating && id === 'billing-payment') ||
      (id === 'mcp-image' && !(hasImageAttachmentTools ?? attachmentTools.value))) continue;
    const currentFields = groupFields.filter(show);
    if (!currentFields.length) continue;
    const changes = id === 'vision-main' ? dirtyFields : dirtyFields.filter((field) => groupFields.includes(field));
    const visibleChanges = id === 'vision-scenarios' ? [] : id === 'billing-payment' || id === 'vision-main'
      ? changes : changes.filter((field) => currentFields.includes(field));
    if (id === 'embedding' && visibleChanges.length > 0 && !embeddingConfigured(liveValue)) {
      visibleChanges.push(...dirtyFields.filter((field) => embeddingDependentFields.includes(field.id)));
    }
    const missingModelForSave = id === 'vision-main' && modelRequired &&
      visibleChanges.some((field) => field.id !== 'chat.vision_question_bank_enabled');

    const renderField = (field: ConfigField) => {
      const service = section === 'files' && serviceFields[field.id as keyof typeof serviceFields];
      const speechProps = {
        label: t(...field.label), dirty: Boolean(draft[field.id]), disabled: saving.busy,
        value: valueFor(field), onChange: (value: string) => update(field, value),
      };
      if (field.id === 'chat.model_option_allowed_paths' || field.id === 'chat.model_option_denied_paths') {
        return <AdminOptionPolicyEditor key={field.id} mode={liveValue('chat.model_option_policy_mode')}
          allowed={liveValue('chat.model_option_allowed_paths')} denied={liveValue('chat.model_option_denied_paths')}
          label={t(...field.label)} detail={field.detail && t(...field.detail)} dirty={Boolean(draft[field.id])}
          disabled={saving.busy} onChange={(value) => update(field, value)} />;
      }
      if (field.id === 'speech.fish_audio_voice') return <AdminFishVoiceField key={field.id} {...speechProps} />;
      if (field.id === 'speech.fish_audio_model' && isOfficialEndpoint(liveValue('speech.fish_audio_base_url'), 'api.fish.audio')) {
        return <AdminFishModelField key={field.id} {...speechProps} />;
      }
      if (service) return <AdminServiceRuntimeField key={field.id + serviceRevision} session={session} name={service.name}
        label={t(...field.label)} detail={field.detail && t(...field.detail)} value={valueFor(field)}
        placeholder={localText(field.placeholder, t)} dirty={Boolean(draft[field.id])}
        blocked={service.dependencies.some((dependency) => Boolean(draft[dependency]))} disabled={saving.busy}
        onChange={(value) => update(field, value)} />;
      const immediate = field.id === 'knowledgebase.enabled' || field.id === 'billing.mode' || field.id === 'billing.display_currency';
      const ttsURL = liveValue('speech.deepseek_tts_credentials_source') === 'asr' ? liveValue('speech.deepseek_asr_base_url') : liveValue('speech.deepseek_tts_base_url');
      const officialDeepSeek = field.id === 'speech.deepseek_tts_model' && isOfficialEndpoint(ttsURL, 'api.deepseek.com');
      const shownField = officialDeepSeek ? {
        ...field, detail: undefined, placeholder: t('官方接口未提供模型 ID', 'The official API does not provide a model ID'),
      } : field;
      return <ConfigFieldControl key={field.id} field={shownField} value={officialDeepSeek ? '' : valueFor(field)} dirty={!officialDeepSeek && Boolean(draft[field.id])}
        clear={draft[field.id]?.clear} disabled={saving.busy || isLocked(field.id) || officialDeepSeek || Boolean(field.disabledWhen && configConditionMatches(field.disabledWhen, liveValue))}
        models={modelOptions} modelResource={modelData} onChange={(value, clear) => {
          if (immediate) void save(id, [field], { field, value });
          else update(field, value, clear);
        }} />;
    };

    const groupsOfFields: { key: string; inset: boolean; fields: ConfigField[] }[] = [];
    for (const field of currentFields) {
      const last = groupsOfFields.at(-1);
      if (field.inset && last?.key === field.inset && id !== 'contextManagement') last.fields.push(field);
      else groupsOfFields.push({ key: id === 'contextManagement' ? field.id : field.inset ?? field.id, inset: Boolean(field.inset), fields: [field] });
    }
    const embedSlot = id === 'embedding' && checkedValue(liveValue('file.embedding_enabled')) ? slots?.['files-embedding'] : undefined;
    const inner = id === 'login-methods' && checkedValue(liveValue('auth.third_party_login_enabled')) ? slots?.['login-providers']
      : id === 'mcp' && mcpEnabled ? slots?.['mcp-servers']
        : id === 'knowledge-base' ? slots?.['knowledge-base-list'] : undefined;

    blocks.push({ key: id, node: <AdminConfigSectionFrame title={t(...title)}
      accessory={id === 'vision-main' ? <AdminConfigBadge filled={visionStatus === t('已启用', 'Enabled')}>{visionStatus}</AdminConfigBadge>
        : id === 'byok' ? <View ref={securityTrigger} collapsable={false}>
          <AdminConfigButton label={t('安全说明', 'Security information')} ghost iconOnly icon={CircleHelp}
            onPress={() => securityTrigger.current?.measureInWindow((x, y, width, height) => {
              if (width > 0 && height > 0) setSecurityPopover({ x, y, width, height });
            })} />
        </View> : undefined}
      actions={(id === 'byok' || visibleChanges.length > 0) && <View style={styles.actions}>
        {id === 'byok' && <AdminConfigButton label={t('导入链接', 'Import link')} ghost icon={Link2} onPress={() => setImportLinkOpen(true)} />}
        {visibleChanges.length > 0 && <AdminConfigButton label={saving.busy && saveGroup === id ? t('保存中', 'Saving…') : t('保存', 'Save')}
          icon={Save} primary disabled={saving.busy || missingModelForSave || (id === 'input-limits' && limitsInvalid)}
          onPress={() => { void save(id, visibleChanges); }} />}
      </View>}>
      {id === 'input-limits' ? <AdminInputLimitsEditor session={session} field={currentFields[0]}
        value={valueFor(currentFields[0])} disabled={saving.busy} onChange={(value) => update(currentFields[0], value)}
        onInvalid={setLimitsInvalid} /> : id === 'billing-payment' ? <AdminConfigList>
        {currentFields.filter((field) => field.id === 'billing.payment_providers').map((field) => <Fragment key={field.id}>
          <AdminConfigField label={t(...field.label)} detail={field.detail && t(...field.detail)} control={<AdminConfigTabs label={t(...field.label)}
            options={[{ value: 'stripe', label: 'Stripe' }, { value: 'epay', label: 'EPay' }]} value={paymentTab} onChange={setPaymentTab} />} />
          <AdminConfigField inlineControl label={paymentTab === 'stripe' ? t('启用 Stripe', 'Enable Stripe') : t('启用易支付', 'Enable EPay')}
            detail={paymentTab === 'stripe' ? t('启用后用户可使用 Stripe 收银台。', 'When enabled, users can use Stripe Checkout.')
              : t('启用后用户可选择易支付支持的具体支付方式。', 'When enabled, users can choose an EPay payment method.')}
            control={<AdminConfigSwitch small label={paymentTab === 'stripe' ? t('启用 Stripe', 'Enable Stripe') : t('启用易支付', 'Enable EPay')}
              value={providers.includes(paymentTab)} disabled={saving.busy} onChange={(enabled) => {
                const next = enabled ? [...providers, paymentTab] : providers.filter((provider) => provider !== paymentTab);
                update(field, next.join(',') || 'disabled');
              }} />} />
        </Fragment>)}
        {providers.includes(paymentTab) && <>
          {paymentTab === 'stripe' && <AdminConfigField label={webhookLabel}
            detail={t('请在 Stripe Dashboard 添加此回调地址。', 'Add this endpoint in the Stripe Dashboard.')}
            control={<View style={styles.clipboard}><View style={styles.webhookValue}>
              <AdminConfigInput label={webhookLabel} readOnly value={stripeWebhook} />
            </View><AdminConfigButton label={t('复制回调地址', 'Copy webhook endpoint')} icon={Copy} iconOnly onPress={() => {
              void setStringAsync(stripeWebhook).then(() => toast.show(t('已复制', 'Copied')),
                () => toast.show(t('复制失败', 'Copy failed')));
            }} /></View>} />}
          {currentFields.filter((field) => field.key.startsWith(`${paymentTab}_`)).map(renderField)}
        </>}
      </AdminConfigList> : <AdminConfigList>
        {id === 'speech-pricing' && liveValue('speech.input_provider') === 'browser' &&
          <AdminConfigField inlineControl label={t('语音输入收费', 'Charge for voice input')}
            detail={t('系统语音识别免费。', 'System speech recognition is free.')}
            control={<AdminConfigHint>{t('免费', 'Free')}</AdminConfigHint>} />}
        {id === 'mcp-image' && <AdminConfigHint>{t('适用于已启用图片附件处理的 MCP 工具。设置为 0 表示不限制。', 'Applies to MCP tools with image attachment processing enabled. Set to 0 for no limit.')}</AdminConfigHint>}
        {groupsOfFields.map((group) => group.inset ? <AdminConfigList key={group.key} inset>{group.fields.map(renderField)}</AdminConfigList>
          : group.fields.map(renderField))}
        {id === 'vision-main' && <>
          {modelData.value && modelRequired && <AdminConfigHint>{liveValue('chat.vision_inspect_model')
            ? t('当前模型不可用，请选择其他模型。', 'The current model is unavailable. Select another model.')
            : t('开启图像理解前，请先选择模型。', 'Select a model before enabling image understanding.')}</AdminConfigHint>}
          {onNavigate && <View style={styles.actions}>
            <AdminConfigButton label={t('管理模型', 'Manage models')} icon={ArrowRight} onPress={() => onNavigate('models')} />
            <AdminConfigButton label={t('管理上游', 'Manage upstreams')} icon={ArrowRight} onPress={() => onNavigate('upstreams')} />
          </View>}
        </>}
      </AdminConfigList>}
      {inner}
      {embedSlot}
      {saveGroup === id && saving.error && <AdminConfigHint error>{saving.error}</AdminConfigHint>}
    </AdminConfigSectionFrame> });
    if (id === 'contextManagement' && slots?.['conversation-prompts']) blocks.push({ key: 'conversation-prompts', node: slots['conversation-prompts'] });
  }

  for (const key of ['conversation-export', 'billing-native-tools', 'billing-tables', 'user-keys-list', 'upstreams-list', 'login-events', 'tools-skills']) {
    if (slots?.[key]) blocks.push({ key, node: slots[key] });
  }
  return <View>{blocks.map(({ key, node }, index) => <Fragment key={key}>
    {index > 0 && !(section === 'user-keys' && key === 'user-keys-list') && <AdminConfigDivider />}
    {node}
  </Fragment>)}
    {importLinkOpen && <AdminByokImportLink origin={session.origin} onClose={() => setImportLinkOpen(false)} />}
    {securityPopover && <SettingsPopover anchor={securityPopover} minWidth={236} onClose={() => setSecurityPopover(undefined)}>
      <View style={styles.securityCopy}><AdminConfigHint>{t(
        '仅允许 HTTPS 公网地址，始终拒绝内网、本机及云元数据地址，且不跟随重定向。API Key 加密存储，管理员不可见。',
        'Only public HTTPS addresses are allowed. Private, localhost, and cloud metadata addresses are blocked. Redirects are ignored. API keys are encrypted and hidden from administrators.',
      )}</AdminConfigHint></View>
    </SettingsPopover>}
  </View>;
}

function ConfigFieldControl({ field, value, clear, disabled, dirty, models, modelResource, onChange }: {
  field: ConfigField; value: string; clear?: true; dirty: boolean; disabled: boolean;
  models: { value: string; label: string }[];
  modelResource: { value?: ModelResponse[]; error?: string; retry: () => void };
  onChange: (value: string, clear?: true) => void;
}) {
  const t = useSettingsText();
  const [paymentEditor, setPaymentEditor] = useState(false);
  const label = t(...field.label);
  const hint = field.detail ?? fieldHelp[field.id];
  const detail = hint && t(...hint).replace(/'([{}]+)'/g, '$1');
  const relative = { label, detail, dirty };
  const placeholder = localText(field.placeholder, t);
  const valueUnit = localText(field.suffix, t);
  const zeroLabel = field.zeroLabel && t(...field.zeroLabel);
  if (field.sensitive) {
    const configuredPlaceholder = field.configured && !value && !clear ? t('已配置，留空不修改', 'Configured. Leave empty to keep unchanged.') : placeholder;
    return <AdminConfigField {...relative} control={<AdminConfigInput label={label} value={value} autoCapitalize="none" autoCorrect={false}
      secureTextEntry placeholder={configuredPlaceholder} editable={!disabled} onChangeText={(next) => onChange(next)} />}>
      {clear && <View style={styles.actions}>
        <AdminConfigHint>{t('保存后清除已存密钥。', 'Saving will clear the stored credential.')}</AdminConfigHint>
        <AdminConfigButton label={t('撤销清除', 'Undo clear')} ghost disabled={disabled} onPress={() => onChange('')} />
      </View>}
      {field.configured && !clear && <AdminConfigButton label={t('清除密钥', 'Clear credential')} ghost disabled={disabled} onPress={() => onChange('', true)} />}
    </AdminConfigField>;
  }

  if (readOnlyFields.has(field.id)) return <AdminConfigField {...relative} control={<AdminConfigHint>{value || t('尚未生成', 'Not generated yet')}</AdminConfigHint>} />;
  if (field.valueType === 'bool') return <AdminConfigField {...relative} inlineControl control={<AdminConfigSwitch label={label} disabled={disabled}
    value={checkedValue(value)} onChange={(next) => onChange(String(next))} />} />;

  const modelDefault = modelDefaults[field.id];
  const choices = selectChoices[field.id];
  if (choices || modelDefault) {
    const options = (choices ?? [modelDefault]).map(([key, zh, en]) => ({ value: key, label: t(zh, en) }));
    if (modelDefault) options.push(...models.filter((model) => model.value !== modelDefault[0]));
    if (value && !options.some((option) => option.value === value)) options.splice(1, 0, { value, label: value });
    return <AdminConfigField {...relative} control={field.kind === 'tabs' ? <AdminConfigTabs label={label}
      value={value} options={options} onChange={onChange} disabled={disabled} /> : <AdminConfigSelect label={label}
      value={value} options={options} onChange={onChange} search={!!modelDefault} disabled={disabled || Boolean(modelDefault && !modelResource.value)}
      loadState={modelDefault && !modelResource.value ? modelResource : undefined} />} />;
  }

  const multiple = multiChoices[field.id];
  if (multiple) {
    const selected = value.split(',').map((item) => item.trim().toLowerCase());
    return <AdminConfigField {...relative} control={<View style={styles.checks}>
      {multiple.options.map(([key, zh, en]) => <AdminConfigCheckbox key={key} label={t(zh, en)}
        disabled={disabled} value={selected.includes(key)} onChange={(checked) => {
          const next = new Set(selected.filter((current) => current && current !== multiple.empty));
          if (checked) next.add(key);
          else next.delete(key);
          onChange([...next].join(',') || multiple.empty);
        }} />)}
    </View>} />;
  }

  const json = field.kind === 'json' || field.valueType === 'json';
  const numeric = field.valueType === 'int' || decimalFields.has(field.id);
  const multiline = json || field.kind === 'textarea' || field.key.endsWith('_prompt') || multilineFields.has(field.id);
  const payment = field.id === 'billing.epay_types';
  const methods = paymentEditor && payment ? parseEPayMethods(value) : null;
  return <AdminConfigField {...relative} stacked={multiline} control={<AdminConfigInput label={label} value={value} editable={!disabled}
    dirty={dirty} suffix={valueUnit} zeroLabel={zeroLabel} placeholder={placeholder} multiline={multiline} maxLength={field.id === 'speech.mimo_style' ? 500 : undefined}
    style={json && !payment ? styles.jsonInput : payment ? styles.monospace : undefined}
    autoCapitalize="none" autoCorrect={false}
    keyboardType={numeric ? (decimalFields.has(field.id) || megabyteFields.has(field.id) ? 'decimal-pad' : 'numeric') : 'default'}
    right={field.id.startsWith('billing.') || undefined} onChangeText={(next) => onChange(next)} />}>
    {payment && !disabled && <AdminConfigButton ghost label={t('编辑支付方式', 'Edit payment methods')} onPress={() => setPaymentEditor(true)} />}
    {paymentEditor && methods && <AdminEPayEditor label={label} initial={methods} onApply={onChange} onClose={() => setPaymentEditor(false)} />}
    {paymentEditor && !methods && <View style={styles.actions}>
      <AdminConfigHint error>{t('请先修正支付类型 JSON。', 'Correct the payment types JSON first.')}</AdminConfigHint>
      <AdminConfigButton ghost label={t('关闭', 'Close')} onPress={() => setPaymentEditor(false)} />
    </View>}
  </AdminConfigField>;
}

const defaults: Record<string, string> = {
  'auth.third_party_login_enabled': 'true',
  'billing.mode': 'self',
  'chat.model_option_policy_mode': 'allowlist',
  'speech.input_provider': 'browser',
  'speech.tts_provider': 'deepseek',
  'speech.deepseek_asr_credentials_source': 'own',
  'speech.deepseek_tts_credentials_source': 'own',
};

function paymentProviders(value: string) {
  return [...new Set(value.split(',').map((item) => item.trim()).filter((item) => item === 'stripe' || item === 'epay'))];
}

function isOfficialEndpoint(value: string, host: string) {
  if (!value.trim()) return true;
  try {
    return new URL(value.trim()).hostname.toLowerCase().replace(/\.$/, '') === host;
  } catch {
    return false;
  }
}

function embeddingConfigured(value: (id: string) => string) {
  return checkedValue(value('file.embedding_enabled')) && Boolean(value('file.embedding_host').trim()) &&
    Boolean(value('file.rag_model').trim());
}

function localText(copy: string | Localized | undefined, t: Translate) {
  return typeof copy === 'string' ? copy : copy && t(...copy);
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
  if (field.id === 'chat.model_option_allowed_paths' || field.id === 'chat.model_option_denied_paths') {
    const { error } = parseModelOptionRuleMap(value);
    if (error) throw new Error(t('参数透传规则须为对象，各协议的规则须为字符串数组。', 'Forwarding rules must be an object with an array of paths for each protocol.'));
  }
  if (field.id === 'speech.fish_audio_voice' && value.trim() && value.trim() !== 'default' && !/^[0-9a-f]{32}$/i.test(value.trim())) {
    throw new Error(t('请填写 32 位十六进制 Fish Audio 音色 ID，或清空此项。', 'Enter a 32-character hexadecimal Fish Audio voice ID or leave it blank.'));
  }
  if (field.id === 'speech.fish_audio_model' && value.trim() && !/^[!-~]{1,256}$/.test(value.trim())) {
    throw new Error(t('请填写有效的 Fish Audio 模型 ID（最多 256 个可见 ASCII 字符）。', 'Enter a valid Fish Audio model ID of at most 256 visible ASCII characters.'));
  }
  if ((field.kind === 'json' || field.valueType === 'json' || field.id === 'billing.epay_types') && value.trim()) {
    try {
      if (field.id === 'billing.epay_types') {
        if (!parseEPayMethods(value)) throw new Error();
      } else {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object') throw new Error();
      }
    } catch {
      throw new Error(t(`请检查${label}的 JSON 格式。`, `Check the JSON format for ${label}.`));
    }
  }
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
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  checks: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  clipboard: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 4 },
  webhookValue: { flex: 1, minWidth: 0 },
  securityCopy: { padding: 8 },
  jsonInput: { height: 260, fontFamily: 'monospace' },
  monospace: { fontFamily: 'monospace' },
});
