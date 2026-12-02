import { BugPlay, Pause, Play, RefreshCw } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type LayoutRectangle } from 'react-native';
import type { SessionHost } from '../session/host';
import { messageFor, settingRequest } from '../settings/api';
import { confirmSetting, useSettingsText } from '../settings/controls';
import { SettingsPopover } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import {
  AdminConfigBadge, AdminConfigButton, AdminConfigField, AdminConfigHint, AdminConfigInput,
} from './AdminConfigLayout';
import type { Localized } from './config-schema';

const ocrSettings = ['extract.ocr_engine', 'extract.image_ocr_enabled', 'extract.pdf_ocr_fallback_enabled'] as const;

export const serviceFields = {
  'extract.tika_base_url': {
    name: 'tika',
    dependencies: ['extract.engine', 'extract.tika_source', 'extract.tika_base_url', 'extract.tika_timeout_seconds', 'extract.tika_auth_token'],
  },
  'extract.docling_base_url': {
    name: 'docling',
    dependencies: ['extract.engine', 'extract.docling_base_url', 'extract.docling_timeout_seconds', 'extract.docling_auth_token'],
  },
  'extract.mineru_base_url': {
    name: 'mineru',
    dependencies: ['extract.engine', 'extract.mineru_source', 'extract.mineru_file_types', 'extract.mineru_base_url', 'extract.mineru_timeout_seconds', 'extract.mineru_auth_token'],
  },
  'extract.tesseract_ocr_base_url': {
    name: 'tesseract',
    dependencies: [...ocrSettings, 'extract.tesseract_ocr_base_url', 'extract.tesseract_ocr_timeout_seconds', 'extract.tesseract_ocr_auth_token'],
  },
  'extract.rapidocr_base_url': {
    name: 'rapidocr',
    dependencies: [...ocrSettings, 'extract.rapidocr_source', 'extract.rapidocr_base_url', 'extract.rapidocr_timeout_seconds', 'extract.rapidocr_auth_token'],
  },
  'file.embedding_host': {
    name: 'embedding',
    dependencies: ['file.embedding_enabled', 'file.embedding_host', 'file.embedding_protocol', 'file.embedding_key', 'file.rag_model', 'file.embedding_timeout_seconds'],
  },
} as const;

type ServiceName = typeof serviceFields[keyof typeof serviceFields]['name'];
type Runtime = { status: string; reachable: boolean; baseURL: string; message: string; source: 'external' | 'managed' };
type Action = 'test' | 'start' | 'stop' | 'restart';
const states: Record<string, Localized> = {
  available: ['可用', 'Available'], running: ['运行中', 'Running'], restarting: ['重启中', 'Restarting'],
  created: ['已创建', 'Created'], paused: ['已暂停', 'Paused'], unhealthy: ['异常', 'Unhealthy'],
  failed: ['失败', 'Failed'], unavailable: ['不可达', 'Unavailable'], unconfigured: ['未配置', 'Not configured'],
  stopped: ['已停止', 'Stopped'], exited: ['已停止', 'Stopped'],
};

export function AdminServiceRuntimeField({ session, name, label, detail, dirty, blocked, disabled, value, placeholder, onChange }: {
  session: SessionHost; name: ServiceName; label: string; detail?: string; dirty?: boolean; blocked: boolean; disabled?: boolean;
  value: string; placeholder?: string; onChange: (value: string) => void;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const statusAnchor = useRef<View>(null);
  const request = useRef<AbortController | undefined>(undefined);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const [runtime, setRuntime] = useState<Runtime>();
  const [pending, setPending] = useState<Action>();
  const [error, setError] = useState('');
  useEffect(() => () => request.current?.abort(), []);

  const path = `/admin/settings/${name}/runtime`;
  const running = runtime?.status === 'running' || runtime?.status === 'available';
  const managed = runtime?.source === 'managed' && (name === 'tika' || name === 'rapidocr');
  const testDisabled = Boolean(pending || blocked || disabled);
  const status = (runtime?.status && (states[runtime.status] ? t(...states[runtime.status]) : runtime.status)) || t('未知', 'Unknown');

  async function act(action: Action) {
    if (request.current || testDisabled) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(action);
    setError('');
    try {
      const next = await settingRequest<Runtime>(session, action === 'test' ? path : `${path}/${action}`,
        action === 'test' ? 'GET' : 'POST', undefined, controller.signal);
      if (!controller.signal.aborted) setRuntime(next);
    } catch (reason) {
      if (!controller.signal.aborted) setError(messageFor(reason));
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        if (!controller.signal.aborted) setPending(undefined);
      }
    }
  }

  function confirmAction(action: 'stop' | 'restart', title: string) {
    confirmSetting(title, label, { cancel: t('取消', 'Cancel'), confirm: t('确认', 'Confirm') }, () => { void act(action); });
  }

  return <AdminConfigField label={label} detail={detail} dirty={dirty} accessory={<>
    <Pressable collapsable={false} ref={statusAnchor} accessibilityRole={runtime ? 'button' : undefined}
      accessibilityLabel={status} disabled={!runtime} onPress={() => statusAnchor.current?.measureInWindow((x, y, width, height) => {
        if (width > 0 && height > 0) setAnchor({ x, y, width, height });
      })}>
      <AdminConfigBadge filled={running && runtime?.reachable}>{status}</AdminConfigBadge>
    </Pressable>
    {pending && <ActivityIndicator size={12} color={colors.muted} />}
  </>} control={<View style={styles.control}>
    <View style={styles.input}><AdminConfigInput label={label} editable={!disabled} value={value} placeholder={placeholder}
      keyboardType="url" autoCapitalize="none" autoCorrect={false} onChangeText={onChange} /></View>
    <AdminConfigButton label={t('测试连接', 'Test connection')} ghost iconOnly icon={pending === 'test' ? RefreshCw : BugPlay}
      disabled={testDisabled} onPress={() => { void act('test'); }} />
  </View>}>
    {error && <AdminConfigHint error>{error}</AdminConfigHint>}
    {anchor && runtime && <SettingsPopover anchor={anchor} minWidth={220} onClose={() => setAnchor(undefined)}>
      <View style={styles.status}>
        <AdminConfigHint>{t('状态', 'Status')} · {status}</AdminConfigHint>
        <AdminConfigHint>{t('连接', 'Connection')} · {runtime.reachable ? t('可达', 'Reachable') : t('不可达', 'Unreachable')}</AdminConfigHint>
        {!!runtime.baseURL && <AdminConfigHint>{t('地址', 'Address')} · {runtime.baseURL}</AdminConfigHint>}
        {!!runtime.message && <AdminConfigHint>{runtime.message}</AdminConfigHint>}
        {managed && <View style={styles.actions}>
          <AdminConfigButton label={running ? t('停止', 'Stop') : t('启动', 'Start')} ghost icon={running ? Pause : Play} disabled={testDisabled}
            onPress={() => { if (running) confirmAction('stop', t('停止服务', 'Stop service')); else void act('start'); }} />
          <AdminConfigButton label={t('重启', 'Restart')} ghost icon={RefreshCw} disabled={testDisabled}
            onPress={() => confirmAction('restart', t('重启服务', 'Restart service'))} />
        </View>}
      </View>
    </SettingsPopover>}
  </AdminConfigField>;
}

const styles = StyleSheet.create({
  control: { alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', gap: 4 },
  input: { flex: 1, minWidth: 0 },
  status: { padding: 8, gap: 5 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
});
