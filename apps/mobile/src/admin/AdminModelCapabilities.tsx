import { AudioLines, ArrowRight, Check, ChevronDown, FileText, Files, Image, Paperclip, RefreshCw, Type, Video, type LucideIcon } from 'lucide-react-native';
import { useRef, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, type LayoutRectangle } from 'react-native';
import type { SessionHost } from '../session/host';
import { useSettingsText } from '../settings/controls';
import { colorOpacity, SettingsButton, SettingsPopover } from '../settings/settings-layout';
import { useMobileTheme } from '../theme/mobile-theme';
import { AdminConfigButton, AdminConfigCheckbox, AdminConfigHint, AdminConfigInput } from './AdminConfigLayout';
import {
  automaticContextWindow, contextAliases, isContextWindow, modelCapabilityProtocols, outputAliases, parseModelCapabilities,
  preferredReasoningDefault, readLimit, reasoningLevels, stringifyModelCapabilities,
} from './admin-model-capability-data';
import { isRow, parseChoices } from './admin-resource-data';
import type { AdminRow, LocalLabel } from './admin-types';
import { useAdminModelCapabilityCatalog } from './use-admin-model-capability-catalog';

const modalityKeys = ['text', 'image', 'pdf', 'audio', 'video', 'document', 'attachment'] as const;
type Modality = typeof modalityKeys[number];
const modalities: Record<Modality, { label: LocalLabel; icon: LucideIcon; colors: readonly [string, string] }> = {
  text: { label: ['文本', 'Text'], icon: Type, colors: ['#0284c7', '#7dd3fc'] },
  image: { label: ['图片', 'Image'], icon: Image, colors: ['#047857', '#6ee7b7'] },
  pdf: { label: ['PDF', 'PDF'], icon: FileText, colors: ['#b45309', '#fcd34d'] },
  audio: { label: ['音频', 'Audio'], icon: AudioLines, colors: ['#6d28d9', '#c4b5fd'] },
  video: { label: ['视频', 'Video'], icon: Video, colors: ['#be123c', '#fda4af'] },
  document: { label: ['文档', 'Document'], icon: Files, colors: ['#b45309', '#fcd34d'] },
  attachment: { label: ['文件', 'File'], icon: Paperclip, colors: ['#b45309', '#fcd34d'] },
};
const imageProtocols = new Set([
  'openai_image_generations', 'openai_image_edits', 'google_image_generation', 'openrouter_images', 'xai_image', 'xai_image_edits',
]);
const contextPresets = [64_000, 128_000, 256_000, 500_000, 1_000_000];
const levelLabels: Record<typeof reasoningLevels[number], LocalLabel> = {
  none: ['关闭', 'Off'], minimal: ['最小', 'Minimal'], low: ['低', 'Low'], medium: ['中', 'Medium'],
  high: ['高', 'High'], xhigh: ['极高', 'Extra high'], max: ['Max', 'Max'], ultra: ['超高', 'Ultra'],
};

export type AdminModelCapabilitiesProps = {
  session: SessionHost; value: string; resourceDraft: AdminRow; resourceRow: AdminRow;
  routeProtocols?: readonly string[];
  disabled?: boolean; onChange: (value: string) => void;
};

type VisualEditor = (onApply: (value: string) => void, onClose: () => void) => ReactNode;

export function AdminModelCapabilitiesInline({
  session, value, resourceDraft, resourceRow, routeProtocols, disabled, onChange, renderVisual,
}: AdminModelCapabilitiesProps & { renderVisual: VisualEditor }) {
  const t = useSettingsText();
  const { colors } = useMobileTheme();
  const [visual, setVisual] = useState(false);
  const [rawOpen, setRawOpen] = useState(false);
  const [raw, setRaw] = useState('');
  const [customContext, setCustomContext] = useState<string>();
  const draft = parseModelCapabilities(value);
  const name = String(resourceDraft.platformModelName ?? '').trim();
  const vendor = String(resourceDraft.vendor ?? '').trim();
  const protocols = modelCapabilityProtocols(resourceDraft, resourceRow, routeProtocols);
  const catalog = useAdminModelCapabilityCatalog(session, name, vendor, protocols, draft ? value : '');
  const blocked = disabled || !draft || rawOpen && raw !== value;
  const context = draft && !automaticContextWindow(draft) ? readLimit(draft, contextAliases) : undefined;
  const output = draft ? readLimit(draft, outputAliases) : undefined;
  const sameModel = name.toLowerCase() === String(resourceRow.platformModelName ?? '').trim().toLowerCase()
    && vendor.toLowerCase() === String(resourceRow.vendor ?? '').trim().toLowerCase();
  const savedDraft = parseModelCapabilities(String(resourceRow.capabilitiesJSON ?? ''));
  const savedManualContext = savedDraft && !automaticContextWindow(savedDraft) && readLimit(savedDraft, contextAliases);
  const savedContext = sameModel && !savedManualContext ? resourceRow.contextWindow : undefined;
  const autoContext = [
    catalog.result?.contextWindow, catalog.openRouterContext, savedContext, catalog.fallback,
  ].find(isContextWindow) ?? catalog.fallback;
  const attachmentInput = protocols.length > 0 && protocols.every((protocol) => protocol === 'chat01_chat_completions');
  const documentInput = protocols.includes('deepseek_responses');
  const inputChoices: Modality[] = attachmentInput ? ['image', 'attachment'] : ['image', 'pdf', 'audio', 'video'];
  if (documentInput && !attachmentInput) inputChoices.push('document');
  const inputOverride = Array.isArray(draft?.inputModalities) ? draft.inputModalities : undefined;
  const detectedInputs = catalog.result?.matched ? catalog.result.inputModalities : undefined;
  const rawInputs = inputOverride ?? (attachmentInput ? ['text', 'image', 'attachment'] : detectedInputs ?? []);
  const inputs = modalityKeys.filter((key) => key === 'text' ? Boolean(inputOverride) || rawInputs.includes(key)
    : inputChoices.includes(key) && rawInputs.includes(key));
  const outputs = modalityKeys.filter((key) => catalog.result?.matched && catalog.result.outputModalities?.includes(key));
  const explicitReasoning = draft?.reasoning != null;
  const reasoning = isRow(draft?.reasoning) ? draft.reasoning : undefined;
  const currentReasoning = explicitReasoning ? reasoning : catalog.result?.reasoning;
  const reasoningChoices = catalog.result?.reasoningTemplate;
  const template = reasoningChoices && (!reasoning || reasoning.format === reasoningChoices.format) ? reasoningChoices : undefined;
  const configuredLevels = parseChoices(currentReasoning?.levels);
  const selectedLevels = reasoningLevels.filter((level) => configuredLevels.includes(level));
  const availableLevels = template?.format === 'toggle' ? template.levels : selectedLevels.filter((level) => template?.levels.includes(level));
  const imageModel = protocols.some((protocol) => imageProtocols.has(protocol)) || isRow(draft?.image)
    || !protocols.length && parseChoices(resourceDraft.kindsJSON ?? resourceDraft.kinds).some((kind) => kind === 'image_gen' || kind === 'image_edit');
  const image = isRow(draft?.image) ? draft.image : {};
  const formatNumber = (number: number) => number.toLocaleString(t('zh-CN', 'en-US'));

  function update(change: (next: AdminRow) => void) {
    if (!draft || disabled) return;
    const next = { ...draft };
    change(next);
    const serialized = stringifyModelCapabilities(next);
    if (serialized === stringifyModelCapabilities(draft)) return;
    if (raw === value) setRaw(serialized);
    onChange(serialized);
  }

  function setContext(nextValue: number | undefined) {
    if (nextValue === context) return;
    update((next) => {
      for (const key of [...contextAliases, '_deeixContextWindowMode']) delete next[key];
      if (nextValue !== undefined) next.contextWindow = nextValue;
      else if (!isContextWindow(catalog.result?.contextWindow) && catalog.openRouterContext && (!output || output < catalog.openRouterContext)) {
        next.contextWindow = catalog.openRouterContext;
        next._deeixContextWindowMode = 'auto';
      }
    });
  }

  function setReasoning(levels: string[], preferredDefault: unknown) {
    if (!template || !levels.length) return;
    const sorted = reasoningLevels.filter((level) => levels.includes(level));
    const budgets = { ...template.budgets, ...(isRow(reasoning?.budgets) ? reasoning.budgets : {}) };
    update((next) => {
      next.reasoning = {
        ...reasoning, format: template.format, levels: sorted,
        default: preferredReasoningDefault(sorted, preferredDefault),
        ...(Object.keys(budgets).length ? { budgets } : {}),
      };
    });
  }

  const contextNumber = Number(customContext);
  const contextValid = isContextWindow(contextNumber) && (!output || contextNumber > output);
  const modeLabel = (custom: boolean) => custom ? t('自定义', 'Custom') : t('自动识别', 'Automatic');
  const contextLabel = t('上下文窗口', 'Context window');
  const rawValid = parseModelCapabilities(raw) !== null;
  const unknown = t('未识别', 'Unknown');
  const labelModalities = (values: Modality[]) => values.map((key) => t(...modalities[key].label)).join(', ');
  const modalitySummary = inputs.length ? [labelModalities(inputs), labelModalities(outputs)].filter(Boolean).join(' → ') : unknown;
  const reasoningSummary = selectedLevels.length ? selectedLevels.map((level) => t(...levelLabels[level])).join(' · ')
    : explicitReasoning ? t('配置无效', 'Invalid') : catalog.result?.matched ? t('不支持', 'Unsupported') : unknown;
  const contextSummary = formatNumber(context ?? autoContext);
  return <View style={styles.section}>
    <View style={styles.intro}>
      <View style={styles.introCopy}><AdminConfigHint>{t('定义当前模型的上下文上限、默认请求参数与原生工具。',
        'Configure the context window, default request parameters, and native tools.')}</AdminConfigHint></View>
      <SettingsButton small variant="ghost" icon={RefreshCw} label={catalog.syncing ? t('同步中', 'Syncing') : t('同步', 'Sync')}
        disabled={disabled || catalog.syncing} onPress={() => void catalog.sync()} />
    </View>
    {catalog.feedback && <AdminConfigHint error={catalog.feedback.error}>{catalog.feedback.text}</AdminConfigHint>}
    {!draft && <AdminConfigHint error>{t('请在高级 JSON 中修正能力配置。', 'Correct the capability configuration in Advanced JSON.')}</AdminConfigHint>}

    <CapabilityRow label={t('模型多模态', 'Model modalities')} mode={modeLabel(Boolean(inputOverride))} disabled={blocked}
      description={t('模型支持的输入与输出类型。', 'Input and output types supported by this model.')} summaryLabel={modalitySummary}
      summary={inputs.length ? <View style={styles.chips}>
        {inputs.map((key) => <ModalityChip key={key} modality={key} />)}
        {outputs.length > 0 && <><ArrowRight size={12} color={colors.muted} />{outputs.map((key) => <ModalityChip key={key} modality={key} />)}</>}
      </View> : <SummaryText>{unknown}</SummaryText>}>
      {(close) => <>
        <CapabilityOption label={modeLabel(false)} checked={!inputOverride} onPress={() => { update((next) => delete next.inputModalities); close(); }} />
        <MenuHeading>{t('自定义输入模态', 'Custom input modalities')}</MenuHeading>
        {(['text', ...inputChoices] as const).map((key) => <CapabilityOption key={key} label={t(...modalities[key].label)}
          checked={key === 'text' || inputs.includes(key)} disabled={key === 'text'} icon={<ModalityChip modality={key} />}
          onPress={() => update((next) => {
            next.inputModalities = modalityKeys.filter((item) => item === 'text' || (item === key ? !inputs.includes(key) : inputs.includes(item)));
          })} />)}
      </>}
    </CapabilityRow>

    <CapabilityRow label={contextLabel} mode={modeLabel(context !== undefined)} disabled={blocked}
      description={t('模型单次请求可处理的最大 Token 数。', 'Maximum tokens the model can process in a single request.')}
      onOpen={() => setCustomContext(context === undefined ? undefined : String(context))}
      summaryLabel={contextSummary} summary={<SummaryText>{contextSummary}</SummaryText>}>
      {(close) => <>
        <CapabilityOption label={modeLabel(false)} checked={context === undefined} onPress={() => { setContext(undefined); close(); }} />
        {contextPresets.map((preset) => <CapabilityOption key={preset} label={preset === 1_000_000 ? '1M' : `${preset / 1_000}K`}
          checked={context === preset} disabled={Boolean(output && preset <= output)} onPress={() => { setContext(preset); close(); }} />)}
        {customContext === undefined ?
          <CapabilityOption label={modeLabel(true)} onPress={() => setCustomContext(String(context ?? autoContext))} /> :
          <View style={styles.customContext}>
            <AdminConfigInput label={contextLabel} value={customContext} keyboardType="number-pad" selectTextOnFocus
              onChangeText={(next) => setCustomContext(next.replace(/\D/g, ''))} />
            {!contextValid && <AdminConfigHint error>{t('请输入 4,096 至 16,000,000 之间且大于最大输出的整数。',
              'Enter an integer from 4,096 to 16,000,000 above the maximum output.')}</AdminConfigHint>}
            <AdminConfigButton label={t('应用', 'Apply')} disabled={!contextValid}
              onPress={() => { setContext(contextNumber); close(); }} />
          </View>}
      </>}
    </CapabilityRow>

    <CapabilityRow label={t('可用推理强度', 'Reasoning levels')} mode={modeLabel(explicitReasoning)} disabled={blocked}
      description={t('模型控件中可选的推理强度档位。', 'Reasoning levels available in the model controls.')}
      summaryLabel={reasoningSummary} summary={<SummaryText>{reasoningSummary}</SummaryText>}>
      {(close) => <>
        <CapabilityOption label={modeLabel(false)} checked={!explicitReasoning} onPress={() => { update((next) => delete next.reasoning); close(); }} />
        {template ? <>
          <MenuHeading>{t('自定义可用档位', 'Customize available levels')}</MenuHeading>
          {template.levels.map((level) => {
            const checked = availableLevels.includes(level);
            return <CapabilityOption key={level} label={t(...levelLabels[level])} checked={checked}
              disabled={template.format === 'toggle' || checked && availableLevels.length === 1}
              onPress={() => setReasoning(checked ? availableLevels.filter((item) => item !== level) : [...availableLevels, level], currentReasoning?.default)} />;
          })}
          {availableLevels.length > 0 && <MenuHeading>{t('默认档位', 'Default level')}</MenuHeading>}
          {availableLevels.map((level) => <CapabilityOption key={level} label={t(...levelLabels[level])} checked={currentReasoning?.default === level}
            onPress={() => { setReasoning(availableLevels, level); close(); }} />)}
        </> : <MenuHeading>{t('可在可视化配置中设置自定义档位。', 'Set custom levels in visual configuration.')}</MenuHeading>}
      </>}
    </CapabilityRow>

    {imageModel && <AdminConfigCheckbox label={t('图像流式调用', 'Image streaming calls')} value={image.stream !== false} disabled={blocked}
      onChange={(enabled) => update((next) => {
        const updated = { ...image };
        if (enabled) delete updated.stream;
        else updated.stream = false;
        if (Object.keys(updated).length) next.image = updated;
        else delete next.image;
      })} />}
    <View style={styles.actions}>
      <View style={styles.action}><SettingsButton small variant="secondary" label={t('可视化配置（推荐）', 'Visual configuration')}
        disabled={blocked} onPress={() => setVisual(true)} /></View>
      <View style={styles.action}><SettingsButton small variant="secondary" icon={ChevronDown} label={t('高级 JSON', 'Advanced JSON')}
        disabled={disabled} onPress={() => { if (!rawOpen) setRaw(value); setRawOpen(!rawOpen); }} /></View>
    </View>
    {rawOpen && <View style={styles.section}>
      <AdminConfigInput label={t('模型能力 JSON', 'Model capabilities JSON')} value={raw} editable={!disabled}
        multiline autoCapitalize="none" autoCorrect={false} style={styles.raw} onChangeText={setRaw} />
      {!rawValid && <AdminConfigHint error>{t('请输入 JSON 对象。', 'Enter a JSON object.')}</AdminConfigHint>}
      <View style={styles.apply}><AdminConfigButton label={t('应用', 'Apply')} disabled={disabled || !rawValid || raw === value}
        onPress={() => onChange(raw)} /></View>
    </View>}
    {visual && renderVisual((next) => { onChange(next); if (raw === value) setRaw(next); setVisual(false); }, () => setVisual(false))}
  </View>;
}

function CapabilityRow({ label, description, summaryLabel, summary, mode, disabled, onOpen, children }: {
  label: string; description: string; summaryLabel: string; summary: ReactNode; mode: string; disabled?: boolean; onOpen?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const { colors, mutedSurface } = useMobileTheme();
  const trigger = useRef<View>(null);
  const [anchor, setAnchor] = useState<LayoutRectangle>();
  const borderColor = colorOpacity(colors.border, .65);
  return <View style={[styles.row, { backgroundColor: mutedSurface }]}>
    <Text numberOfLines={1} style={[styles.rowLabel, { color: colors.foreground }]}>{label}</Text>
    <Pressable ref={trigger} collapsable={false} accessibilityRole="button" accessibilityLabel={label} accessibilityHint={description}
      accessibilityValue={{ text: `${summaryLabel} · ${mode}` }} accessibilityState={{ disabled, expanded: Boolean(anchor) }} disabled={disabled}
      style={({ pressed }) => [styles.trigger, { opacity: disabled ? .55 : pressed ? .75 : 1 }]}
      onPress={() => trigger.current?.measureInWindow((x, y, width, height) => {
        if (!width || !height) return;
        onOpen?.();
        setAnchor({ x: x + width - 32, y, width: 32, height });
      })}>
      <View style={styles.summary}>{summary}</View>
      <View style={[styles.mode, { borderColor }]}><Text numberOfLines={1} style={[styles.text, { color: colors.muted }]}>{mode}</Text></View>
      <View style={[styles.chevron, { borderColor }]}><ChevronDown size={13} strokeWidth={1.6} color={colors.muted} /></View>
    </Pressable>
    {anchor && <SettingsPopover anchor={anchor} minWidth={220} align="end" onClose={() => setAnchor(undefined)}>
      <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {children(() => setAnchor(undefined))}
      </ScrollView>
    </SettingsPopover>}
  </View>;
}

function CapabilityOption({ label, icon, checked, disabled, onPress }: {
  label: string; icon?: ReactNode; checked?: boolean; disabled?: boolean; onPress: () => void;
}) {
  const { colors, mutedSurface } = useMobileTheme();
  return <Pressable accessibilityRole={checked === undefined ? 'menuitem' : 'checkbox'} accessibilityLabel={label}
    accessibilityState={{ checked, disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.option, { backgroundColor: pressed ? mutedSurface : 'transparent' }]}>
    {icon}
    <Text style={[styles.optionLabel, styles.text, { color: disabled ? colors.muted : colors.foreground }]}>{label}</Text>
    {checked && <Check size={13} color={colors.foreground} />}
  </Pressable>;
}

function ModalityChip({ modality }: { modality: Modality }) {
  const t = useSettingsText();
  const { dark } = useMobileTheme();
  const { label, icon: Icon, colors } = modalities[modality];
  const color = colors[dark ? 1 : 0];
  return <View accessible accessibilityLabel={t(...label)} style={[styles.chip, { backgroundColor: colorOpacity(color, .12) }]}>
    <Icon size={12} strokeWidth={1.8} color={color} />
  </View>;
}

function SummaryText({ children }: { children: ReactNode }) {
  const { colors } = useMobileTheme();
  return <Text numberOfLines={1} style={[styles.text, { color: colors.foreground }]}>{children}</Text>;
}

function MenuHeading({ children }: { children: ReactNode }) {
  return <View style={styles.menuHeading}><AdminConfigHint>{children}</AdminConfigHint></View>;
}

const styles = StyleSheet.create({
  section: { gap: 10 },
  intro: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  introCopy: { flex: 1, paddingTop: 4 },
  row: { minHeight: 34, borderRadius: 6, flexDirection: 'row', alignItems: 'stretch', overflow: 'hidden' },
  rowLabel: { alignSelf: 'center', fontSize: 12, lineHeight: 16, paddingStart: 8, maxWidth: '40%' },
  trigger: { flex: 1, flexDirection: 'row', alignItems: 'stretch', minWidth: 0 },
  summary: { flex: 1, minWidth: 0, overflow: 'hidden', justifyContent: 'center', alignItems: 'flex-end', paddingHorizontal: 6 },
  mode: { minWidth: 63, borderStartWidth: 1, paddingHorizontal: 6, justifyContent: 'center', alignItems: 'center' },
  chevron: { width: 32, borderStartWidth: 1, justifyContent: 'center', alignItems: 'center' },
  text: { fontSize: 11, lineHeight: 16 },
  chips: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  chip: { width: 19, height: 19, borderRadius: 4, justifyContent: 'center', alignItems: 'center' },
  option: { minHeight: 32, paddingHorizontal: 8, alignItems: 'center', flexDirection: 'row', gap: 8, borderRadius: 4 },
  optionLabel: { flex: 1 },
  menuHeading: { paddingHorizontal: 8, paddingTop: 7, paddingBottom: 3 },
  customContext: { padding: 6, gap: 6 },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1, minWidth: 0 },
  raw: { minHeight: 160, fontFamily: 'monospace' },
  apply: { alignItems: 'flex-end' },
});
