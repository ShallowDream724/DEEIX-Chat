import type { Voice } from '@deeix/api-contract';
import { Check, ChevronsUpDown, Search } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutRectangle } from 'react-native';
import { FISH_VOICE_PRESETS } from '../../../web/shared/lib/fish-voice-presets';
import type { SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { settingRequest } from './api';
import { useSettingsMessages } from './messages';
import { colorOpacity, SettingsButton, SettingsPopover, SettingsTextInput } from './settings-layout';

const languageAliases = {
  zh: ['Chinese', 'Mandarin', '中文', '普通话', '普通話', '汉语', '漢語', '中国語'],
  en: ['English', '英语', '英語', '英文'],
  ja: ['Japanese', '日语', '日語', '日文', '日本語'],
};

type Preset = typeof FISH_VOICE_PRESETS[number];
type VoiceDirectory = { query: string; voices?: Voice[] };

export function normalizeVoiceID(value?: string) {
  const id = value?.trim();
  return id && /^[a-f0-9]{32}$/i.test(id) ? id.toLowerCase() : undefined;
}

function normalizeVoiceQuery(value: string) {
  return value.normalize('NFKC').toLowerCase();
}

function normalizeVoiceName(value: string) {
  const name = value.trim();
  return name && !/\p{Cc}/u.test(name) ? Array.from(name).slice(0, 120).join('').trimEnd() : undefined;
}

export function ChatSpeechVoicePicker({ session, provider, defaultVoice, voices = [], value, valueName, disabled, error, onChange }: {
  session: SessionHost;
  provider: string;
  defaultVoice?: string;
  voices?: readonly Voice[];
  value?: string;
  valueName?: string;
  disabled: boolean;
  error?: string;
  onChange: (voice?: string, name?: string) => Promise<boolean>;
}) {
  const text = useSettingsMessages().chatPage.speech;
  const { colors, input, dark, controlAccent } = useMobileTheme();
  const trigger = useRef<View>(null);
  const saving = useRef(false);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const [inputValue, setInputValue] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<VoiceDirectory>();
  const [selecting, setSelecting] = useState(false);
  const query = inputValue.trim();
  const pastedVoice = normalizeVoiceID(query);
  const open = anchor !== undefined;
  const locale = session.user.locale === 'en-US' ? 'en-US' : 'zh-CN';
  const languageNames = useMemo(() => typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(locale, { type: 'language' }) : undefined, [locale]);
  const languageList = useMemo(() => typeof Intl.ListFormat === 'function' ? new Intl.ListFormat(locale, { style: 'narrow', type: 'conjunction' }) : undefined, [locale]);

  useEffect(() => {
    setResult(undefined);
    if (!open || pastedVoice) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ provider });
      if (query) params.set('q', query);
      void settingRequest<{ voices: Voice[] }>(session, '/speech/tts/voices?' + params.toString(), 'GET', undefined, controller.signal).then(
        ({ voices }) => { if (!controller.signal.aborted) setResult({ query, voices }); },
        () => { if (!controller.signal.aborted) setResult({ query }); },
      );
    }, query ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [open, pastedVoice, provider, session, query, attempt]);

  const catalog = open && !pastedVoice && result?.query === query ? result : undefined;
  const presets = new Map<string, Preset>(provider === 'fish-audio' ? FISH_VOICE_PRESETS.map((preset) => [preset.id, preset]) : []);
  const presetVoices = [...presets.values()].map((preset) => ({ ...preset, description: text.fishVoiceDescriptions[preset.key] }));
  const listed = voices.filter(({ id }) => !presets.has(id)).map((voice) => voice.id === 'default' ? { ...voice, name: text.voiceVendorDefault } : voice);
  const directory = catalog?.voices ?? [];
  const known = new Map([...listed, ...directory, ...presetVoices].map((voice) => [voice.id, voice]));
  const defaultName = defaultVoice === 'default' ? text.voiceVendorDefault : defaultVoice ? known.get(defaultVoice)?.name ?? defaultVoice : undefined;
  const siteDefault: Voice = { id: '', name: defaultName ? text.siteDefaultValue.replace('{value}', defaultName) : text.siteDefault };
  const selected: Voice = value ? known.get(value) ?? { id: value, name: valueName || value } : siteDefault;
  const pinned = new Map<string, Voice>([siteDefault, ...presetVoices, ...listed, selected].map((voice) => [voice.id, voice]));
  const normalizedQuery = normalizeVoiceQuery(query);
  const localMatches = [...pinned.values()].filter((voice) => {
    const preset = presets.get(voice.id);
    const searchable = preset ? [voice.name, preset.locale, text.fishVoiceLanguages[preset.locale], ...languageAliases[preset.locale]] : [voice.name, voice.id];
    return !query || searchable.some((name) => normalizeVoiceQuery(name).includes(normalizedQuery));
  });
  const options: Voice[] = pastedVoice ? [known.get(pastedVoice) ?? (selected.id === pastedVoice ? selected : { id: pastedVoice, name: pastedVoice })]
    : [...new Map([...localMatches, ...directory.map((voice) => known.get(voice.id) ?? voice)]
      .map((voice) => [voice.id, voice])).values()];
  const status = pastedVoice ? '' : !catalog ? text.voiceSearchLoading : !catalog.voices ? text.voiceSearchFailed :
    query && options.length === 0 ? text.voiceSearchEmpty : '';
  const selectionError = selecting ? error : undefined;

  const close = () => { setAnchor(undefined); setInputValue(''); setSelecting(false); };
  const choose = async (voice: Voice) => {
    if (saving.current || disabled) return;
    const name = normalizeVoiceID(voice.id) && normalizeVoiceID(voice.name) !== voice.id ? normalizeVoiceName(voice.name) : undefined;
    if (voice.id === selected.id && (!name || name === valueName)) { close(); return; }
    saving.current = true;
    setSelecting(true);
    try {
      if (await onChange(voice.id || undefined, name)) close();
    } finally { saving.current = false; }
  };

  const languageLabel = (voice: Voice) => {
    const preset = presets.get(voice.id);
    if (preset) return text.fishVoiceLanguages[preset.locale];
    const names = (voice.languages ?? []).map((code) => {
      try { return languageNames?.of(code) ?? code; } catch { return code; }
    });
    return languageList?.format(names) ?? names.join(', ');
  };

  return <View ref={trigger} collapsable={false} style={styles.triggerContainer}>
    <Pressable accessibilityRole="combobox" accessibilityLabel={text.voiceTitle} accessibilityValue={{ text: selected.name }}
      accessibilityState={{ disabled, expanded: open }} disabled={disabled}
      onPress={() => trigger.current?.measureInWindow((x, y, width, height) => setAnchor({ x, y, width, height }))}
      style={[styles.trigger, {
        backgroundColor: dark ? colorOpacity(input, .3) : 'transparent', borderColor: colorOpacity(input, .4), opacity: disabled ? .5 : 1,
      }]}>
      <Text numberOfLines={1} style={[styles.triggerLabel, { color: colors.foreground }]}>{selected.name}</Text>
      <ChevronsUpDown size={14} color={colors.muted} />
    </Pressable>
    {anchor && <SettingsPopover anchor={anchor} minWidth={352} preferredHeight={356} align="end" style={styles.popover}
      onClose={() => { if (!saving.current) close(); }}>
      <View style={[styles.search, { borderColor: colors.border }]}>
        <Search size={16} color={colors.muted} />
        <SettingsTextInput accessibilityLabel={text.voiceSearch} placeholder={text.voiceSearch} value={inputValue}
          autoCapitalize="none" autoCorrect={false} editable={!disabled} style={styles.searchInput}
          onChangeText={(next) => setInputValue(Array.from(next).slice(0, 80).join(''))} />
      </View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={options.length ? styles.options : undefined}>
        {options.map((voice) => {
          const active = voice.id === selected.id;
          const label = voice.id === pastedVoice && voice.name === voice.id ? text.voiceUseID.replace('{id}', voice.id) : voice.name;
          const details = [languageLabel(voice), voice.description].filter(Boolean).join(' · ');
          return <Pressable key={voice.id} accessibilityRole="menuitem" accessibilityLabel={details ? label + ', ' + details : label}
            accessibilityState={{ selected: active, disabled }} disabled={disabled} onPress={() => void choose(voice)}
            style={({ pressed }) => [styles.option, pressed && { backgroundColor: controlAccent }]}>
            <Check size={14} color={colors.foreground} opacity={active ? 1 : 0} />
            <View style={styles.optionCopy}>
              <Text numberOfLines={1} style={[styles.optionName, { color: colors.foreground }]}>{label}</Text>
              {!!details && <Text numberOfLines={2} style={[styles.optionDescription, { color: colors.muted }]}>{details}</Text>}
            </View>
          </Pressable>;
        })}
      </ScrollView>
      {!!(selectionError || status) && <View style={[styles.status, { borderColor: colors.border }]}>
        <Text accessibilityLiveRegion="polite" style={[styles.statusText, { color: selectionError ? colors.danger : colors.muted }]}>{selectionError || status}</Text>
        {!selectionError && status === text.voiceSearchFailed && <SettingsButton label={text.voiceSearchRetry} extraSmall variant="ghost"
          onPress={() => setAttempt((previous) => previous + 1)} />}
      </View>}
    </SettingsPopover>}
  </View>;
}

const styles = StyleSheet.create({
  triggerContainer: { width: '100%', minWidth: 0 },
  trigger: { height: 32, borderWidth: 1, borderRadius: 6, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 8 },
  triggerLabel: { flex: 1, fontSize: 12, lineHeight: 18 },
  popover: { padding: 0, overflow: 'hidden' },
  search: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  searchInput: { flex: 1, minWidth: 0, borderWidth: 0, backgroundColor: 'transparent', paddingHorizontal: 0 },
  options: { padding: 4 },
  option: { flexDirection: 'row', alignItems: 'center', minHeight: 32, gap: 8, borderRadius: 4, paddingHorizontal: 8, paddingVertical: 6 },
  optionCopy: { flex: 1, minWidth: 0 },
  optionName: { fontSize: 12, lineHeight: 18 },
  optionDescription: { fontSize: 12, lineHeight: 16 },
  status: { minHeight: 32, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 4, borderTopWidth: StyleSheet.hairlineWidth },
  statusText: { flex: 1, fontSize: 12, lineHeight: 16 },
});
