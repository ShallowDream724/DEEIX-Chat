import type { BillingConfigDataResponse, FeaturePolicyResponse, PublicModelResponse, SpeechCapabilities, UserMemoryResponse, Voice } from '@deeix/api-contract';
import { parseKindsJSON } from '@deeix/core';
import { Pencil, Plus, Save, Trash2 } from 'lucide-react-native';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { useMobileTheme } from '../theme/mobile-theme';
import { parseObject, patchAppearance, settingRequest, useNativeUserSettings, useSettingsResource } from './api';
import {
  ActionState, ResourceState, SettingDialog, SettingNote,
  useSettingAction, useSettingsText,
} from './controls';
import { ChatDisplayAppearance } from './ChatDisplayAppearance';
import { useSettingsMessages } from './messages';
import { SettingsModelIcon } from './SettingsModelIcon';
import {
  SettingsButton, SettingsField, SettingsFieldRow, SettingsFields, SettingsSection, SettingsSelect, SettingsSeparator, SettingsSwitch,
  SettingsTextInput, colorOpacity,
} from './settings-layout';

const MEMORY_PATH = '/memories/profile';
function MemoryEditor({ session, complete, close }: {
  session: SessionHost; complete: () => void; close: () => void;
}) {
  const t = useSettingsMessages().chatPage.memory;
  const action = useSettingAction();
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  return <SettingDialog workspace maxWidth={460} title={t.addTitle} description={t.addDescription}
    onClose={() => { if (!action.busy) close(); }}>
    <SettingsFields>
      <SettingsField compact label={t.name}>
        <SettingsTextInput accessibilityLabel={t.name} placeholder={t.namePlaceholder} value={key} onChangeText={setKey} editable={!action.busy} maxLength={128} />
      </SettingsField>
      <SettingsField compact label={t.content}>
        <SettingsTextInput accessibilityLabel={t.content} placeholder={t.contentPlaceholder} value={value} onChangeText={setValue} maxLength={4096} multiline editable={!action.busy} />
      </SettingsField>
    </SettingsFields>
    <ActionState state={action} />
    <View style={styles.dialogFooter}>
      <SettingsButton label={t.cancel} variant="ghost" disabled={action.busy} onPress={close} />
      <SettingsButton label={action.busy ? t.adding : t.add} variant="primary" disabled={action.busy || !key.trim() || !value.trim()}
        onPress={() => void action.run(async () => {
          await settingRequest(session, MEMORY_PATH, 'PUT', { memoryKey: key.trim(), value: value.trim(), scope: 'preference' });
          complete();
        })} />
    </View>
  </SettingDialog>;
}

function PreferenceRow({ session, item, refresh }: { session: SessionHost; item: UserMemoryResponse; refresh: () => void }) {
  const t = useSettingsMessages().chatPage.memory;
  const { colors } = useMobileTheme();
  const action = useSettingAction();
  const [editing, setEditing] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  if (editing !== undefined) return (
    <View style={[styles.memoryEdit, { borderColor: colorOpacity(colors.border, .6) }]}>
      <View style={styles.memoryEditField}>
        <Text numberOfLines={1} style={[styles.memoryLabel, { color: colors.foreground }]}>{item.memoryKey}</Text>
        <SettingsTextInput autoFocus multiline maxLength={4096} value={editing} accessibilityLabel={t.content}
          onChangeText={setEditing} editable={!action.busy} style={styles.memoryEditInput} />
        {action.error && <SettingNote error>{action.error}</SettingNote>}
      </View>
      <View style={styles.memoryEditActions}>
        <SettingsButton label={t.save} small variant="primary" disabled={action.busy || !editing.trim()} onPress={() => void action.run(async () => {
          const value = editing.trim();
          if (value !== item.value) {
            await settingRequest(session, MEMORY_PATH, 'PUT', { memoryKey: item.memoryKey, value, scope: 'preference' });
            refresh();
          }
          setEditing(undefined);
        })} />
        <SettingsButton label={t.cancel} small variant="ghost" disabled={action.busy} onPress={() => setEditing(undefined)} />
      </View>
    </View>
  );
  if (confirming) return (
    <View style={[styles.memoryRow, { backgroundColor: colorOpacity(colors.danger, .08) }]}>
      <View style={styles.memoryCopy}>
        <Text numberOfLines={1} style={[styles.memoryLabel, { color: colors.foreground }]}>{item.memoryKey}</Text>
        <Text style={[styles.memoryLabel, { color: colors.danger }]}>{action.error || t.confirmDelete}</Text>
      </View>
      <SettingsButton label={t.cancel} small variant="ghost" disabled={action.busy} onPress={() => setConfirming(false)} />
      <SettingsButton label={t.delete} small variant="danger" disabled={action.busy} onPress={() => void action.run(async () => {
        await settingRequest(session, MEMORY_PATH + '/' + encodeURIComponent(item.memoryKey), 'DELETE');
        refresh();
        setConfirming(false);
      })} />
    </View>
  );
  return (
    <View style={styles.memoryRow}>
      <Text numberOfLines={1} style={[styles.memoryCopy, styles.memoryText, { color: colors.muted }]}>
        <Text style={{ color: colors.foreground, fontWeight: '500' }}>{item.memoryKey}</Text>{t.separator}{item.value}
      </Text>
      <SettingsButton label={t.edit} icon={Pencil} iconOnly small variant="ghost" onPress={() => setEditing(item.value)} />
      <SettingsButton label={t.delete} icon={Trash2} iconOnly small variant="ghost" onPress={() => setConfirming(true)} />
    </View>
  );
}

function PreferenceMemory({ session }: { session: SessionHost }) {
  const t = useSettingsMessages().chatPage.memory;
  const { colors } = useMobileTheme();
  const list = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<UserMemoryResponse[]>(session, MEMORY_PATH, 'GET', undefined, signal), [session]));
  const [adding, setAdding] = useState(false);
  const items = list.value?.filter((item) => item.scope === 'preference') ?? [];
  return <SettingsSection title={t.sectionTitle}>
    <View style={styles.memoryList}>
      <View style={styles.memoryHeader}>
        <Text style={[styles.memoryLabel, { color: colors.muted }]}>{list.value ? items.length : '--'} / 20</Text>
        <SettingsButton label={items.length >= 20 ? t.full : t.addPreference} icon={Plus} small variant="ghost"
          disabled={!list.value || items.length >= 20} onPress={() => setAdding(true)} />
      </View>
      {!list.value ? <ResourceState error={list.error} retry={list.retry} /> : !items.length ? (
        <View style={[styles.memoryRow, { backgroundColor: colorOpacity(colors.bubble, .3) }]}>
          <Text style={[styles.memoryText, { color: colors.muted }]}>{t.empty}</Text>
        </View>
      ) : items.map((item) => <PreferenceRow key={item.memoryKey} session={session} item={item} refresh={list.retry} />)}
    </View>
    {adding && <MemoryEditor session={session} close={() => setAdding(false)} complete={() => { setAdding(false); list.retry(); }} />}
  </SettingsSection>;
}

function SpeechSettings({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const text = useSettingsMessages().chatPage.speech;
  const { colors } = useMobileTheme();
  const action = useSettingAction();
  const preferences = useNativeUserSettings(session);
  const [query, setQuery] = useState<string>();
  const [searchTerm, setSearchTerm] = useState('');
  const [styleDraft, setStyleDraft] = useState<{ provider: string; value: string }>();
  const speech = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<SpeechCapabilities>(session, '/speech/capabilities', 'GET', undefined, signal), [session]));
  const capability = speech.value?.selected_tts_provider
    ? speech.value.tts?.find((item) => item.id === speech.value?.selected_tts_provider) : speech.value?.tts?.[0];
  const provider = capability?.id ?? '';
  const pastedID = query && /^[a-f\d]{32}$/i.test(query.trim()) ? query.trim().toLowerCase() : undefined;
  const catalog = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<{ voices: Voice[] }>(session, '/speech/tts/voices?' + new URLSearchParams({ provider, ...(searchTerm ? { q: searchTerm } : {}) }).toString(), 'GET', undefined, signal),
  [session, provider, searchTerm]), Boolean(capability?.supports_voice_search && query !== undefined && !pastedID));
  useEffect(() => {
    const text = query?.trim() ?? '';
    const timeout = setTimeout(() => setSearchTerm(text), text ? 200 : 0);
    return () => clearTimeout(timeout);
  }, [query]);
  if (!speech.value) return <SettingsSection title={text.sectionTitle}><ResourceState error={speech.error} retry={speech.retry} /></SettingsSection>;
  const autoRead = preferences.settings['chat.auto_read_replies'];
  const readPreference = (value?: string) => {
    const data = parseObject(value);
    const preference = data[provider];
    return preference && typeof preference === 'object' ? preference as Record<string, unknown> : {};
  };
  const selected = readPreference(preferences.settings['chat.speech_preferences']);
  const voice = String(selected.voice ?? (provider === 'deepseek' && preferences.settings['chat.speech_voice'] || ''));
  const savedStyle = String(selected.style ?? capability?.default_style ?? '');
  const style = styleDraft?.provider === provider ? styleDraft.value : savedStyle;
  const dirty = style !== savedStyle;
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
  const defaultLabel = (value?: string) => ({ value: '', label: value ? text.siteDefaultValue.replace('{value}', value) : text.siteDefault });
  const labelVoice = ({ id, name }: Voice) => provider === 'deepseek' && (id === 'stella' || id === 'tide') ? text[id] : name;
  const voiceCatalog = new Map<string, Voice>();
  for (const option of [...(capability?.voices ?? []), ...(catalog.value?.voices ?? [])]) voiceCatalog.set(option.id, option);
  const voices = [...voiceCatalog.values()].map((item) => ({ value: item.id, label: labelVoice(item) }));
  if (voice && !voiceCatalog.has(voice)) voices.push({ value: voice, label: String(selected.voice_name || voice) });
  if (pastedID && !voiceCatalog.has(pastedID) && voice !== pastedID) voices.push({ value: pastedID, label: text.voiceUseID.replace('{id}', pastedID) });
  const speeds = capability?.speeds?.map((item) => ({ value: item.id, label: item.id === 'slow' || item.id === 'normal' || item.id === 'fast'
    ? text.speeds[item.id] : item.name })) ?? [];
  const disabled = !preferences.loaded || action.busy;
  const saveStyle = (value?: string) => void action.run(async () => {
    await update({ style: value });
    setStyleDraft(undefined);
  });
  return <SettingsSection title={text.sectionTitle} actions={capability?.supports_style && dirty ? (
    <SettingsButton label={t('保存', 'Save')} variant="primary" small icon={Save} onPress={() => saveStyle(style.trim() || undefined)} disabled={disabled} />
  ) : undefined}>
    <SettingsFields style={styles.speechFields}>
      <SettingsFieldRow label={text.autoReadTitle} detail={capability ? text.autoReadDescription : text.unavailable}>
        <SettingsSelect label={text.autoReadTitle} value={autoRead === 'true' || autoRead === 'false' ? autoRead : 'inherit'}
          options={[
            { value: 'inherit', label: text.siteDefaultValue.replace('{value}', speech.value.auto_read_replies_default ? text.autoReadOn : text.autoReadOff) },
            { value: 'true', label: text.autoReadOn }, { value: 'false', label: text.autoReadOff },
          ]} disabled={disabled || !capability} onChange={(value) => void action.run(() => preferences.update({ 'chat.auto_read_replies': value }))} />
      </SettingsFieldRow>
      {(voices.length > 0 || capability?.supports_voice_search) && (
        <SettingsFieldRow label={text.voiceTitle} detail={text.voiceDescription}>
          <SettingsSelect label={text.voiceTitle} value={voice}
            options={[defaultLabel(voices.find(({ value }) => value === capability?.default_voice)?.label), ...voices]}
            search={capability?.supports_voice_search} searchPlaceholder={text.voiceSearch} onSearch={capability?.supports_voice_search ? setQuery : undefined}
            whenEmpty={catalog.error ? <View style={{ padding: 8 }}><ResourceState error={text.voiceSearchFailed} retry={catalog.retry} /></View> : (
              <Text style={{ color: colors.muted, fontSize: 12, padding: 8 }}>{catalog.value ? text.voiceSearchEmpty : text.voiceSearchLoading}</Text>
            )}
            disabled={disabled}
            onChange={(value) => void action.run(() => update({ voice: value || undefined, voice_name: voiceCatalog.get(value)?.name }))} />
        </SettingsFieldRow>
      )}
      {speeds.length > 0 && <SettingsFieldRow label={text.speedTitle}>
        <SettingsSelect label={text.speedTitle} value={speed} options={[defaultLabel(speeds.find(({ value }) => value === capability?.default_speed)?.label), ...speeds]}
          disabled={disabled} onChange={(value) => void action.run(() => update({ speed: value || undefined }))} />
      </SettingsFieldRow>}
      {capability?.supports_style && <View style={styles.styleField}>
        <View style={styles.memoryHeader}>
          <Text style={[styles.styleLabel, { color: colors.foreground }]}>{text.styleTitle}</Text>
          <SettingsButton label={text.restoreDefault} small variant="ghost" disabled={disabled || !dirty && selected.style === undefined} onPress={() => saveStyle()} />
        </View>
        <SettingsTextInput accessibilityLabel={text.styleTitle} multiline value={style} editable={!disabled}
          onChangeText={(value) => setStyleDraft({ provider, value: Array.from(value).slice(0, capability.max_style_characters ?? 500).join('') })}
          style={styles.styleInput} />
      </View>}
    </SettingsFields>
    {action.error && <SettingNote error>{action.error}</SettingNote>}
  </SettingsSection>;
}

export function ChatSettings({ session }: { session: SessionHost }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const { defaultModel, input, display, context: contextText, file } = useSettingsMessages().chatPage;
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
  const toggle = (key: string, label: string, detail: string, defaultValue = true, unavailable = false) => (
    <SettingsSwitch key={key} label={label} detail={detail} disabled={disabled || unavailable}
      value={!unavailable && (defaultValue ? settings[key] !== 'false' : settings[key] === 'true')}
      onChange={(value) => apply(key, String(value))} />
  );
  const changeAppearance = (key: string, value: string) => void appearanceAction.run(() => patchAppearance(session, { [key]: value }));
  const modelOptions = (models.value ?? []).flatMap((model) => {
    if (!model.platformModelName?.trim() || !parseKindsJSON(model.kindsJSON).includes('chat')) return [];
    return [{ value: model.platformModelName, label: model.platformModelName }];
  });
  const modelIcons = new Map(models.value?.map((model) => [model.platformModelName, model.icon || model.vendor]));
  const sendShortcut = settings['chat.send_on_enter'] || 'enter';
  const shortcutOptions = [
    { value: 'enter', label: 'Enter' }, { value: 'ctrl_enter', label: 'Ctrl+Enter' }, { value: 'meta_enter', label: 'Command+Enter' },
  ];
  const fileMode = settings['chat.file_mode'] || 'auto';
  const billingUnavailable = !flags.billingGating || !billing.value || billing.value.config.mode === 'self';
  return <>
    {!preferences.loaded && <ResourceState error={preferences.error} retry={() => void preferences.retry()} />}
    {action.error && <SettingNote error>{action.error}</SettingNote>}
    <SettingsSection title={defaultModel.sectionTitle}>
      <SettingsFields style={styles.chatFields}>
        <SettingsFieldRow label={defaultModel.title} detail={defaultModel.description}>
          <SettingsSelect search label={defaultModel.title} value={settings['chat.default_model'] || ''}
            options={[{ value: '', label: defaultModel.systemRecommended }, ...modelOptions]}
            renderOption={({ value }) => value ? <SettingsModelIcon origin={session.origin} icon={modelIcons.get(value)} /> : null}
            disabled={disabled || !models.value} onChange={(value) => apply('chat.default_model', value)} />
        </SettingsFieldRow>
        {models.error && <ResourceState error={models.error} retry={models.retry} />}
        {toggle('chat.auto_generate_title', defaultModel.autoTitle, defaultModel.autoTitleDescription)}
        {toggle('chat.auto_generate_labels', defaultModel.autoLabels, defaultModel.autoLabelsDescription)}
      </SettingsFields>
    </SettingsSection>
    <SettingsSeparator />
    <SettingsSection title={input.sectionTitle}>
      <SettingsFields style={styles.chatFields}>
        <SettingsFieldRow label={input.shortcutTitle} detail={input.shortcutDescription.replace('{shortcut}', shortcutOptions.find(({ value }) => value === sendShortcut)?.label ?? 'Enter')}>
          <SettingsSelect label={input.shortcutTitle} value={sendShortcut} options={shortcutOptions}
            disabled={disabled} onChange={(value) => apply('chat.send_on_enter', value)} />
        </SettingsFieldRow>
        <SettingsFieldRow label={input.heightTitle} detail={input.heightDescription}>
          <SettingsSelect label={input.heightTitle} value={settings['chat.input_height'] || 'standard'}
            options={Object.entries(input.height).map(([value, label]) => ({ value, label }))}
            disabled={disabled} onChange={(value) => apply('chat.input_height', value)} />
        </SettingsFieldRow>
        {toggle('chat.restore_draft_on_failure', input.restoreDraftTitle, input.restoreDraftDescription)}
        {toggle('chat.preserve_conversation_drafts', input.preserveDraftTitle, input.preserveDraftDescription)}
        {toggle('chat.reuse_model_options', input.reuseModelOptionsTitle, input.reuseModelOptionsDescription)}
        {toggle('chat.delete_conversation_files_by_default', input.deleteFilesDefaultTitle, input.deleteFilesDefaultDescription, false)}
      </SettingsFields>
    </SettingsSection>
    <SettingsSeparator />
    <SpeechSettings session={session} />
    <SettingsSeparator />
    <SettingsSection title={display.sectionTitle}>
      <SettingsFields style={styles.chatFields}>
        {toggle('chat.markdown_render', display.markdownTitle, display.markdownDescription)}
        {toggle('chat.auto_expand_thinking', display.autoExpandThinkingTitle, display.autoExpandThinkingDescription)}
        {toggle('chat.auto_expand_tool_calls', display.autoExpandToolCallsTitle, display.autoExpandToolCallsDescription)}
        {features.value?.processTraceEnabled && toggle('chat.show_process_trace', display.processTraceTitle, display.processTraceDescription)}
        {toggle('chat.show_model_info', display.modelTitle, display.modelDescription)}
        {toggle('chat.show_token_usage', display.tokenTitle, display.tokenDescription)}
        {toggle('chat.show_latency', display.latencyTitle, display.latencyDescription)}
        {toggle('chat.show_billing_cost', display.costTitle, display.costDescription, true, billingUnavailable)}
        <ChatDisplayAppearance width={settings['chat.content_width'] || 'compact'} disabled={disabled} appearanceBusy={appearanceAction.busy}
          font={typeof appearance.chatFont === 'string' ? appearance.chatFont : 'default'}
          weight={typeof appearance.chatFontWeight === 'string' ? appearance.chatFontWeight : 'regular'}
          onWidth={(value) => apply('chat.content_width', value)}
          onFont={(value) => changeAppearance('chatFont', value)}
          onWeight={(value) => changeAppearance('chatFontWeight', value)} />
      </SettingsFields>
      {appearanceAction.error && <SettingNote error>{appearanceAction.error}</SettingNote>}
    </SettingsSection>
    <SettingsSeparator />
    <SettingsSection title={contextText.sectionTitle}>
      <SettingsFields style={styles.chatFields}>
        {context.value?.contextCompactEnabled && toggle('chat.context_compact_auto', contextText.autoCompactTitle, contextText.autoCompactDescription, false)}
        {toggle('chat.reasoning_content_passback', contextText.reasoningPassbackTitle, contextText.reasoningPassbackDescription)}
      </SettingsFields>
    </SettingsSection>
    <SettingsSeparator />
    <SettingsSection title={file.sectionTitle}>
      <SettingsFieldRow label={file.modeTitle}
        detail={file.modeDescription[fileMode === 'full_context' ? 'fullContext' : fileMode === 'rag' ? 'rag' : 'auto']}>
        <SettingsSelect label={file.modeTitle} value={fileMode}
          options={[
            { value: 'auto', label: file.mode.auto }, { value: 'full_context', label: file.mode.fullContext }, { value: 'rag', label: file.mode.rag },
          ]} disabled={disabled} onChange={(value) => apply('chat.file_mode', value)} />
      </SettingsFieldRow>
    </SettingsSection>
    <SettingsSeparator />
    <PreferenceMemory session={session} />
  </>;
}

const styles = StyleSheet.create({
  chatFields: { gap: 16 },
  speechFields: { gap: 16 },
  dialogFooter: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  memoryList: { gap: 4 },
  memoryHeader: { minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  memoryRow: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 2 },
  memoryCopy: { flex: 1, minWidth: 0 },
  memoryText: { fontSize: 12, lineHeight: 20 },
  memoryLabel: { fontSize: 11, lineHeight: 16, fontWeight: '500', fontVariant: ['tabular-nums'] },
  memoryEdit: { flexDirection: 'row', gap: 8, borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8 },
  memoryEditField: { flex: 1, minWidth: 0, gap: 4 },
  memoryEditInput: { height: 64, fontSize: 12 },
  memoryEditActions: { paddingTop: 20, gap: 4 },
  styleField: { gap: 5 },
  styleLabel: { fontSize: 12, fontWeight: '500' },
  styleInput: { height: 80, fontSize: 12 },
});
