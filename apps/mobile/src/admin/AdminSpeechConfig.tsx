import { useState } from 'react';
import { StyleSheet } from 'react-native';
import { FISH_VOICE_PRESETS } from '../../../web/shared/lib/fish-voice-presets';
import { useSettingsText } from '../settings/controls';
import { useSettingsMessages } from '../settings/messages';
import { AdminConfigField, AdminConfigHint, AdminConfigInput, AdminConfigSelect } from './AdminConfigLayout';

type SpeechFieldProps = { label: string; dirty?: boolean; disabled?: boolean; value: string; onChange: (value: string) => void };

export function AdminFishVoiceField({ label, dirty, disabled, value, onChange }: SpeechFieldProps) {
  const t = useSettingsText();
  const languages = useSettingsMessages().chatPage.speech.fishVoiceLanguages;
  const [editingID, setEditingID] = useState(false);
  const id = value.trim().toLowerCase();
  const preset = FISH_VOICE_PRESETS.find((item) => item.id === id);
  const custom = editingID || Boolean(id && id !== 'default' && !preset);
  const invalid = Boolean(id && id !== 'default' && !/^[0-9a-f]{32}$/.test(id));
  const customLabel = t('自定义音色 ID', 'Custom voice ID');
  return <AdminConfigField label={label} dirty={dirty} control={<AdminConfigSelect label={label}
    value={custom ? 'custom' : preset?.id ?? 'default'} disabled={disabled} options={[
      { value: 'default', label: t('由渠道选择', 'Provider selected') },
      ...FISH_VOICE_PRESETS.map((item) => ({ value: item.id, label: `${item.name} · ${languages[item.locale]}` })),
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

const styles = StyleSheet.create({
  mono: { fontFamily: 'monospace' },
});
