import type { SpeechCapabilities } from '@deeix/api-contract';
import { Save } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { parseObject, settingRequest, useNativeUserSettings, useSettingsResource } from './api';
import { ChatSpeechVoicePicker, normalizeVoiceID } from './ChatSpeechVoicePicker';
import { ResourceState, SettingNote, useSettingAction, useSettingsText } from './controls';
import { useSettingsMessages } from './messages';
import { colorOpacity, SettingsButton, SettingsFieldRow, SettingsFields, SettingsSection, SettingsSelect, SettingsTextInput } from './settings-layout';

type SpeechPreferences = Partial<Record<'voice' | 'voice_name' | 'speed' | 'style', string>>;

function readProviderPreferences(value: string | undefined, provider: string) {
  const entry = parseObject(value)[provider];
  return entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : {};
}

export function ChatSpeechSettings({ session, loading }: { session: SessionHost; loading: boolean }) {
  const t = useSettingsText();
  const text = useSettingsMessages().chatPage.speech;
  const { colors } = useMobileTheme();
  const action = useSettingAction();
  const preferences = useNativeUserSettings(session);
  const [styleDraft, setStyleDraft] = useState<{ provider: string; value: string }>();
  const speech = useSettingsResource(useCallback((signal: AbortSignal) =>
    settingRequest<SpeechCapabilities>(session, '/speech/capabilities', 'GET', undefined, signal), [session]));
  const capability = speech.value?.selected_tts_provider
    ? speech.value.tts?.find((item) => item.id === speech.value?.selected_tts_provider) : speech.value?.tts?.[0];
  const provider = capability?.id ?? '';
  const autoRead = preferences.settings['chat.auto_read_replies'];
  const selected = readProviderPreferences(preferences.settings['chat.speech_preferences'], provider);
  const preferredVoice = typeof selected.voice === 'string' ? selected.voice : provider === 'deepseek' ? preferences.settings['chat.speech_voice'] : undefined;
  const voice = capability?.voices?.find(({ id }) => id === preferredVoice)?.id ??
    (capability?.supports_voice_search ? normalizeVoiceID(preferredVoice) : undefined);
  const defaultVoice = (capability?.supports_voice_search ? capability.default_voice :
    capability?.voices?.find(({ id }) => id === capability.default_voice)?.id) ?? capability?.voices?.[0]?.id;
  const speed = capability?.speeds?.find(({ id }) => id === selected.speed)?.id ?? '';
  const defaultSpeed = capability?.speeds?.find(({ id }) => id === capability.default_speed)?.id ?? capability?.speeds?.[0]?.id;
  const defaultStyle = capability?.default_style ?? '';
  const maxStyleLength = capability?.max_style_characters ?? 500;
  const styleOverride = typeof selected.style === 'string' && (!capability?.max_style_characters || Array.from(selected.style).length <= maxStyleLength)
    ? selected.style : undefined;
  const savedStyle = styleOverride ?? defaultStyle;
  const style = styleDraft && styleDraft.provider === provider ? styleDraft.value : savedStyle;
  const dirty = style !== savedStyle;
  const disabled = loading || !preferences.loaded || action.busy;
  const defaultLabel = (value?: string) => ({ value: '', label: value ? text.siteDefaultValue.replace('{value}', value) : text.siteDefault });
  const voices = capability?.voices?.map(({ id, name }) => ({ value: id,
    label: provider === 'deepseek' && (id === 'stella' || id === 'tide') ? text[id] : name,
  })) ?? [];
  const speeds = capability?.speeds?.map(({ id, name }) => ({ value: id,
    label: id === 'slow' || id === 'normal' || id === 'fast' ? text.speeds[id] : name,
  })) ?? [];

  const savePreference = async (change: SpeechPreferences) => {
    if (!capability || disabled) return false;
    let saved = false;
    await action.run(async () => {
      await preferences.update((current) => {
        const data = parseObject(current['chat.speech_preferences']);
        const next = { ...readProviderPreferences(current['chat.speech_preferences'], provider), ...change };
        if ('voice' in change && (!change.voice || !change.voice_name)) delete next.voice_name;
        for (const field of ['voice', 'voice_name', 'speed', 'style'] as const) {
          if (next[field] === undefined) delete next[field];
        }
        if (Object.keys(next).length) data[provider] = next;
        else delete data[provider];
        return {
          'chat.speech_preferences': JSON.stringify(data),
          ...(provider === 'deepseek' && 'voice' in change && !change.voice ? { 'chat.speech_voice': '' } : {}),
        };
      });
      saved = true;
    });
    return saved;
  };
  const saveStyle = async (value?: string) => {
    if (await savePreference({ style: value })) setStyleDraft(undefined);
  };

  return <SettingsSection title={text.sectionTitle} actions={capability?.supports_style && dirty ? (
    <SettingsButton label={action.busy ? t('保存中', 'Saving') : t('保存', 'Save')}
      variant="primary" small icon={Save} onPress={() => void saveStyle(style)} disabled={disabled} />
  ) : undefined}>
    <SettingsFields style={styles.fields}>
      <SettingsFieldRow label={text.autoReadTitle} detail={capability ? text.autoReadDescription : text.unavailable}>
        <SettingsSelect label={text.autoReadTitle} value={autoRead === 'true' || autoRead === 'false' ? autoRead : 'inherit'}
          options={[
            { value: 'inherit', label: text.siteDefaultValue.replace('{value}', speech.value?.auto_read_replies_default ? text.autoReadOn : text.autoReadOff) },
            { value: 'true', label: text.autoReadOn }, { value: 'false', label: text.autoReadOff },
          ]} disabled={disabled || !capability} onChange={(value) => void action.run(() => preferences.update({ 'chat.auto_read_replies': value }))} />
      </SettingsFieldRow>
      {(capability?.supports_voice_search || voices.length > 0) && <SettingsFieldRow label={text.voiceTitle} detail={text.voiceDescription}>
        {capability?.supports_voice_search ? <ChatSpeechVoicePicker key={JSON.stringify([session.user.publicID, provider, capability.configuration_version])}
          session={session} provider={provider} defaultVoice={defaultVoice} voices={capability.voices}
          value={voice} valueName={typeof selected.voice_name === 'string' ? selected.voice_name : undefined} disabled={disabled} error={action.error}
          onChange={(value, name) => savePreference({ voice: value, voice_name: name })} />
          : <SettingsSelect label={text.voiceTitle} value={voice ?? ''} disabled={disabled}
            options={[defaultLabel(voices.find(({ value }) => value === defaultVoice)?.label), ...voices]}
            onChange={(value) => void savePreference({ voice: value || undefined })} />}
      </SettingsFieldRow>}
      {speeds.length > 0 && <SettingsFieldRow label={text.speedTitle}>
        <SettingsSelect label={text.speedTitle} value={speed} disabled={disabled}
          options={[defaultLabel(speeds.find(({ value }) => value === defaultSpeed)?.label), ...speeds]}
          onChange={(value) => void savePreference({ speed: value || undefined })} />
      </SettingsFieldRow>}
      {capability?.supports_style && <View style={styles.styleField}>
        <View style={styles.styleHeader}>
          <Text style={[styles.styleLabel, { color: colorOpacity(colors.foreground, .8) }]}>{text.styleTitle}</Text>
          <SettingsButton label={text.restoreDefault} small variant="ghost" disabled={disabled || !dirty && styleOverride === undefined}
            onPress={() => void saveStyle()} style={styles.restoreButton} />
        </View>
        <SettingsTextInput accessibilityLabel={text.styleTitle} multiline value={style} editable={!disabled}
          onChangeText={(value) => setStyleDraft({ provider, value: Array.from(value).slice(0, maxStyleLength).join('') })}
          style={styles.styleInput} />
      </View>}
    </SettingsFields>
    {speech.error && <ResourceState error={speech.error} retry={speech.retry} />}
    {action.error && <SettingNote error>{action.error}</SettingNote>}
  </SettingsSection>;
}

const styles = StyleSheet.create({
  fields: { gap: 16 },
  styleField: { gap: 8 },
  styleHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  styleLabel: { fontSize: 12, lineHeight: 16, fontWeight: '500', flexShrink: 1 },
  restoreButton: { paddingHorizontal: 8 },
  styleInput: { height: 80, fontSize: 12 },
});
