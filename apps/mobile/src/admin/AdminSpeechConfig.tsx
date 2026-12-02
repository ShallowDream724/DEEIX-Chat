import { ChevronDown } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutRectangle } from 'react-native';
import { FISH_VOICE_PRESETS } from '../../../web/shared/lib/fish-voice-presets';
import { useSettingsText } from '../settings/controls';
import { SettingsPopover } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminConfigButton, AdminConfigField, AdminConfigHint, AdminConfigInput, AdminConfigSelect } from './AdminConfigLayout';

const fishModels = ['s2.1-pro-free', 's2.1-pro', 's2-pro', 'drama-3', 's3-pro', 's1'];
const voiceLocales = { zh: ['普通话', 'Mandarin Chinese'], en: ['英语', 'English'], ja: ['日语', 'Japanese'] } as const;

type SpeechFieldProps = { label: string; dirty?: boolean; disabled?: boolean; value: string; onChange: (value: string) => void };

export function AdminFishVoiceField({ label, dirty, disabled, value, onChange }: SpeechFieldProps) {
  const t = useSettingsText();
  const [editingID, setEditingID] = useState(false);
  const id = value.trim().toLowerCase();
  const preset = FISH_VOICE_PRESETS.find((item) => item.id === id);
  const custom = editingID || Boolean(id && id !== 'default' && !preset);
  const invalid = Boolean(id && id !== 'default' && !/^[0-9a-f]{32}$/.test(id));
  const customLabel = t('自定义音色 ID', 'Custom voice ID');
  return <AdminConfigField label={label} dirty={dirty} control={<AdminConfigSelect label={label}
    value={custom ? 'custom' : preset?.id ?? 'default'} disabled={disabled} options={[
      { value: 'default', label: t('由渠道选择', 'Provider selected') },
      ...FISH_VOICE_PRESETS.map((item) => {
        const [zh, en] = voiceLocales[item.locale];
        return { value: item.id, label: `${item.name} · ${t(zh, en)}` };
      }),
      { value: 'custom', label: customLabel },
    ]} onChange={(next) => {
      setEditingID(next === 'custom');
      if (next !== 'custom') onChange(next);
    }} />}>
    {custom && <AdminConfigInput label={customLabel} value={id === 'default' ? '' : value}
      placeholder={t('32 位十六进制 ID', '32-character hexadecimal ID')} editable={!disabled}
      autoComplete="off" autoCapitalize="none" autoCorrect={false} style={styles.mono} onChangeText={onChange}
      onBlur={() => setEditingID(false)} />}
    {invalid && <AdminConfigHint error>{t('请填写 32 位十六进制 Fish Audio 音色 ID，或清空此项。', 'Enter a 32-character hexadecimal Fish Audio voice ID or leave it blank.')}</AdminConfigHint>}
  </AdminConfigField>;
}

export function AdminFishModelField({ label, dirty, disabled, value, onChange }: SpeechFieldProps) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  return <AdminConfigField label={label} dirty={dirty} control={<View style={styles.field}>
    <View style={styles.input}><AdminConfigInput label={label} value={value} placeholder={fishModels[0]} editable={!disabled}
      autoCapitalize="none" autoCorrect={false} onChangeText={onChange} /></View>
    <View ref={trigger} collapsable={false}>
      <AdminConfigButton label={t('选择模型', 'Select model')} icon={ChevronDown} iconOnly ghost disabled={disabled}
        onPress={() => trigger.current?.measureInWindow((x, y, width, height) => {
          if (width > 0 && height > 0) setAnchor({ x, y, width, height });
        })} />
    </View>
    {anchor && <SettingsPopover anchor={anchor} minWidth={166} onClose={() => setAnchor(undefined)}>
      {fishModels.map((model) => <Pressable accessibilityRole="menuitem" accessibilityState={{ selected: model === value }}
        key={model} onPress={() => { setAnchor(undefined); onChange(model); }} style={styles.option}>
        <Text style={[styles.optionText, { color: colors.foreground }]}>{model}</Text>
      </Pressable>)}
    </SettingsPopover>}
  </View>} />;
}

const styles = StyleSheet.create({
  mono: { fontFamily: 'monospace' },
  field: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 4 },
  input: { flex: 1, minWidth: 0 },
  option: { height: 28, paddingHorizontal: 8, justifyContent: 'center' },
  optionText: { fontSize: 12, includeFontPadding: false },
});
