import { fetch } from 'expo/fetch';
import { useState } from 'react';
import { Linking } from 'react-native';
import packageInfo from '../../package.json';
import { ActionState, SettingActions, SettingButton, SettingItem, useSettingAction, useSettingsText } from '../settings/controls';
import { isRow } from './admin-resource-data';

const releasePage = 'https://github.com/DEEIX-AI/DEEIX-Chat/releases/tag/';
const latestRelease = 'https://api.github.com/repos/DEEIX-AI/DEEIX-Chat/releases/latest';

function versionParts(value: string) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim());
  return match ? { numbers: match.slice(1, 4).map(Number), prerelease: match[4] ?? '' } : undefined;
}

export function stableReleaseIsNewer(installed: string, stable: string) {
  const current = versionParts(installed);
  const latest = versionParts(stable);
  if (!latest || latest.prerelease || !current) return undefined;
  for (let index = 0; index < 3; index++) {
    if (latest.numbers[index] !== current.numbers[index]) return latest.numbers[index] > current.numbers[index];
  }
  return Boolean(current.prerelease);
}

export function AdminReleaseCheck() {
  const t = useSettingsText();
  const status = useSettingAction();
  const [latest, setLatest] = useState<{ tag: string; available: boolean }>();
  return <>
    <SettingItem title={t('客户端版本', 'App version')} detail={`v${packageInfo.version}`} />
    {latest && <SettingItem title={latest.available ? t('有可用更新', 'Update available') : t('已是最新版本', 'Up to date')}
      detail={latest.tag} />}
    <SettingActions>
      <SettingButton label={t('检查更新', 'Check for updates')} disabled={status.busy} onPress={() => void status.run(async () => {
        setLatest(undefined);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        try {
          const response = await fetch(latestRelease, { signal: controller.signal, headers: { Accept: 'application/vnd.github+json' } });
          if (!response.ok) throw new Error(t(`版本查询失败（${response.status}）`, `Version check failed (${response.status})`));
          const data: unknown = await response.json();
          const tag = isRow(data) && typeof data.tag_name === 'string' ? data.tag_name : '';
          const available = stableReleaseIsNewer(packageInfo.version, tag);
          if (available === undefined) throw new Error(t('无法识别发布版本。', 'The release version could not be read.'));
          setLatest({ tag, available });
        } finally { clearTimeout(timer); }
      })} />
      {latest?.available && <SettingButton label={t('查看发行说明', 'View release notes')} primary disabled={status.busy}
        onPress={() => void status.run(() => Linking.openURL(releasePage + encodeURIComponent(latest.tag)))} />}
    </SettingActions>
    <ActionState state={status} />
  </>;
}
