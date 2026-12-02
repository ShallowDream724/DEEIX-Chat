import { ShieldCheck, ShieldOff } from 'lucide-react-native';
import { useCallback, useRef, useState } from 'react';
import { StyleSheet, Text, View, type LayoutRectangle } from 'react-native';
import type { SessionHost } from '../session/host';
import { parseObject, settingRequest, useSettingsResource } from '../settings/api';
import { useSettingAction, useSettingsText, useSettingsToast } from '../settings/controls';
import { SettingsPopover } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminConfigButton, AdminConfigHint, AdminConfigSwitch } from './AdminConfigLayout';

const path = '/admin/llm/settings';
const defaultsKey = 'circuit_breaker.defaults';
type CircuitSetting = { key: string; value: string };

export function AdminCircuitControl({ session }: { session: SessionHost }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const toast = useSettingsToast();
  const load = useCallback(async (signal: AbortSignal) =>
    (await settingRequest<CircuitSetting[]>(session, path, 'GET', undefined, signal)).find(({ key }) => key === defaultsKey) ?? null,
  [session]);
  const settings = useSettingsResource(load);
  const [saved, setSaved] = useState<CircuitSetting>();
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const action = useSettingAction();
  const setting = saved ?? settings.value;
  const defaults = parseObject(setting?.value) ?? {};
  const enabled = defaults.enabled === true;
  const title = t('自动熔断', 'Auto circuit breaker');
  return <>
    <View ref={trigger} collapsable={false}>
      <AdminConfigButton label={title} primary={enabled} icon={enabled ? ShieldCheck : ShieldOff}
        disabled={settings.value === undefined && !settings.error}
        onPress={() => trigger.current?.measureInWindow((x, y, width, height) => {
          if (width > 0 && height > 0) setAnchor({ x, y, width, height });
        })} />
    </View>
    {anchor && <SettingsPopover anchor={anchor} minWidth={288} onClose={() => setAnchor(undefined)}>
      <View style={styles.body}>
        <View style={styles.row}>
          <View style={styles.copy}>
            <Text style={[styles.title, { color: colors.foreground }]}>{title}</Text>
            <AdminConfigHint>{t('模型或上游在统计窗口内累计失败达到阈值后，系统将暂停向其路由请求，并在熔断结束后自动探测恢复。上游 429 的路由级短期退避独立生效。', 'When a model or upstream reaches the failure threshold within the configured window, routing pauses until the breaker can probe for recovery. Route-level backoff for upstream 429 responses applies independently.')}</AdminConfigHint>
          </View>
          <AdminConfigSwitch small label={title} value={enabled} disabled={!setting || action.busy} onChange={(next) => {
            if (!setting) return;
            void action.run(async () => {
              const result = await settingRequest<CircuitSetting>(session, `${path}/${encodeURIComponent(setting.key)}`, 'PATCH', {
                value: JSON.stringify({ ...defaults, enabled: next }),
              });
              setSaved(result);
              toast.show(next ? t('自动熔断已开启', 'Auto circuit breaker enabled') : t('自动熔断已关闭', 'Auto circuit breaker disabled'));
            });
          }} />
        </View>
        {Boolean(settings.error || action.error) && <AdminConfigHint error>{settings.error || action.error}</AdminConfigHint>}
        {settings.error && <AdminConfigButton label={t('重试', 'Retry')} onPress={settings.retry} />}
      </View>
    </SettingsPopover>}
  </>;
}

const styles = StyleSheet.create({
  body: { padding: 8, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  copy: { flex: 1, minWidth: 0, gap: 4 },
  title: { fontSize: 12, fontWeight: '500', includeFontPadding: false },
});
