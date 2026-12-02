import { getRandomBytes } from 'expo-crypto';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { SettingNote, useSettingsText } from '../settings/controls';
import { AccountAvatar } from '../settings/ProfileAvatar';
import { SettingsField, SettingsTextInput } from '../settings/settings-layout';
import { AdminEditorOverlay } from './AdminEditorOverlay';
import { AdminAction } from './AdminPageControls';

export function AdminUserAvatar({ origin, publicID, username, displayName, value, onChange, disabled, size = 36 }: {
  origin: string; publicID?: string; username?: string; displayName?: string;
  value: string; onChange: (value: string) => void; disabled?: boolean; size?: number;
}) {
  const t = useSettingsText();
  const [edit, setEdit] = useState<{ value: string; error?: string }>();
  const user = { publicID, username, displayName };
  const label = t('编辑头像', 'Edit avatar');
  function apply() {
    if (!edit) return;
    const next = edit.value.trim();
    if (next && !/^(?:file:file_|generated:github:\d+$|https?:\/\/)/.test(next)) {
      setEdit({ ...edit, error: t('请输入有效的 HTTP 或 HTTPS 图片地址。', 'Enter a valid HTTP or HTTPS image URL.') });
      return;
    }
    onChange(next);
    setEdit(undefined);
  }
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled}
      onPress={() => setEdit({ value })} style={({ pressed }) => [styles.trigger, pressed && styles.pressed]}>
      <AccountAvatar origin={origin} user={user} value={value} size={size} rounded />
    </Pressable>
    {edit && <AdminEditorOverlay title={label} width={420} onClose={() => setEdit(undefined)} footer={<>
      <AdminAction label={t('取消', 'Cancel')} onPress={() => setEdit(undefined)} />
      <AdminAction label={t('应用', 'Apply')} primary onPress={apply} />
    </>}>
      <View style={styles.preview}>
        <Pressable accessibilityRole="button" accessibilityLabel={t('随机生成头像', 'Generate a random avatar')}
          onPress={() => setEdit({ value: 'generated:github:' + new DataView(getRandomBytes(4).buffer).getUint32(0) })}>
          <AccountAvatar origin={origin} user={user} value={edit.value} size={64} />
        </Pressable>
      </View>
      <SettingsField label={t('头像链接', 'Avatar URL')}>
        <SettingsTextInput accessibilityLabel={t('头像链接', 'Avatar URL')} placeholder="https://example.com/avatar.png"
          value={edit.value.startsWith('file:') || edit.value.startsWith('generated:') ? '' : edit.value}
          autoCapitalize="none" autoCorrect={false} keyboardType="url" onChangeText={(value) => setEdit({ value })} />
      </SettingsField>
      {!!edit.value && <AdminAction label={t('清除', 'Clear')} menuItem onPress={() => setEdit({ value: '' })} />}
      {edit.error && <SettingNote error>{edit.error}</SettingNote>}
    </AdminEditorOverlay>}
  </>;
}

const styles = StyleSheet.create({
  trigger: { alignSelf: 'flex-end' },
  pressed: { opacity: .76 },
  preview: { alignItems: 'center' },
});
