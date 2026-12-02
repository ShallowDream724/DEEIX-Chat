import type { ModelResponse } from '@deeix/api-contract';
import { MODEL_CAPABILITY_PRESETS } from '@deeix/core/models/capability-presets';
import { Check } from 'lucide-react-native';
import { useCallback, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import type { SessionHost } from '../session/host';
import { settingRequest, useSettingsResource } from '../settings/api';
import { ResourceState, useSettingsText } from '../settings/controls';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminConfigBadge, AdminConfigButton, AdminConfigDialog, AdminConfigHint, AdminConfigInput, AdminConfigTabs } from './AdminConfigLayout';
import { fieldChoices, isRow, parseChoices } from './admin-resource-data';
import type { AdminRow } from './admin-types';

async function listModels(session: SessionHost, signal: AbortSignal) {
  const models: ModelResponse[] = [];
  let total = Infinity;
  for (let page = 1; models.length < total; page++) {
    const result = await settingRequest<{ results?: ModelResponse[]; total?: number }>(
      session, `/admin/llm/models?page=${page}&page_size=100`, 'GET', undefined, signal,
    );
    if (!result.results?.length) break;
    models.push(...result.results);
    total = result.total ?? models.length;
  }
  return models;
}

function countDefaults(value: unknown): number {
  if (!isRow(value)) return 1;
  return Object.values(value).reduce<number>((count, child) => count + countDefaults(child), 0);
}

export function AdminModelCapabilityPresets({ session, resourceDraft, onApply, onClose }: {
  session: SessionHost; resourceDraft?: AdminRow; onApply: (value: string) => void; onClose: () => void;
}) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const { width, height } = useWindowDimensions();
  const [tab, setTab] = useState<'presets' | 'models'>('presets');
  const [selectedPreset, setSelectedPreset] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [search, setSearch] = useState('');
  const load = useCallback((signal: AbortSignal) => listModels(session, signal), [session]);
  const models = useSettingsResource(load, tab === 'models');
  const protocols = new Set(parseChoices(resourceDraft?.protocolsJSON ?? resourceDraft?.protocols));
  const labels = new Map(fieldChoices({ name: 'protocol', type: 'string' }) ?? []);
  const protocolLabel = (value: string) => {
    const label = labels.get(value);
    return label ? t(...label) : value;
  };
  const presets = MODEL_CAPABILITY_PRESETS.map((preset) => ({
    ...preset, matched: (preset.protocols ?? [preset.protocol]).some((protocol) => protocols.has(protocol)),
  })).sort((a, b) => Number(b.matched) - Number(a.matched));
  const reusable = (models.value ?? []).flatMap((model) => {
    const value = model.capabilitiesJSON?.trim();
    if (!value || value === '{}' || String(model.id) === String(resourceDraft?.id)) return [];
    const protocol = parseChoices(model.protocolsJSON).map(protocolLabel).join(' / ');
    return [{ model, value, protocol }];
  });
  const normalized = search.trim().toLowerCase();
  const filtered = reusable.filter(({ model, protocol }) => !normalized ||
    `${model.platformModelName} ${model.vendor} ${protocol}`.toLowerCase().includes(normalized));
  const chosen = presets.find(({ id }) => id === selectedPreset);
  const chosenModel = filtered.find(({ model }) => String(model.id) === selectedModel);
  const candidate = tab === 'models' ? chosenModel?.value : chosen && JSON.stringify(chosen.payload, null, 2);
  const responsiveHeight = Math.min(260, Math.max(100, height * .44));

  const title = t('快速复用模型能力', 'Quickly reuse model capabilities');
  const options = [{ value: 'presets' as const, label: t('协议模板', 'Protocol templates') }, { value: 'models' as const, label: t('复用模型', 'Reuse model') }];
  return <AdminConfigDialog title={title} detail={t('选择协议模板，或从已有模型复制一份能力配置。', 'Choose a protocol template, or copy capabilities from an existing model.')}
    maxWidth={520} onClose={onClose} actions={<>
      <AdminConfigButton label={t('取消', 'Cancel')} ghost onPress={onClose} />
      <AdminConfigButton label={t('确认', 'Confirm')} primary disabled={!candidate} onPress={() => {
        if (candidate) onApply(candidate);
      }} />
    </>}>
    <AdminConfigTabs label={title} value={tab} options={options} onChange={setTab} />
    {tab === 'models' && <AdminConfigInput label={t('搜索可复用的模型', 'Search reusable models')} value={search}
      placeholder={t('搜索匹配相同协议和相同类型的模型复用配置', 'Search reusable configs with the same protocol and type')}
      onChangeText={setSearch} autoCapitalize="none" autoCorrect={false} />}
    {tab === 'models' && !models.value ? <ResourceState error={models.error} retry={models.retry} /> :
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={[styles.list, { maxHeight: responsiveHeight, backgroundColor: colors.surface }]}
        contentContainerStyle={styles.listContent}>
        {tab === 'presets' ? presets.map((preset) => {
          const defaults = isRow(preset.payload.defaultOptions) ? countDefaults(preset.payload.defaultOptions) : 0;
          const controls = (Array.isArray(preset.payload.optionControls) ? preset.payload.optionControls.length : 0) + Number(isRow(preset.payload.reasoning));
          const tools = Array.isArray(preset.payload.nativeTools) ? preset.payload.nativeTools.length : 0;
          const summary = t(`${defaults} 个默认值，${controls} 个控件，${tools} 个工具`, `${defaults} defaults, ${controls} controls, ${tools} tools`);
          return <PresetRow key={preset.id} title={preset.label ?? protocolLabel(preset.protocol)}
            selected={selectedPreset === preset.id} onPress={() => setSelectedPreset(preset.id)} description={width >= 640 ? summary : undefined}
            warning={protocols.size > 0 && !preset.matched ? t('协议未匹配', 'Protocol mismatch') : undefined} />;
        }) : filtered.map(({ model, protocol }) => <PresetRow key={model.id} title={model.platformModelName}
          selected={String(model.id) === selectedModel} description={width >= 640 ? protocol || t('暂无可用协议', 'No available protocol') : undefined}
          onPress={() => setSelectedModel(String(model.id))} />)}
        {tab === 'models' && !filtered.length && <View style={styles.empty}>
          <AdminConfigHint>{reusable.length ? t('没有匹配的模型', 'No matching models') : t('暂无可复用的模型能力配置', 'No reusable model capability config')}</AdminConfigHint>
        </View>}
      </ScrollView>}
  </AdminConfigDialog>;
}

function PresetRow({ title, description, warning, selected, onPress }: {
  title: string; description?: string; warning?: string; selected: boolean; onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  const accessory: ReactNode = selected ? <Check size={16} color={colors.foreground} /> : warning ? <AdminConfigBadge>{warning}</AdminConfigBadge> : undefined;
  return <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
    style={({ pressed }) => [styles.row, (selected || pressed) && { backgroundColor: colors.background }]}>
    <Text numberOfLines={1} style={[styles.rowTitle, { color: colors.foreground }]}>{title}</Text>
    {description && <AdminConfigHint>{description}</AdminConfigHint>}
    {accessory}
  </Pressable>;
}

const styles = StyleSheet.create({
  list: { borderRadius: 6 },
  listContent: { padding: 4, gap: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingHorizontal: 8, borderRadius: 4 },
  rowTitle: { flex: 1, minWidth: 0, fontSize: 12, lineHeight: 18, fontWeight: '500', includeFontPadding: false },
  empty: { minHeight: 76, alignItems: 'center', justifyContent: 'center' },
});
