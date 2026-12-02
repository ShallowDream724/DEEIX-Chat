import { CircleHelp, ShieldAlert } from 'lucide-react-native';
import { useCallback, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import { ResourceState, SettingNote, useSettingsText } from '../settings/controls';
import { SettingsModelIcon } from '../settings/SettingsModelIcon';
import { colorOpacity, SettingsSelect, SettingsTextInput } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminModelIconField } from './AdminModelIconField';
import { AdminModelMultiSelect } from './AdminModelMultiSelect';
import { fieldLabel, isRow, parseChoices, responseRows, withQuery } from './admin-resource-data';
import type { AdminRow, FieldShape, LocalLabel } from './admin-types';

const labels: Record<string, LocalLabel> = {
  platformModelName: ['平台模型', 'Platform model'],
  vendor: ['厂商', 'Vendor'],
  kindsJSON: ['类别', 'Kind'],
  accessScope: ['可用范围', 'Availability'],
  cbPolicyMode: ['应用方式', 'Apply mode'],
  cbFailureThreshold: ['模型失败次数阈值', 'Model failure threshold'],
  cbDurationMin: ['模型熔断持续时长（分钟）', 'Model circuit duration (minutes)'],
  cbWindowMin: ['模型熔断滑动窗口（分钟）', 'Model circuit rolling window (minutes)'],
  description: ['描述', 'Description'],
};

const choiceLabels: Record<string, LocalLabel> = {
  active: ['启用', 'Enabled'],
  inactive: ['停用', 'Disabled'],
  public: ['全平台', 'Platform-wide'],
  internal: ['内部任务', 'Internal tasks'],
  default: ['兜底配置（来源未单独配置时生效）', 'Fallback config (used when a source has no override)'],
  enforced: ['全局覆盖（当前主模型下属所有来源）', 'Global override (all sources under this parent)'],
};

const kinds = [
  ['chat', ['对话', 'Chat']],
  ['audio', ['语音', 'Audio']],
  ['image_gen', ['图像生成', 'Image generation']],
  ['image_edit', ['图像编辑', 'Image editing']],
  ['video_gen', ['视频生成', 'Video generation']],
  ['video_extension', ['视频扩展', 'Video extension']],
] satisfies readonly [string, LocalLabel][];

export const unknownVendor = 'unknown';
export const followVendorGroup = '0';

type PresentationOption = { value: string; label: string; icon?: string };

async function loadRows(session: SessionHost, path: string, signal: AbortSignal) {
  const all: AdminRow[] = [];
  let page = 1;
  while (!signal.aborted) {
    const result = await settingRequest<unknown>(session, withQuery(path, { page: String(page), page_size: '1000' }),
      'GET', undefined, signal);
    const rows = responseRows(result);
    all.push(...rows);
    if (!rows.length || !isRow(result) || typeof result.total !== 'number' || all.length >= result.total) break;
    page += 1;
  }
  return all;
}

export function useAdminModelPresentation(session: SessionHost, row: AdminRow, vendorValue: string, enabled: boolean) {
  const t = useSettingsText();
  const loadVendors = useCallback((signal: AbortSignal) => loadRows(session, '/admin/llm/model-vendors', signal), [session]);
  const loadGroups = useCallback((signal: AbortSignal) => loadRows(session, '/admin/llm/model-display-groups', signal), [session]);
  const vendorsResource = useSettingsResource(loadVendors, enabled);
  const groupsResource = useSettingsResource(loadGroups, enabled);
  const vendors: PresentationOption[] = (vendorsResource.value ?? []).flatMap(({ key, name, icon }) =>
    typeof key === 'string' && typeof name === 'string' ? [{ value: key, label: name, icon: typeof icon === 'string' ? icon : undefined }] : []);
  const selectedVendor = vendorValue.trim().toLowerCase() || unknownVendor;
  const sameVendor = String(row.vendor ?? '').trim().toLowerCase() === selectedVendor;
  let vendor = vendors.find(({ value }) => value === selectedVendor);
  if (!vendor) {
    const label = sameVendor && typeof row.vendorName === 'string' && row.vendorName ? row.vendorName
      : selectedVendor === 'chat01' ? 'Chat01' : selectedVendor === unknownVendor ? t('未知', 'Unknown') : vendorValue;
    const icon = sameVendor && typeof row.vendorIcon === 'string' && row.vendorIcon ? row.vendorIcon
      : selectedVendor === unknownVendor ? undefined : selectedVendor;
    vendor = { value: selectedVendor, label, icon };
    vendors.unshift(vendor);
  }
  const groups: PresentationOption[] = (groupsResource.value ?? []).flatMap(({ id, name }) =>
    typeof id === 'number' && typeof name === 'string' ? [{ value: String(id), label: name }] : []);
  if (row.displayGroupID && typeof row.displayGroupName === 'string' && row.displayGroupName &&
    !groups.some(({ value }) => value === String(row.displayGroupID))) {
    groups.unshift({ value: String(row.displayGroupID), label: row.displayGroupName });
  }
  groups.unshift({ value: followVendorGroup, label: t(`跟随厂商（${vendor.label}）`, `Follow vendor (${vendor.label})`) });
  return { vendor, vendors, groups, vendorsResource, groupsResource };
}

export function AdminModelFormField({ field, value, session, presentation, disabled, onChange, onIconUploadingChange }: {
  field: FieldShape; value: string; session: SessionHost; presentation: ReturnType<typeof useAdminModelPresentation>;
  disabled?: boolean; onChange: (value: string) => void; onIconUploadingChange: (uploading: boolean) => void;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const label = t(...(labels[field.name] ?? fieldLabel(field.name)));
  const { vendor, vendors, groups, vendorsResource, groupsResource } = presentation;
  let control: ReactNode;
  if (field.name === 'vendor') {
    control = <><SettingsSelect label={label} value={vendor.value} options={vendors} onChange={onChange} disabled={disabled}
      search searchPlaceholder={t('搜索厂商', 'Search vendors')}
      whenEmpty={vendorsResource.value === undefined ? <ResourceState error={vendorsResource.error} retry={vendorsResource.retry} />
        : <Text style={[styles.empty, { color: colors.muted }]}>{t('没有匹配的厂商', 'No matching vendors')}</Text>}
      renderOption={(option) => <View style={styles.vendorIcon}>
        <SettingsModelIcon origin={session.origin} icon={vendors.find(({ value }) => value === option.value)?.icon ??
          (option.value === 'chat01' ? option.value : undefined)} allowExternal
          fallback={option.value === unknownVendor ? <CircleHelp size={18} color={colors.foreground} strokeWidth={1.5} />
            : <View style={[styles.vendorDot, { backgroundColor: colorOpacity(colors.muted, .35) }]} />} />
      </View>} />
      {vendorsResource.error && <ResourceState error={vendorsResource.error} retry={vendorsResource.retry} />}
    </>;
  } else if (field.name === 'displayGroupID') {
    control = <>
      <SettingsSelect label={label} value={value || followVendorGroup} options={groups} disabled={disabled} onChange={onChange} />
      {groupsResource.error && <ResourceState error={groupsResource.error} retry={groupsResource.retry} />}
    </>;
  } else if (field.name === 'kindsJSON') {
    const selected = parseChoices(value);
    const options = [...kinds.map(([value, title]) => ({ value, label: t(...title) })),
      ...selected.filter((value) => !kinds.some(([kind]) => kind === value)).map((value) => ({ value, label: value }))];
    control = <AdminModelMultiSelect label={label} placeholder={t('选择类别', 'Select kind')} menuWidth={192}
      options={options} selected={selected} disabled={disabled} max={field.maxItems}
      onChange={(value) => onChange(JSON.stringify(value))} />;
  } else if (field.name === 'icon') {
    control = <AdminModelIconField session={session} value={value} vendor={vendor.label} maxLength={field.maxLength}
      disabled={disabled} onChange={onChange} onUploadingChange={onIconUploadingChange} />;
  } else if (field.choices?.length) {
    const options = field.choices.map((value) => ({ value, label: choiceLabels[value] ? t(...choiceLabels[value]) : value }));
    control = <SettingsSelect label={label} value={value || options[0].value} options={options}
      disabled={disabled} onChange={onChange} />;
  } else {
    const description = field.name === 'description';
    const systemPrompt = field.name === 'systemPrompt';
    const placeholder = field.name === 'platformModelName' ? 'claude-sonnet-4.5'
      : description ? t('模型用途、限制或展示说明', 'Model purpose, limits, or display notes')
        : systemPrompt ? t('输入该模型的默认行为指令', 'Enter default behavior instructions for this model') : undefined;
    control = <>
      <SettingsTextInput accessibilityLabel={label} value={value} onChangeText={onChange} editable={!disabled}
        multiline={description || systemPrompt} style={description ? styles.description : systemPrompt ? styles.systemPrompt : undefined}
        autoCapitalize="none" autoCorrect={false} maxLength={field.maxLength} placeholder={placeholder}
        keyboardType={field.type === 'integer' ? 'number-pad' : 'default'} />
      {systemPrompt && <SettingNote>{t(
        '仅对聊天任务生效；当模型不支持原生 system prompt 时，会自动合并到用户提示词中。',
        'Applies only to chat tasks. If the model does not support native system prompts, it is merged into the user prompt.',
      )}</SettingNote>}
    </>;
  }
  return <AdminModelField label={label}>{control}</AdminModelField>;
}

export function AdminModelField({ label, children }: { label: string; children: ReactNode }) {
  const { colors } = useMobileTheme();
  return <View style={styles.field}>
    <Text style={[styles.label, { color: colors.muted }]}>{label}</Text>
    {children}
  </View>;
}

export function AdminModelMetadata({ row, locale }: { row: AdminRow; locale?: string }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const formatter = new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
  const entries = [
    { value: row.id, label: 'ID' },
    { value: row.createdAt, label: t('创建时间', 'Created at') },
    { value: row.updatedAt, label: t('更新时间', 'Updated at') },
  ];
  return <View style={styles.metadata}>
    {entries.map(({ value, label }, index) => {
      const date = index > 0 && typeof value === 'string' ? new Date(value) : undefined;
      const text = index === 0 ? String(value ?? '-') : date && Number.isFinite(date.valueOf()) ? formatter.format(date) : '-';
      return <View key={label} style={styles.metadataRow}>
        <Text style={[styles.label, { color: colors.muted }]}>{label}</Text>
        <Text selectable style={[styles.label, { color: colors.foreground }]}>{text}</Text>
      </View>;
    })}
  </View>;
}

export function AdminModelSourceSummary({ session, path }: { session: SessionHost; path: string }) {
  const t = useSettingsText();
  const { colors, mutedSurface } = useMobileTheme();
  const load = useCallback((signal: AbortSignal) => loadRows(session, path, signal), [session, path]);
  const sources = useSettingsResource(load);
  if (!sources.value) return <ResourceState error={sources.error} retry={sources.retry} />;
  if (!sources.value.length) return <SettingNote>{t('暂无上游来源', 'No upstream sources')}</SettingNote>;
  const inactive = t('停用', 'Disabled');
  const circuit = t('熔断中', 'Circuit open');
  return <View style={styles.sources}>
    {sources.value.map((source, index) => {
      const disabled = [source.status, source.upstreamStatus, source.upstreamModelStatus].includes('inactive');
      const upstream = String(source.upstreamName || '-');
      const upstreamModel = String(source.upstreamModelName || '-');
      const status = source.circuitOpen ? circuit : disabled ? inactive : undefined;
      return <View key={String(source.id ?? index)} accessible accessibilityLabel={[upstream, upstreamModel, status].filter(Boolean).join(', ')}
        style={[styles.source, { backgroundColor: mutedSurface }]}>
        <Text numberOfLines={1} style={[styles.sourceName, { color: colors.foreground }]}>{upstream}</Text>
        <Text style={[styles.label, { color: colors.muted }]}>→</Text>
        <Text numberOfLines={1} style={[styles.sourceModel, { color: colors.muted }]}>{upstreamModel}</Text>
        {source.circuitOpen ? <ShieldAlert size={15} color={colors.danger} />
          : disabled && <Text style={[styles.sourceStatus, { color: colors.muted }]}>{inactive}</Text>}
      </View>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  field: { minWidth: 0, gap: 4 },
  label: { fontSize: 12, lineHeight: 16 },
  vendorIcon: { width: 16, height: 16, flexShrink: 0, justifyContent: 'center', alignItems: 'center' },
  vendorDot: { width: 8, height: 8, borderRadius: 4 },
  empty: { paddingHorizontal: 8, paddingVertical: 10, fontSize: 12 },
  description: { height: 80 },
  systemPrompt: { height: 112 },
  metadata: { gap: 8 },
  metadataRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  sources: { gap: 6 },
  source: { flexDirection: 'row', gap: 4, paddingHorizontal: 10, height: 32, alignItems: 'center', borderRadius: 6 },
  sourceName: { fontSize: 12, fontWeight: '500', flexShrink: 1, maxWidth: '42%' },
  sourceModel: { fontSize: 12, flex: 1, minWidth: 0 },
  sourceStatus: { fontSize: 10 },
});
