import { parseKindsJSON } from '@deeix/core';
import { StyleSheet, Text, View, type TextStyle } from 'react-native';
import { parseObject } from '../settings/api';
import { SettingsModelIcon } from '../settings/SettingsModelIcon';
import { useSettingsText } from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { choiceLabel } from './admin-resource-data';
import { modelKindLabels } from './admin-table-columns';
import type { AdminRow } from './admin-types';

const supportedColumns = new Set(['platformModelName', 'vendorName', 'kindsJSON', 'upstreamModelKindsJSON', 'protocolsJSON', 'protocol', 'compatible']);
const compatibility: Record<string, string> = {
  openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', xai: 'xAI', openrouter: 'OpenRouter', chat01: 'Chat01',
};

export function supportsLLMCell(column: string) {
  return supportedColumns.has(column);
}

export function LLMTableCell({ row, column, origin, value, muted, modelName, modelDetail }: {
  row: AdminRow; column: string; origin: string; value: string; muted: boolean; modelName?: boolean; modelDetail?: string;
}) {
  const t = useSettingsText();
  const { colors, mutedSurface } = useMobileTheme();
  const text = (value: string, style?: TextStyle) =>
    <Text numberOfLines={1} style={[styles.text, { color: muted ? colors.subtle : colors.foreground }, style]}>{value}</Text>;
  const badge = (label: string, key = label, outline = false) => <Text key={key} numberOfLines={1}
    style={[styles.badge, { color: outline ? colors.subtle : colors.foreground, backgroundColor: outline ? 'transparent' : mutedSurface,
      borderWidth: outline ? StyleSheet.hairlineWidth : 0, borderColor: colors.border }]}>{label}</Text>;
  const field = typeof row[column] === 'string' ? row[column] : undefined;
  if (column === 'kindsJSON' || column === 'upstreamModelKindsJSON') {
    return <Text numberOfLines={2} style={[styles.kindText, { color: colors.subtle }]}>{value}</Text>;
  }
  if (column === 'protocolsJSON' || column === 'protocol') {
    const protocols = column === 'protocolsJSON' ? parseKindsJSON(field) : field ? [field] : [];
    return protocols.length
      ? <View style={styles.row}>{protocols.map((protocol) => badge(t(...choiceLabel(protocol)), protocol))}</View>
      : text(value);
  }
  if (column === 'compatible') {
    const defaults = parseObject(typeof row.protocolDefaultsJSON === 'string' ? row.protocolDefaultsJSON : undefined) ?? {};
    const count = Object.entries(defaults).filter(([kind, protocol]) => Object.hasOwn(modelKindLabels, kind) && typeof protocol === 'string' && protocol.trim()).length;
    const compatible = field === 'custom' ? t('自定义', 'Custom') : field && Object.hasOwn(compatibility, field) ? compatibility[field] : value;
    return <View style={styles.row}>
      {badge(compatible)}
      {count > 0 ? badge(t(`${count} 项`, `${count} items`)) : text(t('无默认', 'No defaults'))}
    </View>;
  }
  if (column === 'vendorName') {
    return <View style={styles.row}>
      {typeof row.vendorIcon === 'string' && row.vendorIcon !== '' && <SettingsModelIcon origin={origin} icon={row.vendorIcon} size={14} />}
      {text(value)}
    </View>;
  }
  if (!modelName) return text(value);
  const availability = Number(row.sourceCount) <= 0 ? t('无上游', 'No upstream')
    : row.status !== 'active' || Number(row.activeSourceCount) <= 0 ? t('未启用', 'Not enabled') : undefined;
  const icon = [row.icon, row.vendorIcon, row.vendor].find((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()));
  return <View style={[styles.row, styles.model]}>
    <SettingsModelIcon origin={origin} icon={icon} size={16} />
    <View style={styles.modelText}>
      <View style={styles.row}>
        {text(value, styles.name)}
        {availability && badge(availability, availability, true)}
      </View>
      {modelDetail ? <Text numberOfLines={1} style={[styles.kindText, { color: colors.subtle }]}>{modelDetail}</Text> : null}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 6, alignItems: 'center', minWidth: 0, overflow: 'hidden' },
  model: { gap: 8 },
  modelText: { flex: 1, minWidth: 0 },
  text: { fontSize: 12, lineHeight: 18, flexShrink: 1 },
  name: { fontWeight: '500' },
  badge: { fontSize: 10, lineHeight: 18, borderRadius: 6, paddingHorizontal: 6, flexShrink: 0, includeFontPadding: false },
  kindText: { fontSize: 11, lineHeight: 15 },
});
