import { compactModelLabels } from "@deeix/core";
import {
  AudioLines, Brain, Check, ChevronLeft, ChevronRight, CircleDollarSign, Cpu, Files, FileSearch, FileText, Globe, ImageIcon, Link2,
  List, Mic, Minus, Paperclip, Pin, Plus, Search, SlidersHorizontal, Terminal, TicketSlash, Type, Video, Wrench,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Image, Platform, Pressable, ScrollView, StyleSheet,
  Text, TextInput, useWindowDimensions, View,
} from "react-native";
import Svg, { Circle, Path, SvgUri } from "react-native-svg";
import { describeInputModalities, mediaModalities, MODALITY_ICON_NAMES, parseModelModalities } from "../../../web/features/chat/model/model-modalities";
import enChat from "../../../web/i18n/messages/en-US/chat.json";
import zhChat from "../../../web/i18n/messages/zh-CN/chat.json";
import { ComposerAttachmentButton } from "./composer-attachment-button";
import { EffortSlider, effortTint } from "./effort-slider";
import { orderEffortOptions } from "./effort-levels";
import { ModelPopover } from "./model-popover";
import { ModelPrice } from "./model-price";
import { SwitchIndicator } from "../theme/mobile-switch";
import type { MobileSession } from "../session/types";
import type { ComposerModel, ControlSelections, ControlValue } from "./composer-contract";
import {
  controlLabel, controlValue, controlValueLabel, isRecord, modelAssetURL, modelDisplayName, modelGroups,
  toolEnabled, validControlNumber, type ComposerTool, type ModelControl,
} from "./composer-model";
import type { ComposerPalette as Palette } from "./composer-theme";
import { DictationBar, type ModelDictation } from "./dictation-bar";

export type PinPreferences = Record<string, "toolbar" | "menu">;
export type ModelPanel = { kind: "overview" | "models" | "groups" | "params" | "advanced" } | { kind: "group" | "control"; id: string } | { kind: "price"; id: string; group?: string } | null;
interface Props {
  model?: ComposerModel;
  models: ComposerModel[];
  recent: string[];
  pins: PinPreferences;
  selections: ControlSelections;
  tools: ComposerTool[];
  options: Record<string, unknown>;
  panel: ModelPanel;
  palette: Palette;
  origin: string;
  session?: MobileSession;
  billingEnabled: boolean;
  dictation?: ModelDictation;
  showDraftTools: boolean;
  draftToolsDisabled: boolean;
  attachmentTrayExpanded: boolean;
  onPanel: (panel: ModelPanel) => void;
  onSelect: (id: string) => void;
  onControl: (id: string, value: ControlValue | null) => void;
  onTool: (tool: ComposerTool) => void;
  onPin: (id: string, placement: "toolbar" | "menu") => void;
  onOptions: (params: Record<string, unknown>) => void;
  onPhotoQuestion: () => void;
  onOpenAttachments: () => void;
}

const builtinControlIcons = {
  brain: Brain, "brain-circuit": Brain, globe: Globe, "globe-2": Globe, earth: Globe,
  search: Search, "file-search": FileSearch, "link-2": Link2, link: Link2, list: List,
  "list-tree": List, terminal: Terminal, "square-terminal": Terminal, code: Terminal,
  settings: SlidersHorizontal, "sliders-horizontal": SlidersHorizontal, wrench: Wrench,
};
const modalityIcons = { Type, Image: ImageIcon, FileText, AudioLines, Video, Files, Paperclip };
export function ModelMark({ icon, origin, color, size = 16 }: { icon?: string; origin: string; color: string; size?: number }) {
  const url = modelAssetURL(icon, origin);
  const [failed, setFailed] = useState<string | null>(null);
  const onFailure = useCallback(() => setFailed(url), [url]);
  if (!url || url === failed) return <Cpu aria-hidden size={size} strokeWidth={1.7} color={color} />;
  if (/\.svg(?:[?#]|$)/i.test(url)) {
    return <SvgUri uri={url} width={size} height={size} color={color} onError={onFailure} />;
  }
  return <Image source={{ uri: url }} style={{ width: size, height: size }} resizeMode="contain" onError={onFailure} />;
}

function ControlIcon({ name, color, size = 16 }: { name: string; color: string; size?: number }) {
  const Icon = Object.hasOwn(builtinControlIcons, name) ? builtinControlIcons[name as keyof typeof builtinControlIcons] : SlidersHorizontal;
  return <Icon aria-hidden color={color} size={size} strokeWidth={1.75} />;
}

interface Parameter {
  id: string;
  label: string;
  icon: string;
  placement: ModelControl["placement"];
  control?: ModelControl;
  tool?: ComposerTool;
}

export function ModelControls({
  model, models, recent, pins, selections, tools, options, panel, palette, origin, session, billingEnabled, dictation,
  showDraftTools, draftToolsDisabled, attachmentTrayExpanded,
  onPanel, onSelect, onControl, onTool, onPin, onOptions, onPhotoQuestion, onOpenAttachments,
}: Props) {
  const { width, fontScale } = useWindowDimensions();
  const english = /^en(?:[-_]|$)/i.test(session?.user.locale ?? "");
  const { title: inputTitle, separator, ...modalityNames } = (english ? enChat : zhChat).modelPicker.inputModalities;
  const shortNames = useMemo(() => {
    const labels = compactModelLabels(models.map((entry) => ({ id: entry.platformModelName, name: modelDisplayName(entry) })));
    return new Map(models.map((entry, index) => [entry.platformModelName, labels[index]]));
  }, [models]);
  const groups = useMemo(() => modelGroups(models), [models]);
  const recentModels = recent.flatMap((id) => models.filter((entry) => entry.platformModelName === id));
  const reasoning = useMemo(() => {
    const control = model?.controls?.find((entry) => entry.kind === "reasoning");
    return control && { ...control, options: orderEffortOptions(control.options) };
  }, [model?.controls]);
  const parameters: Parameter[] = [
    ...(model?.controls ?? []).filter((control) => control.kind !== "reasoning").map((control) => ({
      id: control.id, label: controlLabel(control), icon: control.icon, placement: control.placement, control,
    })),
    ...tools.map((tool): Parameter => ({ id: tool.id, label: tool.label, icon: tool.icon, placement: "menu", tool })),
  ];
  const explicitPinIDs = parameters.filter((item) => pins[item.id] === "toolbar").map((item) => item.id);
  const pinIDs = new Set([...explicitPinIDs, ...parameters.filter((item) => !Object.hasOwn(pins, item.id) && item.placement === "toolbar")
    .map((item) => item.id)]);
  const pinned = parameters.filter((parameter) => pinIDs.has(parameter.id));
  const shortName = model ? shortNames.get(model.platformModelName) ?? modelDisplayName(model) : "选择模型";
  const effort = reasoning ? controlValue(reasoning, selections) : null;
  const effortAccent = reasoning ? effortTint(reasoning.options, reasoning.options.findIndex((item) => item.value === effort), palette.dark) : palette.quiet;
  const [labelWidth, setLabelWidth] = useState(0);
  const [requiredWidth, setRequiredWidth] = useState(0);
  const [tooltip, setTooltip] = useState(false);
  const anchorRef = useRef<View | null>(null);
  const modelButton = useRef<View>(null);
  const pinButtons = useRef(new Map<string, View>());
  const tooltipTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canShowTooltip = labelWidth > 0 && requiredWidth > labelWidth + 1;
  useEffect(() => {
    setTooltip(false);
    return () => { if (tooltipTimeout.current) clearTimeout(tooltipTimeout.current); };
  }, [shortName, labelWidth, requiredWidth, fontScale]);
  const title = model ? modelDisplayName(model) : "选择模型";
  const mark = model?.icon || model?.providerIcon || model?.vendorIcon;
  const selectedGroup = panel?.kind === "group" ? groups.find((group) => group.id === panel.id) : undefined;
  const priceModel = panel?.kind === "price" ? models.find((entry) => entry.platformModelName === panel.id) : undefined;
  const selectedParameter = panel?.kind === "control" ? parameters.find((parameter) => parameter.id === panel.id) : undefined;
  const usedParams = (parameter: Parameter) => parameter.tool ? toolEnabled(options, parameter.tool)
    : parameter.control?.type === "toggle" ? controlValue(parameter.control, selections) === "on"
      : Object.hasOwn(selections, parameter.id);
  const operate = (parameter: Parameter) => {
    if (parameter.tool) onTool(parameter.tool);
    else if (parameter.control && !parameter.control.locked) {
      if (parameter.control.type === "toggle") onControl(parameter.id, usedParams(parameter) ? "off" : "on");
      else onPanel({ kind: "control", id: parameter.id });
    }
  };
  const close = () => onPanel(null);
  const dictating = Boolean(dictation?.active);
  const pillStyle = { borderColor: palette.line, backgroundColor: palette.surface };
  const browsingModels = panel?.kind === "models" || panel?.kind === "groups" || panel?.kind === "group" || panel?.kind === "price";
  const panelWidth = browsingModels ? 360 : 288;
  const panelTitle = panel?.kind === "group" ? selectedGroup?.label : panel?.kind === "control" ? selectedParameter?.label
    : panel?.kind === "price" && priceModel ? modelDisplayName(priceModel) : panel?.kind === "groups" ? "全部模型"
    : panel?.kind === "params" ? "对话参数" : panel?.kind === "advanced" ? "高级 JSON" : "选择模型";
  const navigateBack = () => {
    if (panel?.kind === "group") onPanel({ kind: recentModels.length ? "groups" : "models" });
    else if (panel?.kind === "groups") onPanel({ kind: "models" });
    else if (panel?.kind === "price") onPanel(panel.group ? { kind: "group", id: panel.group } : { kind: "models" });
    else if (panel?.kind === "advanced" || panel?.kind === "control") onPanel({ kind: "params" });
    else if (!model) close();
    else onPanel({ kind: "overview" });
  };

  function modelRows(entries: ComposerModel[]) {
    return entries.map((entry) => {
      const selected = entry.platformModelName === model?.platformModelName;
      const modalities = parseModelModalities(entry.inputModalities);
      const description = describeInputModalities(modalities, { title: inputTitle, separator, names: modalityNames });
      const name = modelDisplayName(entry);
      const PriceIcon = entry.pricing?.isFree ? TicketSlash : CircleDollarSign;
      return (
        <View key={entry.platformModelName} style={{ flexDirection: "row", alignItems: "center", borderRadius: 7, backgroundColor: selected ? palette.chip : undefined }}>
        <Pressable accessibilityRole="button" accessibilityState={{ selected }}
          accessibilityLabel={description ? `${name}${english ? ", " : "，"}${description}` : name}
          onPress={() => { onSelect(entry.platformModelName); close(); }} style={({ pressed }) => [styles.row, { flex: 1 }, pressed && { backgroundColor: palette.chip }]}>
          <ModelMark icon={entry.icon || entry.providerIcon || entry.vendorIcon} origin={origin} color={palette.quiet} />
          <Text style={[styles.rowLabel, styles.normalLabel, { color: palette.ink }]} numberOfLines={2}>{name}</Text>
          {description ? <View style={styles.modalities} importantForAccessibility="no-hide-descendants">
            {mediaModalities(modalities).map((modality) => {
              const Icon = modalityIcons[MODALITY_ICON_NAMES[modality]];
              return <Icon key={modality} size={13} color={palette.quiet} strokeWidth={1.8} />;
            })}
          </View> : null}
          {selected ? <Check size={16} color={palette.active} /> : null}
        </Pressable>
        {billingEnabled && entry.pricing && entry.source !== "personal" && <Pressable accessibilityRole="button" accessibilityLabel={`查看${name}价格`}
          onPress={() => onPanel({ kind: "price", id: entry.platformModelName, group: selectedGroup?.id })}
          style={{ minWidth: 32, minHeight: 38, alignItems: "center", justifyContent: "center" }}>
          <PriceIcon size={15} color={palette.quiet} strokeWidth={1.7} />
        </Pressable>}
        </View>
      );
    });
  }

  return (
    <View style={styles.container}>
      <View pointerEvents={dictating ? "none" : "auto"} accessibilityElementsHidden={dictating}
        importantForAccessibility={dictating ? "no-hide-descendants" : "auto"}
        style={[showDraftTools && styles.draftToolbar, dictating && styles.hiddenStrip]}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always"
          scrollEnabled={!dictating} style={showDraftTools && styles.draftViewport}
          onScrollBeginDrag={() => { setTooltip(false); if (panel) close(); }} contentContainerStyle={[styles.strip, showDraftTools && styles.draftStrip]}>
          <View style={[styles.leadingControls, !showDraftTools && { maxWidth: width - 32 }]}>
            <Pressable ref={modelButton} collapsable={false} accessibilityRole="button" accessibilityLabel={effort !== null && reasoning ? `${title}，推理强度${controlValueLabel(reasoning, effort)}` : title}
              accessibilityState={{ expanded: panel !== null }}
              onPress={() => {
                if (tooltip) { setTooltip(false); return; }
                anchorRef.current = modelButton.current;
                onPanel(panel ? null : { kind: model ? "overview" : "models" });
              }}
              onLongPress={canShowTooltip ? () => {
                setTooltip(true);
                if (tooltipTimeout.current) clearTimeout(tooltipTimeout.current);
                tooltipTimeout.current = setTimeout(() => setTooltip(false), 3200);
              } : undefined}
              style={({ pressed }) => [styles.pill, pillStyle, !showDraftTools && styles.modelPill, { backgroundColor: palette.chip }, pressed && styles.pressed]}>
              <ModelMark icon={mark} origin={origin} color={palette.ink} />
              <View style={styles.modelLabel} onLayout={(event) => setLabelWidth(event.nativeEvent.layout.width)}>
                <Text numberOfLines={1} style={[styles.chipText, { color: palette.ink }]}>{shortName}</Text>
                <View key={`${shortName}:${fontScale}`} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.measure}>
                  <Text style={styles.chipText} onTextLayout={(event) => setRequiredWidth(event.nativeEvent.lines[0]?.width ?? 0)}>{shortName}</Text>
                </View>
              </View>
              {effort !== null && reasoning ? <Text style={[styles.chipText, { color: effortAccent }]}>{controlValueLabel(reasoning, effort)}</Text> : null}
            </Pressable>
            {dictation ? (
              <Pressable accessibilityRole="button" accessibilityLabel="点击说话"
                hitSlop={{ top: 6, bottom: 6 }}
                accessibilityHint={dictation.finishing ? "正在补全听写，点击可开始下一段" : undefined}
                accessibilityState={{ disabled: dictation.disabled }} disabled={dictation.disabled} onPressIn={dictation.onPrepare}
                onPress={(event) => {
                  event.stopPropagation();
                  setTooltip(false);
                  if (panel) close();
                  dictation.onPress();
                }}
                style={({ pressed }) => [styles.pill, styles.toolPill, pillStyle, !showDraftTools && styles.compressiblePill,
                  dictation.disabled && styles.disabled, pressed && styles.pressed]}>
                <Mic aria-hidden size={16} strokeWidth={1.8} color={palette.quiet} />
                <Text numberOfLines={1} accessibilityLiveRegion={dictation.finishing ? "polite" : undefined}
                  style={[styles.toolLabel, styles.dictationLabel, { color: palette.quiet }]}>
                  {dictation.finishing ? "正在补全听写…" : "点击说话"}
                </Text>
              </Pressable>
            ) : null}
          </View>
          {showDraftTools ? (
            <Pressable accessibilityRole="button" accessibilityLabel="拍照答疑"
              accessibilityState={{ disabled: draftToolsDisabled }} disabled={draftToolsDisabled} onPress={onPhotoQuestion}
              hitSlop={{ top: 6, bottom: 6 }} style={({ pressed }) => [styles.pill, styles.toolPill, pillStyle,
                draftToolsDisabled && styles.disabled, pressed && styles.pressed]}>
              <PhotoQuestionIcon color={palette.quiet} />
              <Text numberOfLines={1} style={[styles.toolLabel, { color: palette.quiet }]}>拍照答疑</Text>
            </Pressable>
          ) : null}
          {pinned.map((parameter) => {
            const active = usedParams(parameter);
            const tint = active ? palette.active : palette.quiet;
            const state = parameter.tool || parameter.control?.type === "toggle" ? { checked: active, disabled: parameter.control?.locked } : undefined;
            return (
              <Pressable key={parameter.id} ref={(node) => { if (node) pinButtons.current.set(parameter.id, node); else pinButtons.current.delete(parameter.id); }}
                collapsable={false} accessibilityLabel={parameter.label}
                accessibilityRole={state ? "switch" : "button"} accessibilityState={state}
                disabled={parameter.control?.locked} onPress={() => { anchorRef.current = pinButtons.current.get(parameter.id) ?? modelButton.current; operate(parameter); }}
                hitSlop={{ top: 6, bottom: 6 }}
                style={({ pressed }) => [styles.pill, styles.toolPill, pillStyle, active && { backgroundColor: palette.activeFill }, pressed && styles.pressed]}>
                <ControlIcon name={parameter.icon} color={tint} />
                <Text numberOfLines={1} style={[styles.toolLabel, { color: tint }, !showDraftTools && { maxWidth: Math.min(width * 0.6, 208) }]}>{parameter.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>
        {showDraftTools ? <ComposerAttachmentButton color={palette.ink} expanded={attachmentTrayExpanded}
          disabled={draftToolsDisabled} onPress={onOpenAttachments} /> : null}
      </View>
      {dictation?.active ? <DictationBar dictation={dictation} palette={palette} /> : null}
      {!dictating && tooltip ? (
        <View style={[styles.tooltip, { backgroundColor: palette.ink }]} pointerEvents="none">
          <Text style={[styles.tooltipText, { color: palette.inverse }]}>{title}</Text>
        </View>
      ) : null}
      {!dictating && panel ? (
        <ModelPopover anchor={anchorRef} width={panelWidth} close={close}
          style={{ ...styles.panel, borderColor: palette.line, backgroundColor: palette.surface, shadowColor: palette.ink }}>
          {panel.kind !== "overview" ? (
            <View style={styles.panelHeader}>
              <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={navigateBack} style={styles.headerButton}>
                <ChevronLeft size={18} strokeWidth={1.7} color={palette.quiet} />
              </Pressable>
              <Text numberOfLines={1} style={[styles.hTitle, { color: palette.ink }]}>{panelTitle}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭模型面板" onPress={close} style={styles.headerButton}>
                <Plus size={18} strokeWidth={1.7} color={palette.quiet} style={styles.closeIcon} />
              </Pressable>
            </View>
          ) : null}
          {panel.kind === "advanced" ? (
            <ScrollView keyboardShouldPersistTaps="always" nestedScrollEnabled showsVerticalScrollIndicator={false}>
              <AdvancedOptions options={options} palette={palette} onSave={(next) => { onOptions(next); onPanel({ kind: "params" }); }} />
            </ScrollView>
          ) : (
            <ScrollView keyboardShouldPersistTaps="always" nestedScrollEnabled showsVerticalScrollIndicator={false} contentContainerStyle={styles.panelContent}>
              {panel.kind === "overview" ? (
                <>
                  <Pressable accessibilityRole="button" accessibilityLabel={`切换模型，当前为${title}`} onPress={() => onPanel({ kind: "models" })} style={styles.row}>
                    <ModelMark icon={mark} origin={origin} size={18} color={palette.quiet} />
                    <Text style={[styles.rowLabel, styles.overviewName, { color: palette.ink }]}>{title}</Text>
                    <ChevronRight size={15} color={palette.quiet} />
                  </Pressable>
                  {reasoning ? <EffortSlider control={reasoning} value={effort} color={palette} onChange={(value) => onControl(reasoning.id, value)} /> : null}
                  <View style={[styles.rule, { backgroundColor: palette.line }]} />
                  <Pressable accessibilityRole="button" onPress={() => onPanel({ kind: "params" })} style={[styles.row, styles.advancedRow]}>
                    <SlidersHorizontal size={17} color={palette.quiet} strokeWidth={1.7} />
                    <Text style={[styles.rowLabel, { color: palette.ink }]}>对话参数</Text>
                    <ChevronRight size={15} color={palette.quiet} />
                  </Pressable>
                </>
              ) : null}
              {panel.kind === "price" && priceModel && <ModelPrice model={priceModel} palette={palette} session={session} />}
              {panel.kind === "models" && recentModels.length > 0 && <>
                <Text style={[styles.sectionLabel, { color: palette.muted }]}>最近使用</Text>{modelRows(recentModels)}
                <View style={[styles.rule, { backgroundColor: palette.line }]} />
                <Pressable accessibilityRole="button" onPress={() => onPanel({ kind: "groups" })} style={styles.row}>
                  <List size={16} color={palette.quiet} /><Text style={[styles.rowLabel, { color: palette.ink }]}>全部模型</Text><ChevronRight size={15} color={palette.quiet} />
                </Pressable></>}
              {panel.kind === "groups" || (panel.kind === "models" && recentModels.length === 0) ? (
                <>
                  {groups.map((group) => (
                    <Pressable key={group.id} accessibilityRole="button" onPress={() => onPanel({ kind: "group", id: group.id })} style={styles.row}>
                      <ModelMark icon={group.icon} origin={origin} color={palette.quiet} />
                      <Text style={[styles.rowLabel, { color: palette.ink }]}>{group.label}</Text>
                      <Text style={{ color: palette.muted }}>{group.models.length}</Text>
                      <ChevronRight size={15} color={palette.quiet} />
                    </Pressable>
                  ))}
                  {!groups.length ? <Text style={[styles.sectionLabel, { color: palette.muted }]}>暂无可用模型</Text> : null}
                </>
              ) : null}
              {panel.kind === "group" && selectedGroup ? modelRows(selectedGroup.models) : null}
              {panel.kind === "params" ? (
                <>
                  {parameters.map((parameter) => {
                    const value = parameter.control ? controlValue(parameter.control, selections) : null;
                    const toggle = parameter.control?.type === "toggle" || Boolean(parameter.tool);
                    const locked = Boolean(parameter.control?.locked);
                    const pinned = pinIDs.has(parameter.id);
                    return (
                      <View key={parameter.id} style={styles.paramRow}>
                        <Pressable accessibilityRole={toggle ? "switch" : "button"}
                          accessibilityLabel={toggle ? parameter.label : `${parameter.label}，${parameter.control ? controlValueLabel(parameter.control, value) : ""}`}
                          accessibilityState={{ disabled: locked, checked: toggle ? usedParams(parameter) : undefined }}
                          onPress={() => operate(parameter)} disabled={locked} style={[styles.parameterAction, locked && { opacity: .5 }]}>
                          <ControlIcon name={parameter.icon} color={toggle && usedParams(parameter) ? palette.active : palette.quiet} />
                          <Text style={[styles.rowLabel, styles.normalLabel, { color: palette.ink }]} numberOfLines={2}>{parameter.label}</Text>
                          {toggle ? <SwitchIndicator small value={usedParams(parameter)} /> :
                            <Text numberOfLines={2} style={[styles.parameterValue, styles.normalLabel, { color: palette.quiet }]}>{parameter.control ? controlValueLabel(parameter.control, value) : ""}</Text>}
                        </Pressable>
                        <Pressable accessibilityRole="button" accessibilityLabel={`${pinned ? "取消固定" : "固定"}${parameter.label}`}
                          accessibilityState={{ selected: pinned }}
                          onPress={() => onPin(parameter.id, pinned ? "menu" : "toolbar")} style={styles.pinButton}>
                          <Pin size={16} strokeWidth={1.65} color={pinned ? palette.active : palette.muted} fill={pinned ? palette.active : "transparent"} />
                        </Pressable>
                      </View>
                    );
                  })}
                  <View style={[styles.rule, { backgroundColor: palette.line }]} />
                  <Pressable accessibilityRole="button" onPress={() => onPanel({ kind: "advanced" })} style={[styles.row, styles.advancedRow]}>
                    <Terminal size={15} color={palette.quiet} strokeWidth={1.7} />
                    <Text style={[styles.rowLabel, styles.normalLabel, { color: palette.ink }]}>高级 JSON</Text>
                    <ChevronRight size={15} color={palette.quiet} />
                  </Pressable>
                </>
              ) : null}
              {panel.kind === "control" && selectedParameter?.control ? (
                <ParameterValues key={selectedParameter.id} control={selectedParameter.control} selections={selections}
                  palette={palette} onChange={(value) => onControl(selectedParameter.id, value)} onDone={navigateBack} />
              ) : null}
            </ScrollView>
          )}
        </ModelPopover>
      ) : null}
    </View>
  );
}

function ParameterValues({ control, selections, palette, onChange, onDone }: {
  control: ModelControl; selections: ControlSelections; palette: Palette;
  onChange: (value: ControlValue | null) => void; onDone: () => void;
}) {
  const value = controlValue(control, selections);
  const [input, setInput] = useState(value === null ? "" : String(value));
  const [error, setError] = useState(false);
  const step = control.step || (control.integer ? 1 : /temperature|top_p|penalty/i.test(control.id) ? 0.1 : 1);
  const numericValue = () => input.trim() ? Number(input.replace(",", ".")) : null;
  function adjust(delta: number) {
    const next = Number(((numericValue() ?? control.min ?? 0) + delta * step).toPrecision(8));
    if (validControlNumber(control, next)) setInput(String(next));
  }
  if (control.type === "number") {
    return (
      <View style={styles.numeric}>
        <View style={styles.paramRow}>
          <Pressable accessibilityRole="button" accessibilityLabel="减小" onPress={() => adjust(-1)} style={styles.pinButton}><Minus color={palette.quiet} size={18} /></Pressable>
          <TextInput style={[styles.numberInput, { color: palette.ink, borderColor: error ? palette.danger : palette.line }]} selectTextOnFocus keyboardType="decimal-pad"
            accessibilityLabel={controlLabel(control)} value={input} onChangeText={(value) => { setInput(value); setError(false); }} />
          <Pressable accessibilityRole="button" accessibilityLabel="增大" onPress={() => adjust(1)} style={styles.pinButton}><Plus color={palette.quiet} size={18} /></Pressable>
        </View>
        {error ? <Text style={{ color: palette.danger }}>请输入符合范围和步长的数值</Text> : null}
        <Pressable accessibilityRole="button" style={[styles.saveButton, { backgroundColor: palette.ink }]} onPress={() => {
          const next = numericValue();
          if (next !== null && !validControlNumber(control, next)) { setError(true); return; }
          onChange(next); onDone();
        }}><Text style={{ color: palette.inverse }}>确定</Text></Pressable>
      </View>
    );
  }
  return control.options.map((option) => (
    <Pressable key={option.value} accessibilityRole="button" accessibilityState={{ selected: option.value === value }}
      onPress={() => { onChange(option.value); onDone(); }} style={styles.row}>
      <Text style={[styles.rowLabel, { color: palette.ink }]}>{controlValueLabel(control, option.value)}</Text>
      {option.value === value ? <Check size={16} color={palette.active} /> : null}
    </Pressable>
  ));
}

function PhotoQuestionIcon({ color }: { color: string }) {
  return (
    <Svg aria-hidden width={16} height={16} viewBox="0 0 20 20" fill="none"
      stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <Path d="M14.8 8.2V4.8a2.6 2.6 0 0 0-2.6-2.6H5.7a2.6 2.6 0 0 0-2.6 2.6V15a2.6 2.6 0 0 0 2.6 2.6H9.1" />
      <Path d="M6.4 6.3h5.1M6.4 9.7h2.2" />
      <Circle cx={13.5} cy={13.6} r={3.15} />
      <Path d="m15.8 15.9 2.2 2.2" />
    </Svg>
  );
}

function AdvancedOptions({ options, palette, onSave }: { options: Record<string, unknown>; palette: Palette; onSave: (params: Record<string, unknown>) => void }) {
  const [input, setInput] = useState(() => JSON.stringify(options, null, 2));
  const [error, setError] = useState(false);
  return (
    <View style={styles.advanced}>
      <TextInput multiline autoCapitalize="none" autoCorrect={false} spellCheck={false} textAlignVertical="top" accessibilityLabel="高级 JSON"
        style={[styles.jsonInput, { color: palette.ink, borderColor: error ? palette.danger : palette.line }]}
        value={input} onChangeText={(value) => { setInput(value); setError(false); }} />
      {error ? <Text accessibilityRole="alert" style={{ color: palette.danger }}>请输入有效的 JSON 对象</Text> : null}
      <Pressable accessibilityRole="button" style={[styles.saveButton, { backgroundColor: palette.ink }]} onPress={() => {
        try {
          const parsed: unknown = JSON.parse(input);
          if (!isRecord(parsed)) throw new Error();
          onSave(parsed);
        } catch { setError(true); }
      }}><Text style={{ color: palette.inverse }}>保存</Text></Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { zIndex: 4 },
  strip: { minHeight: 36, alignItems: "center", gap: 5, paddingHorizontal: 2, paddingBottom: 4 },
  draftToolbar: { flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 4 },
  draftViewport: { flex: 1, minWidth: 0 },
  draftStrip: { minHeight: 44, paddingBottom: 0 },
  hiddenStrip: { opacity: 0 },
  leadingControls: { flexDirection: "row", gap: 5 },
  pill: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 9, height: 30, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5 },
  modelPill: { flexShrink: 1, maxWidth: 220 },
  toolPill: { paddingHorizontal: 7, gap: 4 },
  compressiblePill: { flexShrink: 1 },
  dictationLabel: { flexShrink: 1 },
  modelLabel: { flexShrink: 1, minWidth: 0, justifyContent: "center" },
  chipText: { fontWeight: "600", fontSize: 12, includeFontPadding: false, textAlignVertical: "center" },
  toolLabel: { fontWeight: "500", fontSize: 13, includeFontPadding: false, textAlignVertical: "center" },
  measure: { opacity: 0, position: "absolute", left: 0, top: 0, width: 5000, height: 1 },
  disabled: { opacity: 0.46 },
  pressed: { opacity: 0.72 },
  tooltip: { maxWidth: 290, left: 3, bottom: 39, position: "absolute", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, zIndex: 2 },
  tooltipText: { fontSize: 13, includeFontPadding: false },
  panel: { position: "absolute", borderWidth: 1, borderRadius: 15, zIndex: 5, padding: 7, elevation: 9, shadowOpacity: 0.14, shadowRadius: 14, shadowOffset: { width: 0, height: 5 } },
  panelContent: { paddingVertical: 1 },
  row: { minHeight: 39, borderRadius: 7, gap: 8, flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 3 },
  rowLabel: { flex: 1, fontSize: 14, minWidth: 0, includeFontPadding: false },
  normalLabel: { fontSize: 13, includeFontPadding: false },
  overviewName: { fontWeight: "600" },
  modalities: { flexDirection: "row", gap: 3, alignItems: "center" },
  rule: { height: 1, marginHorizontal: 2, marginVertical: 3 },
  panelHeader: { minHeight: 34, flexDirection: "row", alignItems: "center" },
  headerButton: { minWidth: 32, minHeight: 34, alignItems: "center", justifyContent: "center" },
  hTitle: { flex: 1, fontWeight: "600", fontSize: 14, includeFontPadding: false },
  closeIcon: { transform: [{ rotate: "45deg" }] },
  sectionLabel: { fontSize: 11, includeFontPadding: false, marginTop: 9, marginBottom: 4, marginHorizontal: 8 },
  paramRow: { minHeight: 36, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 8 },
  pinButton: { minWidth: 36, minHeight: 36, justifyContent: "center", alignItems: "center" },
  parameterAction: { flex: 1, minWidth: 0, minHeight: 36, flexDirection: "row", alignItems: "center", gap: 8 },
  parameterValue: { maxWidth: "46%", textAlign: "right" },
  advancedRow: { minHeight: 32 },
  numeric: { padding: 8, gap: 8 },
  numberInput: { flex: 1, borderWidth: 1, borderRadius: 7, textAlign: "center", minHeight: 40 },
  advanced: { padding: 6, gap: 8 },
  jsonInput: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), borderWidth: 1, borderRadius: 8, padding: 8, minHeight: 110, maxHeight: 175, fontSize: 13 },
  saveButton: { alignSelf: "flex-end", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 7 },
});
