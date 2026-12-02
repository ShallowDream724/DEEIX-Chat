import {
  HARD_DENIED_MODEL_OPTION_PATHS, MODEL_OPTION_POLICY_PROTOCOL_LABELS, MODEL_OPTION_POLICY_PROTOCOLS,
  parseModelOptionRuleMap, uniqueModelOptionPaths, type ModelOptionRuleMap,
} from '@deeix/core/model-controls/option-policy';
import { CircleHelp } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useSettingsText } from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminConfigButton, AdminConfigDialog, AdminConfigField, AdminConfigHint, AdminConfigInput, AdminConfigList, AdminConfigTabs } from './AdminConfigLayout';

type Row = { path: string; scope: string; reason: string };

function buildRows(rules: ModelOptionRuleMap, reason: string): Row[] {
  return MODEL_OPTION_POLICY_PROTOCOLS.flatMap((protocol) => uniqueModelOptionPaths(rules[protocol] ?? [])
    .map((path) => ({ path, scope: MODEL_OPTION_POLICY_PROTOCOL_LABELS[protocol], reason })));
}

export function AdminOptionPolicyEditor({ mode, allowed, denied, label, detail, dirty, disabled, onChange }: {
  mode: string; allowed: string; denied: string; label: string; detail?: string; dirty?: boolean; disabled?: boolean; onChange: (value: string) => void;
}) {
  const t = useSettingsText();
  const { width } = useWindowDimensions();
  const [guideOpen, setGuideOpen] = useState(false);
  const allowedRules = useMemo(() => parseModelOptionRuleMap(allowed), [allowed]);
  const deniedRules = useMemo(() => parseModelOptionRuleMap(denied), [denied]);
  const denial = mode === 'denylist';
  const system = HARD_DENIED_MODEL_OPTION_PATHS.map((path) => ({ path, scope: 'Default', reason: t('系统拦截', 'System blocked') }));
  const filtered = denial ? [...system, ...buildRows(deniedRules.value, t('命中黑名单', 'Matches denylist'))
    .filter(({ path }) => !HARD_DENIED_MODEL_OPTION_PATHS.includes(path))] : system;
  const filteredPaths = new Set(filtered.map(({ path }) => path));
  const passed = denial ? MODEL_OPTION_POLICY_PROTOCOLS.map((protocol) => ({
    path: t('其他字段', 'Other fields'), scope: MODEL_OPTION_POLICY_PROTOCOL_LABELS[protocol], reason: t('未列入黑名单', 'Not in denylist'),
  })) : buildRows(allowedRules.value, t('命中白名单', 'Matches allowlist')).filter(({ path }) => !filteredPaths.has(path));
  const invalid = allowedRules.error || deniedRules.error;
  return <AdminConfigField label={label} detail={detail} dirty={dirty} stacked accessory={
    <AdminConfigButton label={t('教程', 'Guide')} icon={CircleHelp} ghost onPress={() => setGuideOpen(true)} />
  } control={<AdminConfigInput label={label} value={denial ? denied : allowed} editable={!disabled}
    multiline autoCapitalize="none" autoCorrect={false} style={styles.editor} onChangeText={onChange} />}>
    <AdminConfigList>
      <AdminConfigHint>{t('实时预览', 'Live preview')}</AdminConfigHint>
      {invalid ? <AdminConfigHint error>{invalid}</AdminConfigHint> : <View style={width >= 768 ? styles.columns : styles.stacked}>
        <PreviewRows title={t('不过滤', 'Passed through')} empty={t('当前没有可透传路径', 'No paths are currently passed through')} rows={passed} />
        <PreviewRows title={t('过滤', 'Filtered')} empty={t('当前没有过滤路径', 'No paths are currently filtered')} rows={filtered} />
      </View>}
    </AdminConfigList>
    {guideOpen && <PolicyGuide onClose={() => setGuideOpen(false)} />}
  </AdminConfigField>;
}

function PreviewRows({ title, empty, rows }: { title: string; empty: string; rows: Row[] }) {
  const { colors } = useMobileTheme();
  return <View style={[styles.group, { backgroundColor: colors.surface }]}>
    <View style={styles.row}>
      <Text style={[styles.heading, { color: colors.foreground }]}>{title}</Text>
      <AdminConfigHint>{rows.length}</AdminConfigHint>
    </View>
    {rows.length ? rows.map(({ path, scope, reason }) => <View key={`${scope}:${path}:${reason}`} style={styles.previewItem}>
      <View style={styles.row}>
        <Text numberOfLines={1} style={[styles.path, { color: colors.foreground }]}>{path}</Text>
        <AdminConfigHint>{scope}</AdminConfigHint>
      </View>
      <AdminConfigHint>{reason}</AdminConfigHint>
    </View>) : <AdminConfigHint>{empty}</AdminConfigHint>}
  </View>;
}

function PolicyGuide({ onClose }: { onClose: () => void }) {
  const t = useSettingsText();
  const [mode, setMode] = useState<'allowlist' | 'denylist'>('allowlist');
  const { colors } = useMobileTheme();
  const code = (value: string) => <Text selectable style={[styles.guideCode, { color: colors.foreground, backgroundColor: colors.surface }]}>{value}</Text>;
  const allowlist = { default: ['temperature', 'top_p', 'stop'], openai_responses: ['reasoning.effort', 'text.verbosity'] };
  const denylist = { default: ['headers', 'api_key', 'previous_response_id'], anthropic_messages: ['cache_control'] };
  return <AdminConfigDialog title={t('参数透传教程', 'Option forwarding guide')} maxWidth={720} onClose={onClose}
    detail={t('控制用户 options 哪些字段可以进入上游请求。', 'Control which user option fields are forwarded to upstream requests.')}
    actions={<AdminConfigButton primary label={t('关闭', 'Close')} onPress={onClose} />}>
    <AdminConfigField label={t('路径写法', 'Paths')} detail={t('顶层写字段名，嵌套用点号，支持多层。', 'Use the field name at the root and dots for nested fields.')} stacked
      control={code('temperature\nreasoning.effort\ntext.verbosity')} />
    <AdminConfigField label={t('透传策略', 'Forwarding policy')} stacked control={<AdminConfigTabs label={t('透传策略', 'Forwarding policy')}
      value={mode} options={[{ value: 'allowlist', label: t('白名单', 'Allowlist') }, { value: 'denylist', label: t('黑名单', 'Denylist') }]}
      onChange={setMode} />}>
      <AdminConfigHint>{mode === 'allowlist'
        ? t('只放行列出的路径，其他字段丢弃。', 'Only listed paths are forwarded.')
        : t('默认透传，命中黑名单或系统拦截的路径会被移除。', 'Paths are forwarded unless denied by a rule or the system.')}</AdminConfigHint>
      {code(JSON.stringify(mode === 'allowlist' ? allowlist : denylist, null, 2))}
      <AdminConfigHint>{t('default 全协议生效；其他主键只对对应协议生效。', 'The default key applies to all protocols. Other keys apply to their own protocol.')}</AdminConfigHint>
    </AdminConfigField>
    <AdminConfigField label={t('系统拦截', 'System blocked')} detail={t('这些字段始终拦截，不能通过白名单放行。', 'These fields are always blocked, including when listed in the allowlist.')}
      stacked control={code(HARD_DENIED_MODEL_OPTION_PATHS.join(', '))} />
  </AdminConfigDialog>;
}

const styles = StyleSheet.create({
  editor: { height: 260, fontFamily: 'monospace' },
  columns: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  stacked: { gap: 12 },
  group: { flex: 1, minWidth: 0, padding: 10, borderRadius: 6, gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  heading: { fontSize: 12, fontWeight: '500', includeFontPadding: false },
  previewItem: { minWidth: 0, gap: 1 },
  path: { flex: 1, minWidth: 0, fontSize: 12, fontFamily: 'monospace', includeFontPadding: false },
  guideCode: { alignSelf: 'stretch', padding: 10, borderRadius: 6, fontSize: 12, fontFamily: 'monospace', lineHeight: 18 },
});
