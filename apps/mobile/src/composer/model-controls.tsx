import { compactModelLabels } from "@deeix/core";
import {
  Brain, Check, ChevronLeft, ChevronRight, Cpu, FileSearch, Globe, ImageIcon, Link2,
  List, Minus, Pin, Plus, Search, SlidersHorizontal, Terminal, Video, Volume2, Wrench,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo, Animated, Easing, Image, Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet,
  Switch, Text, TextInput, useWindowDimensions, View,
} from "react-native";
import { SvgUri } from "react-native-svg";
import { AndroidSystemBars } from "../system/android-system-bars";
import type { ComposerModel, ControlSelections, ControlValue } from "./composer-contract";
import {
  controlLabel, controlValue, controlValueLabel, isRecord, modelAssetURL, modelDisplayName, modelGroups,
  toolEnabled, validControlNumber, type ComposerTool, type ModelControl,
} from "./composer-model";
import type { ComposerPalette as Palette } from "./composer-theme";

export type PinPreferences = Record<string, "toolbar" | "menu">;
export type ModelPanel = { kind: "overview" | "models" | "params" | "advanced" } | { kind: "group" | "control"; id: string } | null;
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
  onPanel: (panel: ModelPanel) => void;
  onSelect: (id: string) => void;
  onControl: (id: string, value: ControlValue | null) => void;
  onTool: (tool: ComposerTool) => void;
  onPin: (id: string, placement: "toolbar" | "menu") => void;
  onOptions: (params: Record<string, unknown>) => void;
}

const builtinControlIcons = {
  brain: Brain, "brain-circuit": Brain, globe: Globe, "globe-2": Globe, earth: Globe,
  search: Search, "file-search": FileSearch, "link-2": Link2, link: Link2, list: List,
  "list-tree": List, terminal: Terminal, "square-terminal": Terminal, code: Terminal,
  settings: SlidersHorizontal, "sliders-horizontal": SlidersHorizontal, wrench: Wrench,
};
const modalityIcons = { image: ImageIcon, audio: Volume2, video: Video, pdf: FileSearch, document: FileSearch };
const modalityLabels = { image: "图片", audio: "音频", video: "视频", pdf: "PDF", document: "文档" };
const tints = {
  light: ["#726aa7", "#655ba7", "#5a4da6", "#51469f", "#6c3994"],
  dark: ["#b5a8e6", "#b4a2ef", "#b6a3ff", "#c09eff", "#d89bff"],
};

function effortTint(index: number, count: number, dark: boolean) {
  const choices = tints[dark ? "dark" : "light"];
  const fraction = Math.max(0, index) / Math.max(1, count - 1);
  return choices[Math.round(fraction * (choices.length - 1))];
}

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

export function ModelControls({ model, models, recent, pins, selections, tools, options, panel, palette, origin, onPanel, onSelect, onControl, onTool, onPin, onOptions }: Props) {
  const { height, width, fontScale } = useWindowDimensions();
  const shortNames = useMemo(() => {
    const labels = compactModelLabels(models.map((entry) => ({ id: entry.platformModelName, name: modelDisplayName(entry) })));
    return new Map(models.map((entry, index) => [entry.platformModelName, labels[index]]));
  }, [models]);
  const groups = useMemo(() => modelGroups(models), [models]);
  const recentModels = recent.flatMap((id) => models.filter((entry) => entry.platformModelName === id));
  const reasoning = model?.controls?.find((control) => control.kind === "reasoning");
  const parameters: Parameter[] = [
    ...(model?.controls ?? []).filter((control) => control.kind !== "reasoning").map((control) => ({
      id: control.id, label: controlLabel(control), icon: control.icon, placement: control.placement, control,
    })),
    ...tools.map((tool): Parameter => ({ id: tool.id, label: tool.label, icon: tool.icon, placement: "menu", tool })),
  ];
  const explicitPinIDs = parameters.filter((item) => pins[item.id] === "toolbar").slice(0, 6).map((item) => item.id);
  const pinIDs = new Set([...explicitPinIDs, ...parameters.filter((item) => !Object.hasOwn(pins, item.id) && item.placement === "toolbar")
    .slice(0, Math.max(0, 6 - explicitPinIDs.length)).map((item) => item.id)]);
  const pinned = parameters.filter((parameter) => pinIDs.has(parameter.id));
  const shortName = model ? shortNames.get(model.platformModelName) ?? modelDisplayName(model) : "选择模型";
  const effort = reasoning ? controlValue(reasoning, selections) : null;
  const effortAccent = reasoning ? effortTint(reasoning.options.findIndex((item) => item.value === effort), reasoning.options.length, palette.dark) : palette.quiet;
  const [labelWidth, setLabelWidth] = useState(0);
  const [requiredWidth, setRequiredWidth] = useState(0);
  const [tooltip, setTooltip] = useState(false);
  const anchorRef = useRef<View>(null);
  const [anchor, setAnchor] = useState<{ x: number; y: number }>();
  const [windowHeight, setWindowHeight] = useState(0);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const tooltipTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canShowTooltip = labelWidth > 0 && requiredWidth > labelWidth + 1;
  useEffect(() => {
    setTooltip(false);
    return () => { if (tooltipTimeout.current) clearTimeout(tooltipTimeout.current); };
  }, [shortName, labelWidth, requiredWidth, fontScale]);
  const title = model ? modelDisplayName(model) : "选择模型";
  const mark = model?.icon || model?.providerIcon || model?.vendorIcon;
  const selectedGroup = panel?.kind === "group" ? groups.find((group) => group.id === panel.id) : undefined;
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
  const pillStyle = { borderColor: palette.line, backgroundColor: palette.surface };
  const panelWidth = panel?.kind === "overview" ? 288 : panel?.kind === "advanced" ? 430 : 360;
  const panelTitle = panel?.kind === "group" ? selectedGroup?.label : panel?.kind === "control" ? selectedParameter?.label
    : panel?.kind === "params" ? "对话参数" : panel?.kind === "advanced" ? "高级 JSON" : "选择模型";
  const open = Boolean(panel);
  useEffect(() => {
    if (!open) {
      setAnchor(undefined);
      setWindowHeight(0);
      setKeyboardInset(0);
      return;
    }
    let active = true;
    const measure = () => anchorRef.current?.measureInWindow((x, y) => {
      if (active) setAnchor((previous) => previous?.x === x && previous.y === y ? previous : { x, y });
    });
    const frame = requestAnimationFrame(measure);
    const keyboard = Keyboard.addListener("keyboardDidHide", measure);
    // A dialog can take focus from Gboard before the Activity receives keyboardDidHide.
    const afterWindowSettles = setTimeout(measure, 420);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      clearTimeout(afterWindowSettles);
      keyboard.remove();
    };
  }, [height, open, width]);
  const dialogHeight = windowHeight || height;
  const bottom = Math.max(10, keyboardInset + 8, dialogHeight - (anchor?.y ?? dialogHeight) + 4);
  const navigateBack = () => {
    if (panel?.kind === "group") onPanel({ kind: "models" });
    else if (panel?.kind === "advanced" || panel?.kind === "control") onPanel({ kind: "params" });
    else if (!model) close();
    else onPanel({ kind: "overview" });
  };

  function modelRows(entries: ComposerModel[]) {
    return entries.map((entry) => {
      const selected = entry.platformModelName === model?.platformModelName;
      const modalities = entry.inputModalities?.filter((key): key is keyof typeof modalityIcons => Object.hasOwn(modalityIcons, key)) ?? [];
      const name = modelDisplayName(entry);
      return (
        <Pressable key={entry.platformModelName} accessibilityRole="button" accessibilityState={{ selected }}
          accessibilityLabel={modalities.length ? `${name}，支持${modalities.map((key) => modalityLabels[key]).join("、")}` : name}
          onPress={() => { onSelect(entry.platformModelName); close(); }} style={({ pressed }) => [styles.row, (selected || pressed) && { backgroundColor: palette.chip }]}>
          <ModelMark icon={entry.icon || entry.providerIcon || entry.vendorIcon} origin={origin} color={palette.quiet} />
          <Text style={[styles.rowLabel, styles.normalLabel, { color: palette.ink }]} numberOfLines={2}>{name}</Text>
          <View style={styles.modalities} importantForAccessibility="no-hide-descendants">
            {modalities.map((key) => { const Icon = modalityIcons[key]; return <Icon key={key} size={13} color={palette.quiet} strokeWidth={1.75} />; })}
          </View>
          {selected ? <Check size={16} color={palette.active} /> : null}
        </Pressable>
      );
    });
  }

  return (
    <View ref={anchorRef} collapsable={false} style={styles.container}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always"
        onScrollBeginDrag={() => { setTooltip(false); if (panel) close(); }} contentContainerStyle={styles.strip}>
        <Pressable accessibilityRole="button" accessibilityLabel={effort !== null && reasoning ? `${title}，推理强度${controlValueLabel(reasoning, effort)}` : title}
          accessibilityState={{ expanded: panel !== null }}
          onPress={() => {
            if (tooltip) { setTooltip(false); return; }
            onPanel(panel ? null : { kind: model ? "overview" : "models" });
          }}
          onLongPress={canShowTooltip ? () => {
            setTooltip(true);
            if (tooltipTimeout.current) clearTimeout(tooltipTimeout.current);
            tooltipTimeout.current = setTimeout(() => setTooltip(false), 3200);
          } : undefined}
          style={({ pressed }) => [styles.pill, pillStyle, styles.modelPill, { maxWidth: Math.min(width - 32, 220), backgroundColor: palette.chip }, pressed && styles.pressed]}>
          <ModelMark icon={mark} origin={origin} color={palette.ink} />
          <View style={styles.modelLabel} onLayout={(event) => setLabelWidth(event.nativeEvent.layout.width)}>
            <Text numberOfLines={1} style={[styles.chipText, { color: palette.ink }]}>{shortName}</Text>
            <View key={`${shortName}:${fontScale}`} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.measure}>
              <Text style={styles.chipText} onTextLayout={(event) => setRequiredWidth(event.nativeEvent.lines[0]?.width ?? 0)}>{shortName}</Text>
            </View>
          </View>
          {effort !== null && reasoning ? <Text style={[styles.chipText, { color: effortAccent }]}>{controlValueLabel(reasoning, effort)}</Text> : null}
        </Pressable>
        {pinned.map((parameter) => {
          const active = usedParams(parameter);
          const tint = active ? palette.active : palette.quiet;
          const state = parameter.tool || parameter.control?.type === "toggle" ? { checked: active, disabled: parameter.control?.locked } : undefined;
          return (
            <Pressable key={parameter.id} accessibilityLabel={parameter.label}
              accessibilityRole={state ? "switch" : "button"} accessibilityState={state}
              disabled={parameter.control?.locked} onPress={() => operate(parameter)}
              style={({ pressed }) => [styles.pill, pillStyle, active && { backgroundColor: palette.activeFill }, pressed && styles.pressed]}>
              <ControlIcon name={parameter.icon} color={tint} />
              <Text numberOfLines={1} style={[styles.pinText, { color: tint, maxWidth: Math.min(width * 0.6, 208) }]}>{parameter.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {tooltip ? (
        <View style={[styles.tooltip, { backgroundColor: palette.ink }]} pointerEvents="none">
          <Text style={[styles.tooltipText, { color: palette.inverse }]}>{title}</Text>
        </View>
      ) : null}
      {panel && anchor ? (
        <Modal transparent visible animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
          <View style={styles.modalRoot} onLayout={(event) => setWindowHeight(event.nativeEvent.layout.height)}>
          <AndroidSystemBars dark={palette.dark} onKeyboardInset={setKeyboardInset} />
          <Pressable accessibilityLabel="关闭模型面板" accessibilityRole="button" onPress={close} style={StyleSheet.absoluteFill} />
          <View accessibilityViewIsModal style={[styles.panel, {
            left: Math.max(8, Math.min(anchor.x + 2, width - Math.min(panelWidth, width - 30) - 8)),
            bottom,
            borderColor: palette.line, backgroundColor: palette.surface, shadowColor: palette.ink,
            width: Math.max(160, Math.min(panelWidth, width - 30)), maxHeight: Math.max(124, Math.min(dialogHeight - bottom - 22, height * 0.58, 440)),
          }]}>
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
                  <Pressable accessibilityRole="button" onPress={() => onPanel({ kind: "params" })} style={styles.row}>
                    <SlidersHorizontal size={17} color={palette.quiet} strokeWidth={1.7} />
                    <Text style={[styles.rowLabel, { color: palette.ink }]}>对话参数</Text>
                    <ChevronRight size={15} color={palette.quiet} />
                  </Pressable>
                </>
              ) : null}
              {panel.kind === "models" ? (
                <>
                  {recentModels.length ? <><Text style={[styles.sectionLabel, { color: palette.muted }]}>最近</Text>{modelRows(recentModels)}</> : null}
                  {recentModels.length && groups.length ? <Text style={[styles.sectionLabel, { color: palette.muted }]}>渠道</Text> : null}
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
                        <ControlIcon name={parameter.icon} color={palette.quiet} />
                        <Text style={[styles.rowLabel, styles.normalLabel, { color: palette.ink }]} numberOfLines={2}>{parameter.label}</Text>
                        {toggle ? (
                          <Switch accessibilityLabel={parameter.label} value={usedParams(parameter)} disabled={locked}
                            onValueChange={() => operate(parameter)} trackColor={{ false: palette.edge, true: palette.active }}
                            thumbColor={palette.inverse} />
                        ) : (
                          <Pressable accessibilityRole="button" accessibilityLabel={`${parameter.label}，${parameter.control ? controlValueLabel(parameter.control, value) : ""}`}
                            onPress={() => operate(parameter)} disabled={locked} style={styles.valueButton}>
                            <Text numberOfLines={1} style={[styles.normalLabel, { color: palette.quiet }]}>{parameter.control ? controlValueLabel(parameter.control, value) : ""}</Text>
                          </Pressable>
                        )}
                        <Pressable accessibilityRole="button" accessibilityLabel={`${pinned ? "取消固定" : "固定"}${parameter.label}`}
                          accessibilityState={{ selected: pinned }} disabled={!pinned && pinIDs.size >= 6}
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
          </View>
          </View>
        </Modal>
      ) : null}
    </View>
  );
}

function EffortSlider({ control, value, color, onChange }: { control: ModelControl; value: ControlValue | null; color: Palette; onChange: (value: string) => void }) {
  const levels = control.options;
  const index = Math.max(0, levels.findIndex((option) => option.value === value));
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const [reduceMotion, setReduceMotion] = useState(true);
  const drag = useRef<{ start: number; local: number; index: number } | null>(null);
  const pulse = useRef(new Animated.Value(0)).current;
  const picked = dragIndex ?? index;
  const ratio = picked / Math.max(levels.length - 1, 1);
  const tint = effortTint(picked, levels.length, color.dark);
  const thumb = 22;
  const position = Math.max(0, width - thumb) * ratio;
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion, () => {});
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (reduceMotion || picked <= 0) return;
    pulse.setValue(0);
    const animation = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1700 - 1050 * ratio, easing: Easing.linear, useNativeDriver: true }));
    animation.start();
    return () => animation.stop();
  }, [picked, pulse, ratio, reduceMotion]);
  const indexAt = (point: number) => Math.min(levels.length - 1, Math.max(0, Math.round((point - thumb / 2) / Math.max(1, width - thumb) * (levels.length - 1))));
  const label = controlValueLabel(control, levels[picked]?.value ?? value);
  const adjustable = levels.length > 1 && !control.locked;
  const finish = (apply: boolean) => {
    if (apply && drag.current) {
      const selection = levels[drag.current.index]?.value;
      if (selection !== undefined) onChange(selection);
    }
    drag.current = null;
    setDragIndex(null);
  };
  return (
    <View style={styles.effort}>
      <View style={styles.effortHeader}>
        <Brain size={17} color={color.quiet} strokeWidth={1.7} />
        <Text style={[styles.rowLabel, { color: color.ink }]}>推理强度</Text>
        <Text style={[styles.effortValue, { color: tint }]}>{label}</Text>
      </View>
      {adjustable ? (
        <View style={styles.effortArea} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
          accessible accessibilityRole="adjustable" accessibilityLabel="推理强度"
          accessibilityValue={{ min: 0, max: levels.length - 1, now: picked, text: label }}
          accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
          onAccessibilityAction={(event) => {
            const delta = event.nativeEvent.actionName === "increment" ? 1 : -1;
            const next = levels[Math.min(levels.length - 1, Math.max(0, picked + delta))]?.value;
            if (next !== undefined) onChange(next);
          }}
          onStartShouldSetResponderCapture={() => true}
          onResponderGrant={(event) => {
            const { pageX, locationX } = event.nativeEvent;
            const next = indexAt(locationX);
            drag.current = { start: pageX, local: locationX, index: next };
            setFocusedIndex(null);
            setDragIndex(next);
          }}
          onResponderMove={(event) => {
            if (!drag.current) return;
            const next = indexAt(drag.current.local + event.nativeEvent.pageX - drag.current.start);
            drag.current.index = next;
            setDragIndex(next);
          }}
          onResponderRelease={() => finish(true)} onResponderTerminate={() => finish(false)}>
          <View pointerEvents="none" style={[styles.rail, { backgroundColor: color.chip, borderColor: color.line }]}>
            <View style={[styles.railProgress, { backgroundColor: tint, width: position + thumb / 2, opacity: picked ? 1 : 0 }]} />
            {levels.map((level, i) => (
              <View key={level.value} style={[styles.railDot, { left: thumb / 2 - 2 + (width - thumb) * i / (levels.length - 1), backgroundColor: i < picked ? "#eee9ff" : color.muted }]} />
            ))}
            {!reduceMotion && picked > 0 ? <Animated.View style={[styles.railPulse, {
              left: Math.max(1, position - 25), width: 16 + ratio * 20,
              opacity: pulse.interpolate({ inputRange: [0, 0.45, 1], outputRange: [0, 0.6, 0] }),
              transform: [{ translateX: pulse.interpolate({ inputRange: [0, 1], outputRange: [-14, 4] }) }],
            }]} /> : null}
            <View style={[styles.railThumb, { left: position, top: dragIndex !== null ? -1 : 0, backgroundColor: color.surface, borderColor: color.edge }]}>
              <View style={[styles.thumbDot, { backgroundColor: tint }]} />
            </View>
          </View>
          <View style={styles.keyboardStops} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            {levels.map((level, i) => (
              <Pressable key={level.value} focusable tabIndex={0} accessible={false}
                accessibilityLabel={controlValueLabel(control, level.value)}
                onFocus={() => { if (!drag.current) setFocusedIndex(i); }} onBlur={() => setFocusedIndex(null)}
                onPress={() => onChange(level.value)} style={styles.keyboardStep}>
                {focusedIndex === i && dragIndex === null ? <View style={[styles.keyboardIndicator, { borderColor: tint }]} /> : null}
              </Pressable>
            ))}
          </View>
          <View collapsable={false} pointerEvents="box-only" style={StyleSheet.absoluteFill} />
        </View>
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
  pill: { borderWidth: 1, borderRadius: 16, paddingHorizontal: 9, height: 30, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5 },
  modelPill: { paddingHorizontal: 9 },
  modelLabel: { flexShrink: 1, minWidth: 0, justifyContent: "center" },
  chipText: { fontWeight: "600", fontSize: 12, includeFontPadding: false, textAlignVertical: "center" },
  pinText: { fontWeight: "500", fontSize: 13, includeFontPadding: false, textAlignVertical: "center" },
  measure: { opacity: 0, position: "absolute", left: 0, top: 0, width: 5000, height: 1 },
  pressed: { opacity: 0.72 },
  tooltip: { maxWidth: 290, left: 3, bottom: 39, position: "absolute", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7, zIndex: 2 },
  tooltipText: { fontSize: 13, includeFontPadding: false },
  modalRoot: { flex: 1 },
  panel: { position: "absolute", borderWidth: 1, borderRadius: 15, zIndex: 5, padding: 7, elevation: 9, shadowOpacity: 0.14, shadowRadius: 14, shadowOffset: { width: 0, height: 5 } },
  panelContent: { paddingVertical: 1 },
  row: { minHeight: 39, borderRadius: 7, gap: 8, flexDirection: "row", alignItems: "center", paddingHorizontal: 8, paddingVertical: 3 },
  rowLabel: { flex: 1, fontSize: 14, minWidth: 0, includeFontPadding: false },
  normalLabel: { fontSize: 13, includeFontPadding: false },
  overviewName: { fontWeight: "600" },
  modalities: { flexDirection: "row", gap: 3, alignItems: "center" },
  rule: { height: StyleSheet.hairlineWidth, marginHorizontal: 2, marginVertical: 3 },
  panelHeader: { minHeight: 34, flexDirection: "row", alignItems: "center" },
  headerButton: { minWidth: 32, minHeight: 34, alignItems: "center", justifyContent: "center" },
  hTitle: { flex: 1, fontWeight: "600", fontSize: 14, includeFontPadding: false },
  closeIcon: { transform: [{ rotate: "45deg" }] },
  sectionLabel: { fontSize: 11, includeFontPadding: false, marginTop: 9, marginBottom: 4, marginHorizontal: 8 },
  paramRow: { minHeight: 36, flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 8 },
  pinButton: { minWidth: 36, minHeight: 36, justifyContent: "center", alignItems: "center" },
  valueButton: { minHeight: 36, maxWidth: 100, justifyContent: "center", paddingHorizontal: 4 },
  advancedRow: { minHeight: 32 },
  numeric: { padding: 8, gap: 8 },
  numberInput: { flex: 1, borderWidth: 1, borderRadius: 7, textAlign: "center", minHeight: 40 },
  advanced: { padding: 6, gap: 8 },
  jsonInput: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), borderWidth: 1, borderRadius: 8, padding: 8, minHeight: 110, maxHeight: 175, fontSize: 13 },
  saveButton: { alignSelf: "flex-end", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 7 },
  effort: { paddingHorizontal: 8, marginTop: 1, marginBottom: 3 },
  effortHeader: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 33 },
  effortValue: { fontSize: 13, fontWeight: "700", includeFontPadding: false },
  effortArea: { minHeight: 41, justifyContent: "center" },
  rail: { height: 25, borderRadius: 14, borderWidth: 1, justifyContent: "center" },
  railProgress: { height: 24, position: "absolute", left: -1, top: -1, borderTopLeftRadius: 14, borderBottomLeftRadius: 14 },
  railDot: { width: 4, height: 4, borderRadius: 2, position: "absolute" },
  railPulse: { position: "absolute", height: 6, borderRadius: 6, backgroundColor: "#ded6ff" },
  railThumb: { position: "absolute", width: 24, height: 24, borderRadius: 12, borderWidth: 1, alignItems: "center", justifyContent: "center", elevation: 2 },
  thumbDot: { width: 4, height: 4, borderRadius: 2 },
  keyboardStops: { ...StyleSheet.absoluteFill, flexDirection: "row" },
  keyboardStep: { flex: 1, alignItems: "center", justifyContent: "center" },
  keyboardIndicator: { width: 31, height: 31, borderWidth: 1, borderRadius: 16 },
});
