import { parseKindsJSON } from '@deeix/core';
import { AudioLines, FastForward, Film, Image, ImagePlus, Type, type LucideIcon } from 'lucide-react-native';
import { StyleSheet, Text, View, type TextStyle } from 'react-native';
import { parseObject } from '../settings/api';
import { SettingsModelIcon } from '../settings/SettingsModelIcon';
import { useSettingsText } from '../settings/controls';
import { colorOpacity } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { choiceLabel } from './admin-resource-data';
import type { AdminRow, LocalLabel } from './admin-types';

const kindIcons: Record<string, { icon: LucideIcon; tint: string; light: string; dark: string; label: LocalLabel }> = {
  chat: { icon: Type, tint: '#0ea5e9', light: '#0369a1', dark: '#7dd3fc', label: ['对话', 'Chat'] },
  audio: { icon: AudioLines, tint: '#8b5cf6', light: '#6d28d9', dark: '#c4b5fd', label: ['语音', 'Audio'] },
  image_gen: { icon: Image, tint: '#10b981', light: '#047857', dark: '#6ee7b7', label: ['图像生成', 'Image generation'] },
  image_edit: { icon: ImagePlus, tint: '#10b981', light: '#047857', dark: '#6ee7b7', label: ['图像编辑', 'Image editing'] },
  video_gen: { icon: Film, tint: '#f43f5e', light: '#be123c', dark: '#fda4af', label: ['视频生成', 'Video generation'] },
  video_extension: { icon: FastForward, tint: '#f43f5e', light: '#be123c', dark: '#fda4af', label: ['视频扩展', 'Video extension'] },
};

const supportedColumns = new Set(['platformModelName', 'vendorName', 'kindsJSON', 'upstreamModelKindsJSON', 'protocolsJSON', 'protocol', 'compatible']);
const compatibility: Record<string, string> = {
  openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google', xai: 'xAI', openrouter: 'OpenRouter', chat01: 'Chat01',
};

export function supportsLLMCell(column: string) {
  return supportedColumns.has(column);
}

export function LLMTableCell({ row, column, origin, value, muted, modelName }: {
  row: AdminRow; column: string; origin: string; value: string; muted: boolean; modelName?: boolean;
}) {
  const t = useSettingsText();
  const { colors, dark, mutedSurface } = useMobileTheme();
  const text = (value: string, style?: TextStyle) =>
    <Text numberOfLines={1} style={[styles.text, { color: muted ? colors.subtle : colors.foreground }, style]}>{value}</Text>;
  const badge = (label: string, key = label, outline = false) => <Text key={key} numberOfLines={1}
    style={[styles.badge, { color: outline ? colors.subtle : colors.foreground, backgroundColor: outline ? 'transparent' : mutedSurface,
      borderWidth: outline ? StyleSheet.hairlineWidth : 0, borderColor: colors.border }]}>{label}</Text>;
  const field = typeof row[column] === 'string' ? row[column] : undefined;
  if (column === 'kindsJSON' || column === 'upstreamModelKindsJSON') {
    const kinds = parseKindsJSON(field);
    return kinds.length ? <View style={[styles.row, styles.kindRow]}>
      {kinds.map((kind) => {
        const entry = Object.hasOwn(kindIcons, kind) ? kindIcons[kind] : undefined;
        if (!entry) return badge(kind);
        const Icon = entry.icon;
        return <View key={kind} style={[styles.kind, { backgroundColor: colorOpacity(entry.tint, .1) }]}>
          <Icon accessible={false} size={12} strokeWidth={2} color={dark ? entry.dark : entry.light} />
        </View>;
      })}
    </View> : text(value);
  }
  if (column === 'protocolsJSON' || column === 'protocol') {
    const protocols = column === 'protocolsJSON' ? parseKindsJSON(field) : field ? [field] : [];
    return protocols.length
      ? <View style={styles.row}>{protocols.map((protocol) => badge(t(...choiceLabel(protocol)), protocol))}</View>
      : text(value);
  }
  if (column === 'compatible') {
    const defaults = parseObject(typeof row.protocolDefaultsJSON === 'string' ? row.protocolDefaultsJSON : undefined) ?? {};
    const count = Object.entries(defaults).filter(([kind, protocol]) => Object.hasOwn(kindIcons, kind) && typeof protocol === 'string' && protocol.trim()).length;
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
    {availability && badge(availability, availability, true)}
    <SettingsModelIcon origin={origin} icon={icon} size={16} />
    {text(value, styles.name)}
  </View>;
}

export function modelKindsLabel(value: unknown, t: (zh: string, en: string) => string) {
  return parseKindsJSON(typeof value === 'string' ? value : undefined).map((kind) =>
    Object.hasOwn(kindIcons, kind) ? t(...kindIcons[kind].label) : kind).join(' · ');
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 6, alignItems: 'center', minWidth: 0, overflow: 'hidden' },
  model: { gap: 8 },
  text: { fontSize: 12, lineHeight: 18, flexShrink: 1 },
  name: { fontWeight: '500' },
  badge: { fontSize: 10, lineHeight: 18, borderRadius: 6, paddingHorizontal: 6, flexShrink: 0, includeFontPadding: false },
  kindRow: { gap: 2 },
  kind: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center', borderRadius: 4 },
});
