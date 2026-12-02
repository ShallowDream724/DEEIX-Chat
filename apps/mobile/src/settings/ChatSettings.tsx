import type { BillingConfigDataResponse, FeaturePolicyResponse, PublicModelResponse, UserMemoryResponse } from '@deeix/api-contract';
import { parseChatContentWidth, parseKindsJSON } from '@deeix/core';
import { Pencil, Plus, Sparkles, Trash2 } from 'lucide-react-native';
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { resolveModelPresentationGroup } from '../../../web/entities/model/lib/model-presentation';
import { modelDisplayName } from '../composer/composer-model';
import type { SessionHost } from '../session/host';
import { useMobileCapabilities } from '../session/use-mobile-capabilities';
import { useMobileTheme } from '../theme/mobile-theme';
import { parseObject, patchAppearance, settingRequest, useNativeUserSettings, useSettingsResource } from './api';
import { ChatDisplayAppearance } from './ChatDisplayAppearance';
import { ChatSpeechSettings } from './ChatSpeechSettings';
import { platformModifierShortcut, resolveChatSendShortcut } from './chat-send-shortcut';
import { ResourceState, SettingDialog, SettingNote, useSettingAction, useSettingsText, useSettingsToast } from './controls';
import { useSettingsMessages } from './messages';
import { SettingsModelIcon } from './SettingsModelIcon';
import {
  SettingsButton, SettingsField, SettingsFieldRow, SettingsFields, SettingsSection, SettingsSelect, SettingsSeparator, SettingsSwitch,
  SettingsTextInput, colorOpacity,
} from './settings-layout';

const MEMORY_PATH = '/memories/profile';
const MAX_PREFERENCES = 20;
type Preference = Pick<UserMemoryResponse, 'memoryKey' | 'value'>;

function MemoryEditor({ session, complete, close }: {
  session: SessionHost; complete: (preference: Preference) => void; close: () => void;
}) {
  const t = useSettingsMessages().chatPage.memory;
  const action = useSettingAction();
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  return <SettingDialog workspace maxWidth={460} title={t.addTitle} description={t.addDescription}
    onClose={() => { if (!action.busy) close(); }}>
    <SettingsFields>
      <SettingsField compact label={t.name}>
        <SettingsTextInput autoFocus accessibilityLabel={t.name} placeholder={t.namePlaceholder} value={key} onChangeText={setKey} editable={!action.busy} maxLength={128} />
      </SettingsField>
      <SettingsField compact label={t.content}>
        <SettingsTextInput accessibilityLabel={t.content} placeholder={t.contentPlaceholder} value={value} onChangeText={setValue} maxLength={4096} multiline editable={!action.busy} />
      </SettingsField>
    </SettingsFields>
    {action.error && <SettingNote error>{action.error}</SettingNote>}
    <View style={styles.dialogFooter}>
      <SettingsButton label={t.cancel} small variant="ghost" disabled={action.busy} onPress={close} />
      <SettingsButton label={action.busy ? t.adding : t.add} small variant="primary" disabled={action.busy || !key.trim() || !value.trim()}
        onPress={() => void action.run(async () => {
          const preference = { memoryKey: key.trim(), value: value.trim() };
          await settingRequest(session, MEMORY_PATH, 'PUT', { ...preference, scope: 'preference' });
          complete(preference);
        })} />
    </View>
  </SettingDialog>;
}

function PreferenceRow({ session, item, onSave, onDelete }: {
  session: SessionHost; item: Preference; onSave: (preference: Preference) => void; onDelete: (key: string) => void;
}) {
  const t = useSettingsMessages().chatPage.memory;
  const { colors } = useMobileTheme();
  const action = useSettingAction();
  const [editing, setEditing] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  if (editing !== undefined) return (
    <View style={[styles.memoryEdit, { borderColor: colorOpacity(colors.border, .6), backgroundColor: colors.background }]}>
      <View style={styles.memoryEditField}>
        <Text numberOfLines={1} style={[styles.memoryLabel, { color: colorOpacity(colors.foreground, .8), fontWeight: '500' }]}>{item.memoryKey}</Text>
        <SettingsTextInput autoFocus multiline maxLength={4096} value={editing} accessibilityLabel={t.content}
          onChangeText={setEditing} editable={!action.busy} style={styles.memoryEditInput} />
        {action.error && <SettingNote error>{action.error}</SettingNote>}
      </View>
      <View style={styles.memoryEditActions}>
        <SettingsButton label={t.save} extraSmall variant="primary" disabled={action.busy || !editing.trim()} onPress={() => void action.run(async () => {
          const value = editing.trim();
          if (value !== item.value) {
            const preference = { memoryKey: item.memoryKey, value };
            await settingRequest(session, MEMORY_PATH, 'PUT', { ...preference, scope: 'preference' });
            onSave(preference);
          }
          setEditing(undefined);
        })} />
        <SettingsButton label={t.cancel} extraSmall variant="ghost" disabled={action.busy} onPress={() => setEditing(undefined)} />
      </View>
    </View>
  );
  if (confirming) return (
    <View style={[styles.memoryConfirm, { backgroundColor: colorOpacity(colors.danger, .08) }]}>
      <View style={styles.memoryCopy}>
        <Text numberOfLines={1} style={[styles.memoryText, { color: colors.foreground, fontWeight: '500' }]}>{item.memoryKey}</Text>
        <Text style={[styles.memoryLabel, { color: colors.danger }]}>{action.error || t.confirmDelete}</Text>
      </View>
      <View style={styles.memoryConfirmActions}>
        <SettingsButton label={t.cancel} extraSmall variant="ghost" disabled={action.busy} onPress={() => setConfirming(false)} />
        <SettingsButton label={t.delete} extraSmall variant="danger" disabled={action.busy} onPress={() => void action.run(async () => {
          await settingRequest(session, MEMORY_PATH + '/' + encodeURIComponent(item.memoryKey), 'DELETE');
          onDelete(item.memoryKey);
        })} />
      </View>
    </View>
  );
  return (
    <View style={styles.memoryRow}>
      <Text numberOfLines={1} style={[styles.memoryCopy, styles.memoryText, { color: colors.muted }]}>
        <Text style={{ color: colorOpacity(colors.foreground, .8), fontWeight: '500' }}>{item.memoryKey}</Text>{t.separator}{item.value}
      </Text>
      <View style={styles.memoryRowActions}>
        <SettingsButton label={t.edit} icon={Pencil} iconOnly extraSmall variant="ghost" onPress={() => setEditing(item.value)} />
        <SettingsButton label={t.delete} icon={Trash2} iconOnly extraSmall variant="ghost" onPress={() => setConfirming(true)} />
      </View>
    </View>
  );
}

function PreferenceMemory({ session }: { session: SessionHost }) {
  const t = useSettingsMessages().chatPage.memory;
  const { colors, controlAccent, mutedSurface } = useMobileTheme();
  const toast = useSettingsToast();
  const list = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<UserMemoryResponse[]>(session, MEMORY_PATH, 'GET', undefined, signal), [session]));
  const [adding, setAdding] = useState(false);
  const [localItems, setLocalItems] = useState<Preference[]>();
  const items = localItems ?? list.value?.filter((item) => item.scope === 'preference') ?? [];
  const atLimit = items.length >= MAX_PREFERENCES;
  const upsert = (preference: Preference) => setLocalItems((current = items) => current.some((item) => item.memoryKey === preference.memoryKey)
    ? current.map((item) => item.memoryKey === preference.memoryKey ? preference : item) : [preference, ...current]);
  return <SettingsSection title={t.sectionTitle}>
    <View style={styles.memoryBody}>
      <View style={styles.memoryHeader}>
        <Text style={[styles.memoryLabel, { color: colors.muted }]}>{list.value ? items.length : '--'} / {MAX_PREFERENCES}</Text>
        <SettingsButton label={atLimit ? t.full : t.addPreference} icon={Plus} small variant="ghost"
          style={styles.memoryAdd} disabled={!list.value || atLimit} onPress={() => setAdding(true)} />
      </View>
      {list.error ? <ResourceState error={list.error} retry={list.retry} /> : !list.value ? (
        <View style={styles.memoryList}>
          <View style={[styles.memorySkeleton, { backgroundColor: controlAccent }]} />
          <View style={[styles.memorySkeleton, { width: '80%', backgroundColor: controlAccent }]} />
        </View>
      ) : !items.length ? (
        <View style={[styles.memoryEmpty, { backgroundColor: colorOpacity(mutedSurface, .3) }]}>
          <Text style={[styles.memoryText, { color: colors.muted }]}>{t.empty}</Text>
        </View>
      ) : <View style={styles.memoryList}>
        {items.map((item) => <PreferenceRow key={item.memoryKey} session={session} item={item}
          onSave={(preference) => { upsert(preference); toast.show(t.updated); }}
          onDelete={(key) => {
            setLocalItems((current = items) => current.filter((entry) => entry.memoryKey !== key));
            toast.show(t.deleted);
          }} />)}
      </View>}
    </View>
    {adding && <MemoryEditor session={session} close={() => setAdding(false)} complete={(preference) => {
      upsert(preference);
      setAdding(false);
      toast.show(t.added);
    }} />}
  </SettingsSection>;
}

export function ChatSettings({ session }: { session: SessionHost }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const t = useSettingsText();
  const { colors, controlAccent } = useMobileTheme();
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
  const loading = !preferences.loaded || !models.value && !models.error || !context.value && !context.error ||
    flags.billingGating && !billing.value && !billing.error;
  const disabled = loading || action.busy;
  const apply = (key: string, value: string) => { void action.run(() => preferences.update({ [key]: value })); };
  const toggle = (key: string, label: string, detail: string, defaultValue = true, unavailable = false) => (
    <SettingsSwitch key={key} label={label} detail={detail} disabled={disabled || unavailable}
      value={!unavailable && (defaultValue ? settings[key] !== 'false' : settings[key] === 'true')}
      onChange={(value) => apply(key, String(value))} />
  );
  const changeAppearance = (key: string, value: string) => void appearanceAction.run(() => patchAppearance(session, { [key]: value }));
  const modelOptions = useMemo(() => {
    const groups = new Map<string, PublicModelResponse[]>();
    for (const model of models.value ?? []) {
      const { key } = resolveModelPresentationGroup(model);
      const group = groups.get(key);
      if (group) group.push(model);
      else groups.set(key, [model]);
    }
    return [...groups.values()].flatMap((group) => group.flatMap((model) => {
      const value = model.platformModelName?.trim();
      if (!value || !parseKindsJSON(model.kindsJSON).includes('chat')) return [];
      return [{ value, label: modelDisplayName(model), icon: model.icon || model.vendor }];
    }));
  }, [models.value]);
  const modelIcons = useMemo(() => new Map(modelOptions.map(({ value, icon }) => [value, icon])), [modelOptions]);
  const selectedModel = settings['chat.default_model']?.trim();
  const sendShortcut = resolveChatSendShortcut(settings['chat.send_on_enter']);
  const shortcutOptions = [
    { value: 'enter', label: 'Enter' }, { value: platformModifierShortcut, label: platformModifierShortcut === 'meta_enter' ? 'Command+Enter' : 'Ctrl+Enter' },
  ];
  const inputHeight = settings['chat.input_height'];
  const fileSetting = settings['chat.file_mode'];
  const fileMode = fileSetting === 'full_context' || fileSetting === 'rag' ? fileSetting : 'auto';
  const billingUnavailable = !flags.billingGating || !billing.value || billing.value.config.mode === 'self';
  return <>
    {!preferences.loaded && preferences.error && <ResourceState error={preferences.error} retry={() => void preferences.retry()} />}
    {action.error && <SettingNote error>{action.error}</SettingNote>}
    <SettingsSection title={defaultModel.sectionTitle}>
      <SettingsFields style={styles.chatFields}>
        <SettingsFieldRow label={defaultModel.title} detail={defaultModel.description}>
          {loading ? <View accessibilityLabel={t('正在加载模型', 'Loading models')} style={[styles.modelSkeleton, { backgroundColor: controlAccent }]} />
            : <SettingsSelect search searchPlaceholder={t('搜索模型', 'Search models')} minMenuWidth={320} valueAlign="responsive-end"
              label={defaultModel.title} value={selectedModel && modelIcons.has(selectedModel) ? selectedModel : ''}
              options={[{ value: '', label: defaultModel.systemRecommended }, ...modelOptions]}
              whenEmpty={<Text style={[styles.emptyOption, { color: colors.muted }]}>{t('没有匹配的模型', 'No matching models')}</Text>}
              renderOption={({ value }) => value
                ? <SettingsModelIcon origin={session.origin} size={14} icon={modelIcons.get(value)} allowExternal />
                : <Sparkles size={14} color={colors.muted} strokeWidth={1} />}
              disabled={disabled} onChange={(value) => apply('chat.default_model', value)} />}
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
          <SettingsSelect label={input.shortcutTitle} value={sendShortcut} options={shortcutOptions} valueAlign="responsive-end"
            disabled={disabled} onChange={(value) => apply('chat.send_on_enter', value)} />
        </SettingsFieldRow>
        <SettingsFieldRow label={input.heightTitle} detail={input.heightDescription}>
          <SettingsSelect label={input.heightTitle} value={inputHeight === 'compact' || inputHeight === 'loose' ? inputHeight : 'standard'} valueAlign="responsive-end"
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
    <ChatSpeechSettings session={session} loading={loading} />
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
        <ChatDisplayAppearance width={parseChatContentWidth(settings['chat.content_width'])} disabled={disabled} appearanceBusy={appearanceAction.busy}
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
        <SettingsSelect label={file.modeTitle} value={fileMode} valueAlign="responsive-end"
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
  modelSkeleton: { width: '100%', height: 32, borderRadius: 6 },
  emptyOption: { paddingHorizontal: 8, paddingVertical: 10, fontSize: 12 },
  dialogFooter: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8 },
  memoryBody: { gap: 8 },
  memoryList: { gap: 4 },
  memoryHeader: { height: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  memoryAdd: { paddingHorizontal: 8 },
  memorySkeleton: { width: '100%', height: 36, borderRadius: 6 },
  memoryEmpty: { height: 36, justifyContent: 'center', borderRadius: 6, paddingHorizontal: 10 },
  memoryRow: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 6 },
  memoryRowActions: { flexDirection: 'row', gap: 2 },
  memoryCopy: { flex: 1, minWidth: 0 },
  memoryText: { fontSize: 12, lineHeight: 20 },
  memoryLabel: { fontSize: 11, lineHeight: 16, fontVariant: ['tabular-nums'] },
  memoryEdit: { flexDirection: 'row', gap: 8, borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8 },
  memoryEditField: { flex: 1, minWidth: 0, gap: 4 },
  memoryEditInput: { height: 56, fontSize: 12, lineHeight: 19, paddingHorizontal: 10, paddingVertical: 6 },
  memoryEditActions: { paddingTop: 20, gap: 4 },
  memoryConfirm: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 8 },
  memoryConfirmActions: { flexDirection: 'row', gap: 4 },
});
