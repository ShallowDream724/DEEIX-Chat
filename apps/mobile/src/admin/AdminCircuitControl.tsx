import { ChevronDown, ShieldCheck, ShieldOff } from 'lucide-react-native';
import { useCallback, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View, type LayoutRectangle } from 'react-native';
import type { SessionHost } from '../session/host';
import { parseObject, settingRequest, useSettingsResource } from '../settings/api';
import { useSettingAction, useSettingsText, useSettingsToast } from '../settings/controls';
import { SettingsPopover } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminConfigButton, AdminConfigHint, AdminConfigSwitch } from './AdminConfigLayout';

const path = '/admin/llm/settings';
const defaultsKey = 'circuit_breaker.defaults';
type CircuitSetting = { key: string; value: string };

export function useAdminCircuitSetting(session: SessionHost, active: boolean) {
  const t = useSettingsText();
  const toast = useSettingsToast();
  const load = useCallback(async (signal: AbortSignal) =>
    (await settingRequest<CircuitSetting[]>(session, path, 'GET', undefined, signal)).find(({ key }) => key === defaultsKey) ?? null,
  [session]);
  const settings = useSettingsResource(load, active);
  const [saved, setSaved] = useState<CircuitSetting>();
  const action = useSettingAction();
  const setting = saved ?? settings.value;
  const defaults = parseObject(setting?.value) ?? {};
  const enabled = defaults.enabled === true;
  return {
    enabled, available: Boolean(setting), loading: settings.value === undefined && !settings.error, saving: action.busy,
    error: settings.error || action.error, retry: settings.error ? settings.retry : undefined,
    change(next: boolean, onSaved: () => void) {
      if (!setting) return;
      void action.run(async () => {
        const result = await settingRequest<CircuitSetting>(session, `${path}/${encodeURIComponent(setting.key)}`, 'PATCH', {
          value: JSON.stringify({ ...defaults, enabled: next }),
        });
        setSaved(result);
        toast.show(next ? t('自动熔断已开启', 'Auto circuit breaker enabled') : t('自动熔断已关闭', 'Auto circuit breaker disabled'));
        onSaved();
      });
    },
  };
}

export function AdminCircuitControl({ setting, onSaved }: { setting: ReturnType<typeof useAdminCircuitSetting>; onSaved: () => void }) {
  const t = useSettingsText();
  const { colors, mutedSurface, primaryForeground } = useMobileTheme();
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const { enabled, available, loading, saving, error, retry, change } = setting;
  const title = t('自动熔断', 'Auto circuit breaker');
  const Icon = enabled ? ShieldCheck : ShieldOff;
  const color = enabled ? primaryForeground : colors.subtle;
  const disabled = loading || !available && !error;
  return <>
    <View ref={trigger} collapsable={false}>
      <Pressable accessibilityRole="button"
        accessibilityLabel={enabled ? t('自动熔断已开启', 'Auto circuit breaker enabled') : t('自动熔断已关闭', 'Auto circuit breaker disabled')}
        accessibilityState={{ disabled, expanded: !!anchor }}
        disabled={disabled}
        style={({ pressed }) => [styles.trigger, { backgroundColor: enabled ? colors.accent : mutedSurface,
          opacity: disabled ? .5 : pressed ? .8 : 1 }]}
        onPress={() => trigger.current?.measureInWindow((x, y, width, height) => {
          if (width > 0 && height > 0) setAnchor({ x, y, width, height });
        })}>
        <Icon size={12} strokeWidth={1.25} color={color} />
        <Text style={[styles.triggerLabel, { color }]}>{title}</Text>
        <ChevronDown size={12} strokeWidth={1.25} color={color} />
      </Pressable>
    </View>
    {anchor && <SettingsPopover anchor={anchor} minWidth={288} onClose={() => setAnchor(undefined)}>
      <View style={styles.body}>
        <View style={styles.row}>
          <View style={styles.copy}>
            <Text style={[styles.title, { color: colors.foreground }]}>{title}</Text>
            <AdminConfigHint>{t('模型或上游在统计窗口内累计失败达到阈值后，系统将暂停向其路由请求，并在熔断结束后自动探测恢复。上游 429 的路由级短期退避独立生效。', 'When a model or upstream reaches the failure threshold within the configured window, routing pauses until the breaker can probe for recovery. Route-level backoff for upstream 429 responses applies independently.')}</AdminConfigHint>
          </View>
          <AdminConfigSwitch small label={title} value={enabled} disabled={!available || saving} onChange={(next) => change(next, onSaved)} />
        </View>
        {!!error && <AdminConfigHint error>{error}</AdminConfigHint>}
        {retry && <AdminConfigButton label={t('重试', 'Retry')} onPress={retry} />}
      </View>
    </SettingsPopover>}
  </>;
}

const styles = StyleSheet.create({
  trigger: { height: 24, borderRadius: 12, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, gap: 6 },
  triggerLabel: { fontSize: 11, lineHeight: 16 },
  body: { padding: 8, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  copy: { flex: 1, minWidth: 0, gap: 4 },
  title: { fontSize: 12, fontWeight: '500', includeFontPadding: false },
});
