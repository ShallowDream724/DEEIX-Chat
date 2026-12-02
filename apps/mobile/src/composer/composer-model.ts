import type { NativeToolDefinitionResponse, PublicModelControlResponse } from "@deeix/api-contract";
import labels from "@deeix/core/model-controls/zh-CN.json";
import { displayControlName } from "@deeix/core/model-controls/labels";
import type { ComposerModel, ControlSelections, ControlValue } from "./composer-contract";

export type ModelControl = PublicModelControlResponse;
const optionLabels: Record<string, string> = { ...labels.optionLabels,
  reasoning: "推理强度", reasoning_effort: "推理强度", temperature: "温度", top_p: "Top P",
  text_verbosity: "回复详细程度", verbosity: "回复详细程度", "text.verbosity": "回复详细程度",
  "output_config.effort": "推理强度", web_search: "联网搜索", webSearch: "联网搜索",
  code_execution: "代码执行", codeExecution: "代码执行", url_context: "网页内容",
  showThinking: "思考内容", max_tokens: "最大输出 Token 数",
};
const choiceLabels: Record<string, string> = { on: "开启", off: "关闭", low: "简洁", medium: "适中", high: "详细" };
const reasoningLabels: Record<string, string> = { auto: "自动", none: "关闭", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大", ultra: "超高" };
const toolLabels: Record<string, string> = {
  web_search: "联网搜索", web_search_preview: "联网搜索", web_search_20250305: "联网搜索",
  google_search: "联网搜索", googleSearch: "联网搜索", tool_search: "联网搜索", tool_fetch: "网页内容",
  url_context: "网页内容", urlContext: "网页内容", code_execution: "代码执行", codeExecution: "代码执行",
  code_interpreter: "代码执行", file_search: "文档检索",
};

function customLabel(labels: Record<string, string>, key: string) {
  return Object.hasOwn(labels, key) ? labels[key] : undefined;
}

export function modelDisplayName(model: Pick<ComposerModel, "platformModelName">) {
  const name = model.platformModelName.trim();
  return /^personal:[a-z0-9]{8,32}\/(.+)$/.exec(name)?.[1] ?? name;
}

export function modelGroups(models: ComposerModel[]) {
  const groups = new Map<string, { id: string; label: string; icon: string; models: ComposerModel[] }>();
  for (const model of models) {
    const explicit = model.displayGroupID && model.displayGroupName;
    const personal = model.source === "personal" && model.providerName;
    const id = explicit ? `group:${model.displayGroupID}` : personal ? `provider:${model.providerName}:${model.providerHost}` : `vendor:${model.vendor || "unknown"}`;
    let group = groups.get(id);
    if (!group) {
      group = {
        id,
        label: (explicit ? model.displayGroupName : personal ? model.providerName : model.vendorName || model.vendor) || "其他",
        icon: (explicit ? model.displayGroupIcon : personal ? model.providerIcon : model.vendorIcon) || model.icon,
        models: [],
      };
      groups.set(id, group);
    }
    group.models.push(model);
  }
  return [...groups.values()];
}

export function modelAssetURL(icon: string | null | undefined, origin: string) {
  const value = icon?.trim() || "";
  if (!value) return null;
  const base = origin.replace(/\/$/, "");
  if (/^https?:\/\//i.test(value)) return value;
  const id = /^asset:(ico_[a-f0-9]{32})$/i.exec(value)?.[1];
  if (id) return `${base}/api/v1/llm/icon-assets/${encodeURIComponent(id.toLowerCase())}`;
  if (value === "chat01") return `${base}/icons/chat01.jpg`;
  const bundled = /^\/vendor\/lobehub-icons\/(?:[\d.]+\/)?([\w.-]+)\.svg$/i.exec(value)?.[1];
  if (bundled || /^[a-z\d][\w.-]*$/i.test(value)) return `${base}/vendor/lobehub-icons/1.90.0/${bundled || value}.svg`;
  if (value.startsWith("/") && !value.startsWith("//")) return `${base}${value}`;
  return null;
}

export function controlLabel(control: ModelControl) {
  if (control.kind === "reasoning" && (!control.label || control.label === control.id)) return "推理强度";
  return displayControlName(control.id, control.label, optionLabels);
}

function normalizeControlValue(control: ModelControl, value: ControlValue | null | undefined): ControlValue | null {
  if (value == null || value === "") return null;
  if (control.type === "number") {
    const numeric = Number(value);
    return validControlNumber(control, numeric) ? numeric : null;
  }
  return control.options.some((option) => option.value === value) ? value : null;
}

export function selectedControls(controls: ModelControl[], selections: ControlSelections): ControlSelections {
  return Object.fromEntries(controls.flatMap((control) => {
    if (control.locked || !Object.hasOwn(selections, control.id)) return [];
    const value = normalizeControlValue(control, selections[control.id]);
    return value === null ? [] : [[control.id, value]];
  }));
}

export function controlValue(control: ModelControl, selections: ControlSelections): ControlValue | null {
  const explicit = !control.locked && Object.hasOwn(selections, control.id) ? selections[control.id] : null;
  return normalizeControlValue(control, explicit) ?? normalizeControlValue(control, control.default);
}

export function validControlNumber(control: ModelControl, value: number) {
  if (!Number.isFinite(value) || (control.integer && !Number.isInteger(value))) return false;
  if ((control.min != null && value < control.min) || (control.max != null && value > control.max)) return false;
  if (!control.step || control.step <= 0) return true;
  const steps = (value - (control.min ?? 0)) / control.step;
  return Math.abs(steps - Math.round(steps)) < 1e-6;
}

export function controlValueLabel(control: ModelControl, value: ControlValue | null) {
  if (value === null) return "默认";
  const label = control.options.find((option) => option.value === value)?.label;
  if (label && label !== String(value)) return label;
  if (control.kind === "reasoning") return customLabel(reasoningLabels, String(value)) || String(value);
  if (value === "auto") return "自动";
  if (control.type === "toggle" || /verbosity/.test(control.id)) return customLabel(choiceLabels, String(value)) || String(value);
  return String(value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseCapabilities(model: ComposerModel | undefined) {
  try {
    const source: unknown = JSON.parse(model?.capabilitiesJSON || "{}");
    return isRecord(source) ? source : {};
  } catch { return {}; }
}

type ToolPayload = Record<string, unknown>;
export interface ComposerTool {
  id: string;
  label: string;
  icon: string;
  defaultEnabled: boolean;
  payloads: ToolPayload[];
}

export function modelNativeTools(model: ComposerModel | undefined, catalog: NativeToolDefinitionResponse[]) {
  const capability = parseCapabilities(model);
  const rawTools = Array.isArray(capability.nativeTools) ? capability.nativeTools : [];
  const keys = Array.isArray(capability.nativeToolKeys) ? capability.nativeToolKeys : [];
  const visible = new Map<string, ComposerTool>();
  function append(toolKey: string, type: string, label: string, payload: ToolPayload, defaultEnabled: boolean) {
    const visualKey = type || toolKey || Object.keys(payload).join("/");
    if (!visualKey || !Object.keys(payload).length) return;
    const id = `native-tool:${visualKey}`;
    const existing = visible.get(id);
    if (existing) {
      if (!existing.payloads.some((candidate) => JSON.stringify(candidate) === JSON.stringify(payload))) existing.payloads.push(payload);
      existing.defaultEnabled ||= defaultEnabled;
      return;
    }
    const normalizedKey = toolKey.split(".").at(-1) || type;
    const text = customLabel(labels.nativeToolLabels, toolKey.replaceAll(".", "__"))
      || customLabel(toolLabels, normalizedKey) || customLabel(toolLabels, type)
      || displayControlName(toolKey || type, label, labels.nativeToolLabels);
    const icon = /search/i.test(visualKey) ? (/file/i.test(visualKey) ? "file-search" : "globe")
      : /url|fetch/i.test(visualKey) ? "link-2"
        : /code/i.test(visualKey) ? "terminal" : "wrench";
    visible.set(id, { id, label: text, icon, payloads: [payload], defaultEnabled });
  }
  for (const raw of rawTools) {
    if (!isRecord(raw) || raw.enabled === false) continue;
    const key = String(raw.key ?? raw.toolKey ?? "");
    const payload = isRecord(raw.payload) ? raw.payload : {};
    const type = String(raw.type ?? payload.type ?? "");
    const protocols = Array.isArray(raw.protocols) ? raw.protocols : raw.protocol ? [raw.protocol] : [];
    const candidates = catalog.filter((tool) => !tool.meteringOnly
      && (key ? tool.toolKey === key : type ? tool.type === type : false)
      && (!protocols.length || protocols.includes(tool.protocol)));
    if (candidates.length) {
      for (const tool of candidates) append(tool.toolKey, tool.type, String(raw.label ?? tool.label), { ...tool.payload, ...payload }, raw.defaultEnabled === true || (raw.defaultEnabled === undefined && tool.defaultEnabled && tool.toolKey.startsWith("deepseek.")));
    } else {
      const defaultEnabled = raw.defaultEnabled === true || (raw.defaultEnabled === undefined && (key === "deepseek.tool_search" || key === "deepseek.tool_fetch"));
      append(key, type, String(raw.label ?? ""), Object.keys(payload).length ? payload : type ? { type } : {}, defaultEnabled);
    }
  }
  if (rawTools.length === 0) {
    for (const tool of catalog) {
      if (keys.includes(tool.toolKey) && !tool.meteringOnly) append(tool.toolKey, tool.type, tool.label, tool.payload, tool.defaultEnabled && tool.toolKey.startsWith("deepseek."));
    }
  }
  return [...visible.values()];
}

function providerToolMatches(candidate: unknown, tool: ComposerTool) {
  if (!isRecord(candidate)) return false;
  return tool.payloads.some((payload) => typeof candidate.type === "string"
    ? candidate.type === payload.type : Object.keys(payload).some((key) => key !== "type" && Object.hasOwn(candidate, key)));
}

export function toolEnabled(options: Record<string, unknown>, tool: ComposerTool) {
  return Array.isArray(options.tools) ? options.tools.some((entry) => providerToolMatches(entry, tool)) : tool.defaultEnabled;
}

export function toggleTool(options: Record<string, unknown>, tool: ComposerTool, allTools: ComposerTool[]) {
  const selected = toolEnabled(options, tool);
  const tools = Array.isArray(options.tools) ? options.tools : allTools.filter((candidate) => candidate.defaultEnabled).flatMap((candidate) => candidate.payloads);
  const update = tools.filter((entry) => !providerToolMatches(entry, tool));
  if (!selected) update.push(...tool.payloads);
  return { ...options, tools: update };
}
