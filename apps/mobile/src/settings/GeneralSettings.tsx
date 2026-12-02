import type { FileUploadResponse, PatchMeRequest } from '@deeix/api-contract';
import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { Sparkles, Upload } from 'lucide-react-native';
import { useState, useSyncExternalStore } from 'react';
import { Linking, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { isDisplayNameLengthValid, isUsernamePolicyValid, normalizeUsernameInput } from '@deeix/core';
import { appendMultipartFile } from '../pictures/native-multipart';
import { readData, type SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { parseObject, patchAppearance, patchProfile, settingRequest } from './api';
import { useNativeCompletionNotifications } from './completion-notifications';
import { ProfileAvatar } from './ProfileAvatar';
import {
  ActionState, SettingDialog, SettingNote, useSettingAction, useSettingsText, useSettingsToast,
} from './controls';
import { GeneralAppearance } from './GeneralAppearance';
import { useSettingsMessages } from './messages';
import { SettingsButton, SettingsField, SettingsFields, SettingsSection, SettingsSelect, SettingsSeparator, SettingsSwitch, SettingsTextInput } from './settings-layout';

type ProfileDraft = Required<Pick<PatchMeRequest, 'displayName' | 'timezone' | 'profilePreferences'>> & { username: string };

function AvatarDialog({ session, close }: { session: SessionHost; close: () => void }) {
  const t = useSettingsText();
  const text = useSettingsMessages().generalPage.avatarDialog;
  const [value, setValue] = useState(session.user.avatarURL || '');
  const [preview, setPreview] = useState('');
  const action = useSettingAction();
  const change = (next: string) => { setValue(next); setPreview(''); };
  const chooseFile = () => void action.run(async () => {
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.9 });
    if (picked.canceled) return;
    const asset = picked.assets[0];
    if (!asset) return;
    const form = new FormData();
    form.append('purpose', 'avatar');
    appendMultipartFile(form, 'file', { uri: asset.uri, name: asset.fileName || 'avatar.jpg', mimeType: asset.mimeType || 'image/jpeg' });
    const result = await readData<FileUploadResponse>(await session.request('/api/v1/files', { method: 'POST', body: form }));
    if (!result.file?.fileID) throw new Error(t('服务器未返回头像文件', 'The server did not return an avatar file'));
    setValue('file:' + result.file.fileID);
    setPreview(asset.uri);
  });
  const save = () => void action.run(async () => {
    const next = value.trim();
    if (next && !/^(?:file:file_|generated:github:\d+$|https?:\/\/)/.test(next)) throw new Error(t('请输入有效的 HTTP 或 HTTPS 图片地址', 'Enter a valid HTTP or HTTPS image URL'));
    await patchProfile(session, { avatarURL: next });
    close();
  });
  return <SettingDialog workspace title={text.title} description={text.description} onClose={() => { if (!action.busy) close(); }}>
    <View style={styles.avatarPreview}>
      <ProfileAvatar session={session} value={value} preview={preview} size={64} rounded />
    </View>
    <View style={styles.avatarActions}>
      <SettingsButton label={text.upload} icon={Upload} small variant="ghost" disabled={action.busy} onPress={chooseFile} />
      <SettingsButton label={text.generate} icon={Sparkles} small variant="ghost" disabled={action.busy} onPress={() => {
        const seed = new DataView(Crypto.getRandomBytes(4).buffer).getUint32(0);
        change('generated:github:' + seed);
      }} />
    </View>
    <SettingsField label={text.avatarURL}>
      <SettingsTextInput accessibilityLabel={text.avatarURL} placeholder="https://example.com/avatar.png" autoCapitalize="none" autoCorrect={false}
        value={value.startsWith('file:') || value.startsWith('generated:') ? '' : value} onChangeText={change} editable={!action.busy} />
    </SettingsField>
    <ActionState state={action} />
    <View style={styles.footer}>
      {!!value && <SettingsButton label={t('清除', 'Clear')} variant="ghost" disabled={action.busy} onPress={() => change('')} />}
      <SettingsButton label={t('取消', 'Cancel')} variant="ghost" disabled={action.busy} onPress={close} />
      <SettingsButton label={text.apply} variant="primary" disabled={action.busy} onPress={save} />
    </View>
  </SettingDialog>;
}

function fromUser(user: SessionHost['user']): ProfileDraft {
  return {
    username: user.username, displayName: user.displayName ?? '',
    timezone: user.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    profilePreferences: user.profilePreferences ?? '',
  };
}

export function GeneralSettings({ session }: { session: SessionHost }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const t = useSettingsText();
  const messages = useSettingsMessages();
  const { profile, notifications: notificationText } = messages.generalPage;
  const { updatePreferences } = useMobileTheme();
  const { width } = useWindowDimensions();
  const [draft, setDraft] = useState(() => fromUser(session.user));
  const [avatar, setAvatar] = useState(false);
  const profileAction = useSettingAction();
  const appearanceAction = useSettingAction();
  const notifications = useNativeCompletionNotifications(session);
  const notificationAction = useSettingAction();
  const toast = useSettingsToast();
  const user = session.user;
  const saved = fromUser(user);
  const dirty = Object.keys(saved).some((key) => saved[key as keyof ProfileDraft] !== draft[key as keyof ProfileDraft]);
  const update = (key: keyof ProfileDraft, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const save = () => void profileAction.run(async () => {
    const username = normalizeUsernameInput(draft.username);
    const changeUsername = !user.usernameChangedAt && username !== user.username;
    if (changeUsername && !isUsernamePolicyValid(username)) {
      throw new Error(t('用户名须为 3–16 位，使用字母、数字、下划线或连字符', 'Use 3–16 letters, numbers, underscores, or hyphens for the username'));
    }
    if (saved.displayName !== draft.displayName && !isDisplayNameLengthValid(draft.displayName)) {
      throw new Error(t('显示名称须为 3–16 个字符', 'Display names must be 3–16 characters'));
    }
    const change: PatchMeRequest = {};
    for (const key of ['displayName', 'timezone', 'profilePreferences'] as const) {
      if (draft[key] !== saved[key]) change[key] = draft[key];
    }
    if (changeUsername) {
      await settingRequest(session, '/me/username', 'PATCH', { username });
      await session.reloadUser();
    }
    if (Object.keys(change).length) await patchProfile(session, change);
    setDraft(fromUser(session.user));
    toast.show(t('个人资料已保存', 'Profile saved'));
  });
  const appearance = parseObject(user.appearancePreferences);
  const timezoneList = Intl.supportedValuesOf?.('timeZone') ?? [];
  const zones = Array.from(new Set(['UTC', saved.timezone, ...timezoneList])).map((value) => ({ value, label: value }));
  return <>
    <SettingsSection title={messages.profile} actions={dirty ? <>
      <SettingsButton label={t('重置', 'Reset')} small variant="ghost" onPress={() => setDraft(fromUser(session.user))} disabled={profileAction.busy} />
      <SettingsButton label={profileAction.busy ? t('保存中', 'Saving') : t('保存', 'Save')} small variant="primary" onPress={save} disabled={profileAction.busy} />
    </> : undefined}>
      <SettingsFields>
        <SettingsFields style={width >= 1280 ? styles.profileRow : undefined}>
          <View style={width >= 1280 ? styles.avatarColumn : undefined}>
            <SettingsField label={profile.avatar}>
              <Pressable accessibilityRole="button" accessibilityLabel={messages.generalPage.avatarDialog.title} disabled={profileAction.busy}
                onPress={() => setAvatar(true)} style={({ pressed }) => [styles.avatar, pressed && { opacity: .85 }]}>
                <ProfileAvatar session={session} size={36} rounded />
              </Pressable>
            </SettingsField>
          </View>
          <View style={width >= 1280 ? styles.profileColumn : undefined}>
            <SettingsField label={profile.username} detail={user.initialUsernameRequired ? messages.generalPage.toast.initialUsernameRequired : undefined}>
              <SettingsTextInput accessibilityLabel={profile.username} value={draft.username} placeholder={profile.usernamePlaceholder}
                onChangeText={(value) => update('username', value.toLowerCase())} editable={!user.usernameChangedAt && !profileAction.busy}
                maxLength={16} autoCapitalize="none" autoCorrect={false} />
            </SettingsField>
          </View>
          <View style={width >= 1280 ? styles.profileColumn : undefined}>
            <SettingsField label={profile.displayName}>
              <SettingsTextInput accessibilityLabel={profile.displayName} value={draft.displayName} placeholder={profile.displayNamePlaceholder}
                onChangeText={(value) => update('displayName', value)} maxLength={16} editable={!profileAction.busy} />
            </SettingsField>
          </View>
        </SettingsFields>
        <SettingsField label={profile.timezone}>
          {zones.length > 2 ? <SettingsSelect label={profile.timezone} value={draft.timezone} options={zones}
            onChange={(value) => update('timezone', value)} disabled={profileAction.busy} search />
            : <SettingsTextInput accessibilityLabel={profile.timezone} value={draft.timezone} onChangeText={(value) => update('timezone', value)}
              editable={!profileAction.busy} autoCapitalize="none" autoCorrect={false} placeholder="Asia/Shanghai" />}
        </SettingsField>
        <SettingsField label={profile.conversationPreferences}>
          <SettingsTextInput multiline accessibilityLabel={profile.conversationPreferences} placeholder={profile.conversationPreferencesPlaceholder}
            value={draft.profilePreferences} maxLength={1024} onChangeText={(value) => update('profilePreferences', value)} editable={!profileAction.busy} />
        </SettingsField>
      </SettingsFields>
      <ActionState state={profileAction} />
    </SettingsSection>
    <SettingsSeparator />
    <SettingsSection title={messages.notifications}>
      <SettingsSwitch label={notificationText.responseCompletionTitle}
        detail={notificationText.responseCompletionDescription + '\n' + (notifications.supported
          ? t('模型完成回复后，应用会发送系统通知。', 'The app sends a system notification when a model finishes replying.')
          : t('此设备不支持系统通知。', 'This device does not support system notifications.'))}
        value={notifications.enabled} disabled={!notifications.supported || notificationAction.busy} onChange={(value) => void notificationAction.run(async () => {
          if (!await notifications.setEnabled(value)) throw new Error(t('请在系统设置中允许通知。', 'Allow notifications in system settings.'));
        })} />
      {notificationAction.error && <View style={styles.footer}>
        <SettingsButton label={t('打开系统设置', 'Open system settings')} onPress={() => void Linking.openSettings().catch(() => {})} />
      </View>}
      {notificationAction.error && <SettingNote error>{notificationAction.error}</SettingNote>}
    </SettingsSection>
    <SettingsSeparator />
    <GeneralAppearance fontSize={typeof appearance.fontSize === 'string' ? appearance.fontSize : 'standard'} toastPosition={toast.position} busy={appearanceAction.busy}
      onPreset={(preset) => void appearanceAction.run(async () => {
        await patchAppearance(session, { preset });
        updatePreferences({ preset });
        toast.show(t('主题配色已更新', 'Theme colors updated'));
      })}
      onFontSize={(fontSize) => void appearanceAction.run(async () => {
        await patchAppearance(session, { fontSize });
        toast.show(t('字号已更新', 'Font size updated'));
      })}
      onToastPosition={(value) => void appearanceAction.run(async () => {
        await toast.save(value);
        toast.show(messages.generalPage.appearance.toastPositionPreview);
      })}
      state={appearanceAction.error ? <SettingNote error>{appearanceAction.error}</SettingNote> : null} />
    {avatar && <AvatarDialog session={session} close={() => setAvatar(false)} />}
  </>;
}

const styles = StyleSheet.create({
  profileRow: { flexDirection: 'row' },
  avatarColumn: { width: 132 },
  profileColumn: { flex: 1, minWidth: 0 },
  avatar: { alignSelf: 'flex-start', borderRadius: 18 },
  avatarPreview: { alignItems: 'center', paddingTop: 6 },
  avatarActions: { flexDirection: 'row', justifyContent: 'center', gap: 6 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
});
