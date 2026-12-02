import type { BillingConfigDataResponse, FeaturePolicyResponse, PublicModelResponse, SpeechCapabilities, UserMemoryResponse, Voice } from '@deeix/api-contract';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { parseKindsJSON } from '../../../web/entities/model/model/llm-schema';
import type { SessionHost } from '../session/host';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { parseObject, patchAppearance, settingRequest, useNativeUserSettings, useSettingsResource } from './api';
import {
  ActionState, confirmSetting, ResourceState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingInput,
  SettingItem, SettingNote, SettingPicker, SettingSwitch, useSettingAction, useSettingsText,
} from './controls';

const MEMORY_PATH = '/memories/profile';
function MemoryEditor({ session, item, complete, close }: {
  session: SessionHost; item?: UserMemoryResponse; complete: () => void; close: () => void;
}) {
  const t = useSettingsText();
  const action = useSettingAction();
  const [key, setKey] = useState(item?.memoryKey ?? '');
  const [value, setValue] = useState(item?.value ?? '');
  return <SettingDialog title={item ? t('编辑偏好记忆', 'Edit preference memory') : t('新增偏好记忆', 'Add preference memory')}
    onClose={() => { if (!action.busy) close(); }}>
    <SettingInput label={t('名称', 'Name')} value={key} onChangeText={setKey} editable={!item && !action.busy} maxLength={128} />
    <SettingInput label={t('内容', 'Content')} value={value} onChangeText={setValue} maxLength={4096} multiline editable={!action.busy} />
    <ActionState state={action} />
    <SettingActions><SettingButton label={t('保存', 'Save')} primary disabled={action.busy || !key.trim() || !value.trim()}
      onPress={() => void action.run(async () => {
        await settingRequest(session, MEMORY_PATH, 'PUT', { memoryKey: key.trim(), value: value.trim(), scope: 'preference' });
        complete();
      })} /></SettingActions>
  </SettingDialog>;
}

function PreferenceMemory({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const list = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<UserMemoryResponse[]>(session, MEMORY_PATH, 'GET', undefined, signal), [session]));
  const [editor, setEditor] = useState<UserMemoryResponse | true>();
  const action = useSettingAction();
  const items = list.value?.filter((item) => item.scope === 'preference') ?? [];
  return <SettingGroup title={t('偏好记忆', 'Preference memory')}>
    <SettingActions><SettingButton label={t('新增偏好', 'Add preference')} primary disabled={!list.value || items.length >= 20 || action.busy} onPress={() => setEditor(true)} /></SettingActions>
    {!list.value ? <ResourceState error={list.error} retry={list.retry} /> : !items.length && <SettingNote>{t('还没有偏好记忆', 'No preference memories yet')}</SettingNote>}
    {items.map((item) => <SettingItem key={item.memoryKey} title={item.memoryKey} detail={item.value}>
      <SettingActions>
        <SettingButton label={t('编辑', 'Edit')} disabled={action.busy} onPress={() => setEditor(item)} />
        <SettingButton label={t('删除', 'Delete')} disabled={action.busy} danger onPress={() => confirmSetting(
          t('删除偏好记忆', 'Delete preference memory'), item.memoryKey,
          { cancel: t('取消', 'Cancel'), confirm: t('删除', 'Delete') },
          () => void action.run(async () => {
            await settingRequest(session, MEMORY_PATH + '/' + encodeURIComponent(item.memoryKey), 'DELETE');
            list.retry();
          }, t('偏好已删除', 'Preference deleted')),
        )} />
      </SettingActions>
    </SettingItem>)}
    <ActionState state={action} />
    {editor && <MemoryEditor session={session} item={typeof editor === 'object' ? editor : undefined}
      close={() => setEditor(undefined)} complete={() => { setEditor(undefined); list.retry(); }} />}
  </SettingGroup>;
}

function VoiceSearch({ session, provider, select, close }: {
  session: SessionHost; provider: string; select: (voice: Voice) => Promise<void>; close: () => void;
}) {
  const t = useSettingsText();
  const action = useSettingAction();
  const [query, setQuery] = useState('');
  const [applied, setApplied] = useState('');
  const [take, setTake] = useState(30);
  const voices = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<{ voices: Voice[] }>(session,
      '/speech/tts/voices?' + new URLSearchParams({ provider, ...(applied ? { q: applied } : {}) }).toString(), 'GET', undefined, signal),
  [session, provider, applied]));
  return <SettingDialog title={t('音色目录', 'Voice catalog')} onClose={() => { if (!action.busy) close(); }}>
    <SettingInput label={t('搜索音色', 'Search voices')} value={query} returnKeyType="search" onChangeText={setQuery}
      onSubmitEditing={() => { setApplied(query.trim()); setTake(30); }} />
    <SettingActions><SettingButton label={t('搜索', 'Search')} onPress={() => { setApplied(query.trim()); setTake(30); }} /></SettingActions>
    {!voices.value ? <ResourceState error={voices.error} retry={voices.retry} /> : <>
      {!voices.value.voices?.length && <SettingNote>{t('没有匹配的音色', 'No matching voices')}</SettingNote>}
      {voices.value.voices?.slice(0, take).map((voice) => <SettingItem key={voice.id} title={voice.name} detail={voice.id}>
        <SettingButton label={t('选择', 'Select')} disabled={action.busy} onPress={() => void action.run(() => select(voice))} />
      </SettingItem>)}
      {(voices.value.voices?.length ?? 0) > take && <SettingButton label={t('更多', 'More')} onPress={() => setTake(take + 30)} />}
    </>}
    <ActionState state={action} />
  </SettingDialog>;
}

function StyleEditor({ initial, limit, save, close }: {
  initial: string; limit?: number; save: (value?: string) => Promise<void>; close: () => void;
}) {
  const t = useSettingsText();
  const [style, setStyle] = useState(initial);
  const action = useSettingAction();
  const submit = (value?: string) => void action.run(async () => { await save(value); close(); });
  return <SettingDialog title={t('朗读风格', 'Reading style')} onClose={() => { if (!action.busy) close(); }}>
    <SettingInput label={t('风格指令', 'Style instructions')} multiline value={style} maxLength={limit} onChangeText={setStyle} />
    <ActionState state={action} />
    <SettingActions>
      <SettingButton label={t('恢复站点默认', 'Restore site default')} disabled={action.busy} onPress={() => submit()} />
      <SettingButton label={t('保存', 'Save')} primary disabled={action.busy} onPress={() => submit(style.trim() || undefined)} />
    </SettingActions>
  </SettingDialog>;
}

function SpeechSettings({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const action = useSettingAction();
  const preferences = useNativeUserSettings(session);
  const [matching, setMatching] = useState(false);
  const [editingStyle, setEditingStyle] = useState(false);
  const speech = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<SpeechCapabilities>(session, '/speech/capabilities', 'GET', undefined, signal), [session]));
  const capability = speech.value?.selected_tts_provider
    ? speech.value.tts?.find((item) => item.id === speech.value?.selected_tts_provider) : speech.value?.tts?.[0];
  if (!speech.value) return <SettingGroup title={t('语音朗读', 'Read aloud')}><ResourceState error={speech.error} retry={speech.retry} /></SettingGroup>;
  const autoRead = preferences.settings['chat.auto_read_replies'];
  const provider = capability?.id ?? '';
  const readPreference = (value?: string) => {
    const data = parseObject(value);
    const preference = data[provider];
    return preference && typeof preference === 'object' ? preference as Record<string, unknown> : {};
  };
  const selected = readPreference(preferences.settings['chat.speech_preferences']);
  const voice = String(selected.voice ?? (provider === 'deepseek' && preferences.settings['chat.speech_voice'] || ''));
  const style = String(selected.style ?? '');
  const speed = String(selected.speed ?? '');
  const update = (change: Record<string, string | undefined>) => preferences.update((current) => {
    const data = parseObject(current['chat.speech_preferences']);
    const next = { ...readPreference(current['chat.speech_preferences']), ...change };
    if ('voice' in change && !change.voice) delete next.voice_name;
    data[provider] = next;
    return {
      'chat.speech_preferences': JSON.stringify(data),
      ...(provider === 'deepseek' && 'voice' in change && !change.voice ? { 'chat.speech_voice': '' } : {}),
    };
  });
  const choose = async (choice: Voice) => {
    await update({ voice: choice.id, voice_name: choice.name });
    setMatching(false);
  };
  const siteDefault = { value: '', label: t('站点默认', 'Site default') };
  const voices = capability?.voices?.map((item) => ({ value: item.id, label: item.name })) ?? [];
  const speeds = capability?.speeds?.map((item) => ({ value: item.id, label: item.name })) ?? [];
  const disabled = !preferences.loaded || action.busy;
  return <SettingGroup title={t('语音朗读', 'Read aloud')}>
    {!capability ? <SettingNote>{t('语音朗读不可用', 'Read aloud is unavailable')}</SettingNote> : <>
      <SettingItem title={t('朗读服务', 'Voice service')} detail={capability.name} />
      <SettingPicker label={t('自动朗读回复', 'Automatically read replies')} value={autoRead === 'true' || autoRead === 'false' ? autoRead : 'inherit'}
        options={[
          { value: 'inherit', label: siteDefault.label + ' · ' + (speech.value.auto_read_replies_default ? t('开启', 'On') : t('关闭', 'Off')) },
          { value: 'true', label: t('开启', 'On') }, { value: 'false', label: t('关闭', 'Off') },
        ]} disabled={disabled} onChange={(value) => void action.run(() => preferences.update({ 'chat.auto_read_replies': value }))} />
      {(voices.length > 0 || capability.supports_voice_search) && <SettingPicker label={t('音色', 'Voice')} value={voice}
        options={[siteDefault, ...voices, ...(voice && !voices.some((item) => item.value === voice) ? [{ value: voice, label: String(selected.voice_name || voice) }] : [])]}
        disabled={disabled} onChange={(value) => void action.run(() => update({ voice: value || undefined, voice_name: undefined }))} search />}
      {capability.supports_voice_search && <SettingActions><SettingButton label={t('搜索音色目录', 'Search voice catalog')} onPress={() => setMatching(true)} disabled={disabled} /></SettingActions>}
      {speeds.length > 0 && <SettingPicker label={t('语速', 'Speed')} value={speed} options={[siteDefault, ...speeds]}
        disabled={disabled} onChange={(value) => void action.run(() => update({ speed: value || undefined }))} />}
      {capability.supports_style && <SettingItem title={t('朗读风格', 'Reading style')} detail={style || capability.default_style || siteDefault.label}>
        <SettingButton label={t('编辑', 'Edit')} onPress={() => setEditingStyle(true)} disabled={disabled} />
      </SettingItem>}
    </>}
    <ActionState state={action} />
    {matching && <VoiceSearch session={session} provider={provider} select={choose} close={() => setMatching(false)} />}
    {editingStyle && <StyleEditor initial={style || capability?.default_style || ''} limit={capability?.max_style_characters}
      save={(value) => update({ style: value })} close={() => setEditingStyle(false)} />}
  </SettingGroup>;
}

type Toggle = [key: string, zh: string, en: string, defaultValue?: boolean];

export function ChatSettings({ session }: { session: SessionHost }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const t = useSettingsText();
  const flags = useMobileCapabilities(session);
  const preferences = useNativeUserSettings(session);
  const action = useSettingAction();
  const appearanceAction = useSettingAction();
  const models = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<PublicModelResponse[]>(session, '/models', 'GET', undefined, signal), [session]));
  const billing = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<BillingConfigDataResponse>(session, '/billing/config', 'GET', undefined, signal), [session]), flags.billingGating);
  const context = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<{ contextCompactEnabled?: boolean }>(session, '/settings/chat-context-policy', 'GET', undefined, signal), [session]));
  const features = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<FeaturePolicyResponse>(session, '/settings/feature-policy', 'GET', undefined, signal), [session]));
  const { settings } = preferences;
  const appearance = parseObject(session.user.appearancePreferences);
  const disabled = !preferences.loaded || action.busy;
  const apply = (key: string, value: string) => { void action.run(() => preferences.update({ [key]: value })); };
  const toggle = ([key, zh, en, defaultValue = true]: Toggle) => <SettingSwitch key={key} label={t(zh, en)} disabled={disabled}
    value={defaultValue ? settings[key] !== 'false' : settings[key] === 'true'} onChange={(value) => apply(key, String(value))} />;
  const size = (first: string, last: string) => [
    { value: 'compact', label: first }, { value: 'standard', label: t('标准', 'Standard') }, { value: last, label: last === 'wide' ? t('宽', 'Wide') : t('宽松', 'Loose') },
  ];
  const changeAppearance = (key: string, value: string) => void appearanceAction.run(() => patchAppearance(session, { [key]: value }));
  const modelOptions = (models.value ?? []).flatMap((model) => {
    if (!model.platformModelName?.trim() || !parseKindsJSON(model.kindsJSON).includes('chat')) return [];
    const group = model.providerName || model.displayGroupName;
    return [{ value: model.platformModelName, label: [model.platformModelName, group].filter(Boolean).join(' · ') }];
  });
  return <>
    {!preferences.loaded && <ResourceState error={preferences.error} retry={() => void preferences.retry()} />}
    <ActionState state={action} />
    <SettingGroup title={t('默认模型与对话', 'Defaults and conversations')}>
      <SettingPicker search label={t('默认模型', 'Default model')} value={settings['chat.default_model'] || ''}
        options={[{ value: '', label: t('系统推荐', 'System recommended') }, ...modelOptions]}
        disabled={disabled || !models.value} onChange={(value) => apply('chat.default_model', value)} />
      {models.error && <ResourceState error={models.error} retry={models.retry} />}
      {toggle(['chat.auto_generate_title', '自动生成标题', 'Automatically generate titles'])}
      {toggle(['chat.auto_generate_labels', '自动生成标签', 'Automatically generate labels'])}
    </SettingGroup>
    <SettingGroup title={t('输入', 'Input')}>
      <SettingPicker label={t('发送快捷键', 'Send shortcut')} value={settings['chat.send_on_enter'] || 'enter'} options={[
        { value: 'enter', label: 'Enter' }, { value: 'ctrl_enter', label: 'Ctrl + Enter' }, { value: 'meta_enter', label: '⌘ + Enter' },
      ]} disabled={disabled} onChange={(value) => apply('chat.send_on_enter', value)} />
      <SettingPicker label={t('输入框高度', 'Composer height')} value={settings['chat.input_height'] || 'standard'}
        options={size(t('紧凑', 'Compact'), 'loose')} disabled={disabled} onChange={(value) => apply('chat.input_height', value)} />
      {([
        ['chat.restore_draft_on_failure', '发送失败时恢复草稿', 'Restore draft when sending fails'],
        ['chat.preserve_conversation_drafts', '保留会话草稿', 'Keep conversation drafts'],
        ['chat.reuse_model_options', '复用模型参数', 'Reuse model options'],
        ['chat.delete_conversation_files_by_default', '删除会话时默认删除文件', 'Delete attached files by default', false],
      ] satisfies Toggle[]).map(toggle)}
    </SettingGroup>
    <SpeechSettings session={session} />
    <SettingGroup title={t('显示', 'Display')}>
      {([
        ['chat.markdown_render', '渲染 Markdown', 'Render Markdown'],
        ['chat.auto_expand_thinking', '自动展开思考', 'Expand reasoning automatically'],
        ['chat.auto_expand_tool_calls', '自动展开工具调用', 'Expand tool calls automatically'],
        ...(features.value?.processTraceEnabled ? [['chat.show_process_trace', '显示生成过程', 'Show generation trace'] satisfies Toggle] : []),
        ['chat.show_model_info', '显示模型信息', 'Show model information'],
        ['chat.show_token_usage', '显示 Token 用量', 'Show token usage'],
        ['chat.show_latency', '显示耗时', 'Show latency'],
        ...(billing.value?.config.mode && billing.value.config.mode !== 'self' ? [['chat.show_billing_cost', '显示费用', 'Show cost'] satisfies Toggle] : []),
      ] satisfies Toggle[]).map(toggle)}
      <SettingPicker label={t('对话内容宽度', 'Conversation width')} value={settings['chat.content_width'] || 'compact'}
        options={size(t('紧凑', 'Compact'), 'wide')} disabled={disabled} onChange={(value) => apply('chat.content_width', value)} />
      <SettingPicker label={t('对话字体', 'Conversation font')} value={typeof appearance.chatFont === 'string' ? appearance.chatFont : 'default'}
        options={[
          { value: 'default', label: t('默认', 'Default') }, { value: 'songti', label: t('宋体', 'Serif') },
          { value: 'heiti', label: t('黑体', 'Sans serif') }, { value: 'mono', label: t('等宽', 'Monospace') },
        ]} disabled={appearanceAction.busy} onChange={(value) => changeAppearance('chatFont', value)} />
      <SettingPicker label={t('对话字重', 'Conversation font weight')} value={typeof appearance.chatFontWeight === 'string' ? appearance.chatFontWeight : 'regular'}
        options={[
          { value: 'regular', label: t('常规', 'Regular') }, { value: 'medium', label: t('中等', 'Medium') },
          { value: 'semibold', label: t('半粗', 'Semibold') }, { value: 'bold', label: t('粗体', 'Bold') },
        ]} disabled={appearanceAction.busy} onChange={(value) => changeAppearance('chatFontWeight', value)} />
      <ActionState state={appearanceAction} />
    </SettingGroup>
    <SettingGroup title={t('上下文', 'Context')}>
      {context.value?.contextCompactEnabled && toggle(['chat.context_compact_auto', '自动压缩上下文', 'Compress context automatically', false])}
      {toggle(['chat.reasoning_content_passback', '回传思考内容', 'Include reasoning in subsequent turns'])}
    </SettingGroup>
    <SettingGroup title={t('文件', 'Files')}>
      <SettingPicker label={t('文件处理方式', 'File processing mode')} value={settings['chat.file_mode'] || 'auto'}
        options={[
          { value: 'auto', label: t('自动', 'Automatic') }, { value: 'full_context', label: t('全文上下文', 'Full context') }, { value: 'rag', label: t('检索增强', 'Retrieval') },
        ]} disabled={disabled} onChange={(value) => apply('chat.file_mode', value)} />
    </SettingGroup>
    <PreferenceMemory session={session} />
  </>;
}
