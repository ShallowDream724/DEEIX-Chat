import type { FileUploadResponse, PatchMeRequest } from '@deeix/api-contract';
import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import { useState, useSyncExternalStore } from 'react';
import { Linking } from 'react-native';
import { isDisplayNameLengthValid, isUsernamePolicyValid, normalizeUsernameInput } from '@deeix/core';
import { appendMultipartFile } from '../pictures/native-multipart';
import { readData, type SessionHost } from '../session/host';
import { useMobileTheme } from '../theme/mobile-theme';
import { webPalette } from '../theme/web-palette';
import { parseObject, patchAppearance, patchProfile, settingRequest } from './api';
import { useNativeCompletionNotifications } from './completion-notifications';
import { ProfileAvatar } from './ProfileAvatar';
import {
  ActionState, SettingActions, SettingButton, SettingDialog, SettingGroup, SettingInput, SettingItem, SettingNote, SettingPicker, SettingSwitch,
  toastPositions, useSettingAction, useSettingsText, useSettingsToast,
} from './controls';

type Preset = keyof typeof webPalette;
type ProfileDraft = Required<Pick<PatchMeRequest, 'displayName' | 'timezone' | 'profilePreferences' | 'locale'>> & { username: string };

function AvatarDialog({ session, close }: { session: SessionHost; close: () => void }) {
  const t = useSettingsText();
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
  return <SettingDialog title={t('修改头像', 'Edit avatar')} onClose={() => { if (!action.busy) close(); }}>
    <ProfileAvatar session={session} value={value} preview={preview} />
    <SettingActions>
      <SettingButton label={t('选取图片', 'Choose image')} disabled={action.busy} onPress={chooseFile} />
      <SettingButton label={t('生成头像', 'Generate avatar')} disabled={action.busy} onPress={() => {
        const seed = new DataView(Crypto.getRandomBytes(4).buffer).getUint32(0);
        change('generated:github:' + seed);
      }} />
      <SettingButton label={t('清除', 'Clear')} disabled={action.busy} onPress={() => change('')} />
    </SettingActions>
    <SettingInput label={t('图片地址', 'Image URL')} autoCapitalize="none" autoCorrect={false}
      value={value.startsWith('file:') || value.startsWith('generated:') ? '' : value} onChangeText={change} />
    <ActionState state={action} />
    <SettingActions><SettingButton primary label={t('应用', 'Apply')} disabled={action.busy} onPress={save} /></SettingActions>
  </SettingDialog>;
}

function fromUser(user: SessionHost['user']): ProfileDraft {
  return {
    username: user.username, displayName: user.displayName ?? '',
    timezone: user.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    profilePreferences: user.profilePreferences ?? '',
    locale: user.locale === 'en-US' ? 'en-US' : 'zh-CN',
  };
}

export function GeneralSettings({ session }: { session: SessionHost }) {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const t = useSettingsText();
  const theme = useMobileTheme();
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
    for (const key of ['displayName', 'timezone', 'profilePreferences', 'locale'] as const) {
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
  const presets: Record<Preset, string> = {
    default: t('默认', 'Default'), azure: t('天蓝', 'Azure'), cobalt: t('钴蓝', 'Cobalt'), graphite: t('石墨', 'Graphite'),
    lagoon: t('浅湾', 'Lagoon'), ink: t('墨色', 'Ink'), ochre: t('赭石', 'Ochre'), sepia: t('棕褐', 'Sepia'),
  };
  return <>
    <SettingGroup title={t('个人资料', 'Profile')}>
      <SettingItem title={t('头像', 'Avatar')}><ProfileAvatar session={session} />
        <SettingButton label={t('修改', 'Edit')} onPress={() => setAvatar(true)} /></SettingItem>
      <SettingInput label={t('用户名', 'Username')} value={draft.username} onChangeText={(value) => update('username', value)}
        editable={!user.usernameChangedAt && !profileAction.busy} maxLength={16} autoCapitalize="none" autoCorrect={false} />
      {user.initialUsernameRequired && <SettingNote>{t('请设置你的用户名。用户名只能修改一次。', 'Set your username. You can change it once.')}</SettingNote>}
      <SettingInput label={t('显示名称', 'Display name')} value={draft.displayName} onChangeText={(value) => update('displayName', value)} editable={!profileAction.busy} />
      {zones.length > 2 ? <SettingPicker label={t('时区', 'Time zone')} value={draft.timezone} options={zones}
        onChange={(value) => update('timezone', value)} disabled={profileAction.busy} search />
        : <SettingInput label={t('时区', 'Time zone')} value={draft.timezone} onChangeText={(value) => update('timezone', value)}
          editable={!profileAction.busy} autoCapitalize="none" autoCorrect={false} placeholder="Asia/Shanghai" />}
      <SettingPicker label={t('语言', 'Language')} value={draft.locale} options={[{ value: 'zh-CN', label: '简体中文' }, { value: 'en-US', label: 'English' }]}
        onChange={(value) => update('locale', value)} disabled={profileAction.busy} />
      <SettingInput multiline label={t('对话偏好', 'Conversation preferences')} value={draft.profilePreferences}
        maxLength={1024} onChangeText={(value) => update('profilePreferences', value)} editable={!profileAction.busy} />
      <SettingActions>
        <SettingButton label={t('撤销更改', 'Discard changes')} onPress={() => setDraft(fromUser(session.user))} disabled={!dirty || profileAction.busy} />
        <SettingButton label={t('保存', 'Save')} primary onPress={save} disabled={!dirty || profileAction.busy} />
      </SettingActions>
      <ActionState state={profileAction} />
    </SettingGroup>
    {notifications.supported && <SettingGroup title={t('通知', 'Notifications')}>
      <SettingSwitch label={t('回复完成通知', 'Notify when replies are ready')}
        detail={t('应用在后台时，发送系统通知。', 'Send a system notification while the app is in the background.')}
        value={notifications.enabled} disabled={notificationAction.busy} onChange={(value) => void notificationAction.run(async () => {
          if (!await notifications.setEnabled(value)) throw new Error(t('请在系统设置中允许通知。', 'Allow notifications in system settings.'));
        })} />
      {notificationAction.error && <SettingActions><SettingButton label={t('打开系统设置', 'Open system settings')}
        onPress={() => void Linking.openSettings().catch(() => {})} /></SettingActions>}
      <ActionState state={notificationAction} />
    </SettingGroup>}
    <SettingGroup title={t('外观', 'Appearance')}>
      <SettingPicker label={t('主题模式', 'Color mode')} value={theme.preferences.mode} options={[
        { value: 'system', label: t('跟随系统', 'System') }, { value: 'light', label: t('浅色', 'Light') }, { value: 'dark', label: t('深色', 'Dark') },
      ] as const} onChange={(mode) => theme.updatePreferences({ mode })} />
      <SettingPicker label={t('主题配色', 'Theme colors')} value={theme.preferences.preset}
        options={(Object.keys(presets) as Preset[]).map((value) => ({ value, label: presets[value] }))}
        disabled={appearanceAction.busy} onChange={(preset) => void appearanceAction.run(async () => {
          await patchAppearance(session, { preset });
          theme.updatePreferences({ preset });
          toast.show(t('主题配色已更新', 'Theme colors updated'));
        })} />
      <SettingPicker label={t('字号', 'Font size')} value={typeof appearance.fontSize === 'string' ? appearance.fontSize : 'standard'}
        options={[
          { value: 'small', label: t('小', 'Small') }, { value: 'standard', label: t('标准', 'Standard') },
          { value: 'medium', label: t('中', 'Medium') }, { value: 'large', label: t('大', 'Large') },
        ]} disabled={appearanceAction.busy} onChange={(fontSize) => void appearanceAction.run(async () => {
          await patchAppearance(session, { fontSize });
          toast.show(t('字号已更新', 'Font size updated'));
        })} />
      <SettingPicker label={t('提示位置', 'Toast position')} value={toast.position}
        options={toastPositions.map((value, index) => ({ value, label: [
          t('左上', 'Top left'), t('顶部居中', 'Top center'), t('右上', 'Top right'),
          t('左下', 'Bottom left'), t('底部居中', 'Bottom center'), t('右下', 'Bottom right'),
        ][index] }))}
        disabled={appearanceAction.busy} onChange={(value) => void appearanceAction.run(async () => {
          await toast.save(value);
          toast.show(t('提示将出现在这里', 'Toasts appear here'));
        })} />
      <ActionState state={appearanceAction} />
    </SettingGroup>
    {avatar && <AvatarDialog session={session} close={() => setAvatar(false)} />}
  </>;
}
