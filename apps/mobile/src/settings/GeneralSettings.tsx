import type { FileUploadResponse, PatchMeRequest } from '@deeix/api-contract';
import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { Sparkles, Upload } from 'lucide-react-native';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { Linking, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { isDisplayNameLengthValid, isUsernamePolicyValid, normalizeUsernameInput } from '@deeix/core';
import { detectCurrentTimeZone, resolveTimeZoneOptions } from '../../../web/shared/lib/time-zone';
import { appendMultipartFile } from '../pictures/native-multipart';
import { readData, type SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { parseObject, patchAppearance, patchProfile, settingRequest } from './api';
import { useNativeCompletionNotifications } from './completion-notifications';
import { ProfileAvatar } from './ProfileAvatar';
import { SettingDialog, SettingNote, useSettingAction, useSettingsText, useSettingsToast } from './controls';
import { GeneralAppearance } from './GeneralAppearance';
import { useSettingsMessages } from './messages';
import { colorOpacity, SettingsButton, SettingsField, SettingsFields, SettingsSection, SettingsSelect, SettingsSeparator, SettingsSwitch, SettingsTextInput } from './settings-layout';

type ProfileDraft = Required<Pick<PatchMeRequest, 'displayName' | 'timezone' | 'profilePreferences'>> & { username: string };

function AvatarDialog({ session, close }: { session: SessionHost; close: () => void }) {
  const t = useSettingsText();
  const { avatarDialog: text, toast: profileText } = useSettingsMessages().generalPage;
  const toast = useSettingsToast();
  const { mutedSurface } = useMobileTheme();
  const [value, setValue] = useState(session.user.avatarURL || '');
  const [preview, setPreview] = useState('');
  const upload = useSettingAction();
  const apply = useSettingAction();
  const busy = upload.busy || apply.busy;
  const error = apply.error || upload.error;
  const change = (next: string) => { setValue(next); setPreview(''); };
  const chooseFile = () => void upload.run(async () => {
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
    toast.show(text.uploaded);
  });
  const save = () => void apply.run(async () => {
    const next = value.trim();
    if (next === (session.user.avatarURL || '')) { close(); return; }
    if (next && !/^(?:file:file_|generated:github:\d+$|https?:\/\/)/.test(next)) throw new Error(t('请输入有效的 HTTP 或 HTTPS 图片地址', 'Enter a valid HTTP or HTTPS image URL'));
    await patchProfile(session, { avatarURL: next });
    close();
    toast.show(profileText.profileUpdated);
  });
  return <SettingDialog workspace title={text.title} description={text.description} onClose={() => { if (!busy) close(); }}>
    <View style={styles.avatarPreview}>
      <ProfileAvatar session={session} value={value} preview={preview} size={64} rounded />
    </View>
    <View style={styles.avatarActions}>
      <SettingsButton label={upload.busy ? text.uploading : text.upload} icon={Upload} variant="secondary"
        style={{ backgroundColor: colorOpacity(mutedSurface, .6) }} disabled={busy} onPress={chooseFile} />
      <SettingsButton label={text.generate} icon={Sparkles} variant="secondary" style={{ backgroundColor: colorOpacity(mutedSurface, .6) }} disabled={busy} onPress={() => {
        const seed = new DataView(Crypto.getRandomBytes(4).buffer).getUint32(0);
        change('generated:github:' + seed);
      }} />
    </View>
    <SettingsField label={text.avatarURL}>
      <SettingsTextInput accessibilityLabel={text.avatarURL} placeholder="https://example.com/avatar.png" autoCapitalize="none" autoCorrect={false}
        value={value} onChangeText={change} editable={!busy} />
    </SettingsField>
    {error && <SettingNote error>{error}</SettingNote>}
    <View style={styles.footer}>
      <SettingsButton label={t('取消', 'Cancel')} small variant="ghost" disabled={busy} onPress={close} />
      <SettingsButton label={apply.busy ? t('保存中', 'Saving') : text.apply} small variant="primary" disabled={busy} onPress={save} />
    </View>
  </SettingDialog>;
}

function fromUser(user: SessionHost['user']): ProfileDraft {
  return {
    username: user.username, displayName: user.displayName ?? '',
    timezone: user.timezone || detectCurrentTimeZone(),
    profilePreferences: user.profilePreferences ?? '',
  };
}

export function GeneralSettings({ session }: { session: SessionHost }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const t = useSettingsText();
  const messages = useSettingsMessages();
  const { profile, notifications: notificationText, toast: profileText } = messages.generalPage;
  const { colors, presetSaving, savePreset } = useMobileTheme();
  const { width } = useWindowDimensions();
  const [draft, setDraft] = useState(() => fromUser(session.user));
  const [avatar, setAvatar] = useState(false);
  const profileAction = useSettingAction();
  const presetAction = useSettingAction();
  const appearanceAction = useSettingAction();
  const notifications = useNativeCompletionNotifications(session);
  const notificationAction = useSettingAction();
  const toast = useSettingsToast();
  const user = session.user;
  const saved = fromUser(user);
  const username = normalizeUsernameInput(draft.username);
  const changeUsername = !user.usernameChangedAt && username !== '' && username !== user.username;
  const profileKeys = ['displayName', 'timezone', 'profilePreferences'] as const;
  const changeProfile = profileKeys.some((key) => draft[key] !== saved[key]);
  const dirty = changeUsername || changeProfile;
  const update = (key: keyof ProfileDraft, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const save = () => void profileAction.run(async () => {
    if (changeUsername && !isUsernamePolicyValid(username)) {
      throw new Error(messages.generalPage.username.invalid);
    }
    if (saved.displayName !== draft.displayName && !isDisplayNameLengthValid(draft.displayName)) {
      throw new Error(profile.displayNameInvalid);
    }
    const change: PatchMeRequest = {};
    for (const key of profileKeys) {
      if (draft[key] !== saved[key]) change[key] = draft[key];
    }
    if (changeUsername) {
      await settingRequest(session, '/me/username', 'PATCH', { username });
      await session.reloadUser();
    }
    if (Object.keys(change).length) await patchProfile(session, change);
    setDraft(fromUser(session.user));
    toast.show(changeProfile ? profileText.profileUpdated : profileText.usernameUpdated);
  });
  const appearance = parseObject(user.appearancePreferences);
  const zones = useMemo(() => [...new Set([...resolveTimeZoneOptions(), saved.timezone, detectCurrentTimeZone()])]
    .sort((left, right) => left.localeCompare(right)).map((value) => ({ value, label: value })), [saved.timezone]);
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
            <SettingsField label={profile.username}>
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
          <SettingsSelect label={profile.timezone} value={draft.timezone} options={zones}
            onChange={(value) => update('timezone', value)} disabled={profileAction.busy} search
            searchPlaceholder={t('搜索时区', 'Search timezones')}
            whenEmpty={<Text style={[styles.emptyTimezone, { color: colors.muted }]}>{t('没有匹配的时区', 'No matching timezones')}</Text>} />
        </SettingsField>
        <SettingsField label={profile.conversationPreferences}>
          <SettingsTextInput multiline accessibilityLabel={profile.conversationPreferences} placeholder={profile.conversationPreferencesPlaceholder}
            value={draft.profilePreferences} maxLength={1024} onChangeText={(value) => update('profilePreferences', value)} editable={!profileAction.busy} />
        </SettingsField>
      </SettingsFields>
      {profileAction.error && <SettingNote error>{profileAction.error}</SettingNote>}
    </SettingsSection>
    <SettingsSeparator />
    <SettingsSection title={messages.notifications}>
      <SettingsSwitch label={notificationText.responseCompletionTitle} accessibilityLabel={notificationText.toggleResponseCompletion}
        detail={notificationText.responseCompletionDescription + '\n' + (!notifications.supported
          ? t('此设备不支持系统通知。', 'This device does not support system notifications.')
          : notificationAction.error ? t('请在系统设置中允许通知后再开启。', 'Allow notifications in system settings before enabling this.')
          : notifications.enabled ? notificationText.grantedHelp : notificationText.defaultHelp)}
        value={notifications.enabled} disabled={!notifications.supported || notificationAction.busy} onChange={(value) => void notificationAction.run(async () => {
          if (!await notifications.setEnabled(value)) throw new Error(t('请在系统设置中允许通知。', 'Allow notifications in system settings.'));
          if (value) toast.show(notificationText.enabledTitle);
        })} />
      {notificationAction.error && <View style={styles.footer}>
        <SettingsButton label={t('打开系统设置', 'Open system settings')} onPress={() => void Linking.openSettings().catch(() => {})} />
      </View>}
    </SettingsSection>
    <SettingsSeparator />
    <GeneralAppearance fontSize={typeof appearance.fontSize === 'string' ? appearance.fontSize : 'standard'} toastPosition={toast.position}
      busy={presetSaving || presetAction.busy || appearanceAction.busy}
      onPreset={(preset) => void presetAction.run(() => savePreset(preset, () => patchAppearance(session, { preset })))}
      presetError={presetAction.error ? <SettingNote error>{presetAction.error}</SettingNote> : null}
      onFontSize={(fontSize) => void appearanceAction.run(async () => {
        await patchAppearance(session, { fontSize });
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
  avatarPreview: { alignItems: 'center' },
  avatarActions: { flexDirection: 'row', justifyContent: 'center', gap: 6 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  emptyTimezone: { paddingHorizontal: 8, paddingVertical: 10, fontSize: 12 },
});
