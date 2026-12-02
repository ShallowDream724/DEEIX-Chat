import type {
  ContentModerationConfigDataResponse, ContentModerationConfigUpdateDataResponse, ContentModerationPolicyRequest,
  ContentModerationProbeResponse, ContentModerationServiceConfigResponse, ContentModerationUpdateConfigRequest,
} from '@deeix/api-contract';
import { BugPlay, Save } from 'lucide-react-native';
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import { ActionState, ResourceState, SettingNote, SettingSwitch, useSettingAction, useSettingsText } from '../settings/controls';
import { colorOpacity, SettingsFieldRow, SettingsFields, SettingsSection, SettingsSeparator, SettingsSwitch, SettingsTextInput } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminAction, AdminPopoverAction } from './AdminPageControls';

const path = '/admin/content-moderation/config';
const policyFields = [
  ['inputTextCategories', 'text', '输入文本', 'Input text'],
  ['inputImageCategories', 'image', '输入图片', 'Input images'],
  ['outputTextCategories', 'text', '输出文本', 'Output text'],
  ['outputImageCategories', 'image', '输出图片', 'Output images'],
] as const;
const serviceFields = [
  ['baseUrl', '服务地址', 'Base URL'], ['apiKey', 'API 密钥', 'API key'], ['model', '模型', 'Model'],
  ['timeoutSeconds', '请求超时（秒）', 'Timeout (seconds)'], ['maxConcurrency', '最大并发数', 'Maximum concurrency'],
  ['queueCapacity', '队列容量', 'Queue capacity'],
] as const;
const bounds = { timeoutSeconds: 60, maxConcurrency: 64, queueCapacity: 4096 } as const;
function serviceValues(config: ContentModerationServiceConfigResponse) {
  return { baseUrl: config.baseUrl, apiKey: '', model: config.model, timeoutSeconds: String(config.timeoutSeconds),
    maxConcurrency: String(config.maxConcurrency), queueCapacity: String(config.queueCapacity) };
}

function policyValues(config: ContentModerationServiceConfigResponse): ContentModerationPolicyRequest {
  return {
    inputTextCategories: config.policy?.inputTextCategories ?? [],
    inputImageCategories: config.policy?.inputImageCategories ?? [],
    outputTextCategories: config.policy?.outputTextCategories ?? [],
    outputImageCategories: config.policy?.outputImageCategories ?? [],
  };
}

export function AdminModerationSettings({ session }: { session: SessionHost }) {
  const load = useCallback((signal: AbortSignal) => settingRequest<ContentModerationConfigDataResponse>(session, path, 'GET', undefined, signal), [session]);
  const data = useSettingsResource(load, session.user.role === 'superadmin');
  if (session.user.role !== 'superadmin') return null;
  return data.value ? <ModerationEditor session={session} initial={data.value} />
    : <ResourceState error={data.error} retry={data.retry} />;
}

function ModerationEditor({ session, initial }: { session: SessionHost; initial: ContentModerationConfigDataResponse }) {
  const t = useSettingsText();
  const { mutedSurface } = useMobileTheme();
  const [saved, setSaved] = useState(initial.config);
  const [enabled, setEnabled] = useState(saved.enabled);
  const [service, setService] = useState(() => serviceValues(saved));
  const [policy, setPolicy] = useState(() => policyValues(saved));
  const [clearAPIKey, setClearAPIKey] = useState(false);
  const [probe, setProbe] = useState<ContentModerationProbeResponse>();
  const state = useSettingAction();
  const serviceDirty = enabled !== saved.enabled || clearAPIKey || JSON.stringify(service) !== JSON.stringify(serviceValues(saved));
  const policyDirty = JSON.stringify(policy) !== JSON.stringify(policyValues(saved));
  const serviceConfigured = saved.enabled && saved.hasAPIKey;

  function save(block: 'service' | 'policy') {
    const serviceBlock = block === 'service';
    const activating = serviceBlock && enabled && !saved.enabled;
    void state.run(async () => {
      if ((!serviceBlock || activating) && !Object.values(policy).some((categories) => categories.length > 0)) {
        throw new Error(t('请至少启用一个审核类别。', 'Enable at least one moderation category.'));
      }
      let update: ContentModerationUpdateConfigRequest = { policy };
      if (serviceBlock) {
        update = { enabled, ...(clearAPIKey && { clearAPIKey }) };
        if (enabled) {
          const apiKey = service.apiKey.trim();
          if ((!saved.hasAPIKey || clearAPIKey) && !apiKey) throw new Error(t('请输入 API 密钥。', 'Enter an API key.'));
          const numeric = (key: keyof typeof bounds) => {
            const value = Number(service[key]);
            if (!Number.isInteger(value) || value < 1 || value > bounds[key]) {
              const [, zh, en] = serviceFields.find(([field]) => field === key)!;
              throw new Error(t(`${zh}必须是 1 到 ${bounds[key]} 的整数。`, `${en} must be an integer between 1 and ${bounds[key]}.`));
            }
            return value;
          };
          update = {
            enabled, baseUrl: service.baseUrl, model: service.model, ...(apiKey && { apiKey }),
            timeoutSeconds: numeric('timeoutSeconds'), maxConcurrency: numeric('maxConcurrency'), queueCapacity: numeric('queueCapacity'),
            ...(activating && { policy }),
          };
        }
      }
      const { config } = await settingRequest<ContentModerationConfigUpdateDataResponse>(session, path, 'PUT', update);
      setSaved(config);
      if (serviceBlock) {
        setEnabled(config.enabled);
        setService(serviceValues(config));
        setClearAPIKey(false);
      }
      if (!serviceBlock || activating) setPolicy(policyValues(config));
      setProbe(undefined);
    }, t('已保存。', 'Saved.'));
  }

  return <View style={styles.page}>
    <SettingsSection title={t('审核服务', 'Moderation service')} actions={serviceDirty
      ? <AdminAction label={t('保存', 'Save')} icon={Save} primary disabled={state.busy} onPress={() => save('service')} /> : undefined}>
      <SettingsFields>
        <SettingsSwitch label={t('启用内容审核', 'Enable moderation')} value={enabled} disabled={state.busy} onChange={(value) => {
          setEnabled(value);
          setProbe(undefined);
        }} />
        {(enabled || saved.hasAPIKey) && <View style={[styles.inset, { backgroundColor: colorOpacity(mutedSurface, .3) }]}>
          {enabled && serviceFields.map(([key, zh, en]) => <SettingsFieldRow key={key} label={t(zh, en)}>
            <SettingsTextInput accessibilityLabel={t(zh, en)} value={service[key]} editable={!state.busy}
              secureTextEntry={key === 'apiKey'} autoCapitalize="none" autoCorrect={false}
              keyboardType={key in bounds ? 'numeric' : 'default'} placeholder={key === 'apiKey' ? saved.apiKeyMasked : undefined}
              onChangeText={(value) => {
                setService((previous) => ({ ...previous, [key]: value }));
                if (key === 'apiKey') setClearAPIKey(false);
                setProbe(undefined);
              }} />
          </SettingsFieldRow>)}
          {saved.hasAPIKey && !enabled && <SettingsSwitch label={t('清除已保存的 API 密钥', 'Clear stored API key')}
            value={clearAPIKey} disabled={state.busy} onChange={setClearAPIKey} />}
          {enabled && <SettingsFieldRow label={t('服务状态', 'Service status')} detail={probe
            ? [probe.text.error, probe.image.error].filter(Boolean).join(' · ') ||
              t(`文本 ${probe.text.latencyMS}ms · 图片 ${probe.image.latencyMS}ms`, `Text ${probe.text.latencyMS}ms · Image ${probe.image.latencyMS}ms`)
            : serviceConfigured ? undefined : t('等待配置', 'Awaiting configuration')}>
            <AdminAction label={t('测试审核服务', 'Test moderation service')} icon={BugPlay} disabled={!serviceConfigured || serviceDirty || state.busy}
              onPress={() => void state.run(async () => setProbe(await settingRequest<ContentModerationProbeResponse>(
                session, '/admin/content-moderation/probe', 'POST',
              )))} />
          </SettingsFieldRow>}
        </View>}
        <ActionState state={state} />
      </SettingsFields>
    </SettingsSection>
    <SettingsSeparator />
    <SettingsSection title={t('审核策略', 'Moderation policy')} actions={saved.enabled && enabled && policyDirty
      ? <AdminAction label={t('保存', 'Save')} icon={Save} primary disabled={state.busy} onPress={() => save('policy')} /> : undefined}>
      <SettingsFields style={{ opacity: enabled ? 1 : .5 }}>
        {policyFields.map(([key, modality, zh, en]) => {
          const selected = policy[key];
          const options = [...new Set([...(initial.categories?.[modality] ?? []), ...selected])];
          const all = selected.length === options.length && options.length > 0;
          return <SettingsFieldRow key={key} label={t(zh, en)}>
            <AdminPopoverAction label={t(`已启用 ${selected.length}/${options.length}`, `${selected.length}/${options.length} enabled`)}
              outline minWidth={240} disabled={!enabled || state.busy}>
              {() => <>
                {options.length > 0 ? <>
                  <SettingSwitch label={t('全选', 'Select all')} value={all}
                    onChange={(value) => setPolicy((previous) => ({ ...previous, [key]: value ? options : [] }))} />
                  {options.map((category) => <SettingSwitch key={category} label={category} value={selected.includes(category)}
                    onChange={(value) => setPolicy((previous) => ({ ...previous,
                      [key]: value ? [...previous[key], category] : previous[key].filter((item) => item !== category),
                    }))} />)}
                </> : <SettingNote>{t('暂无类别。', 'No categories available.')}</SettingNote>}
              </>}
            </AdminPopoverAction>
          </SettingsFieldRow>;
        })}
      </SettingsFields>
    </SettingsSection>
  </View>;
}

const styles = StyleSheet.create({
  page: { minWidth: 0, paddingBottom: 12 },
  inset: { borderRadius: 6, padding: 12, gap: 12 },
});
