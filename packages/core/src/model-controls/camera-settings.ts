import type { PublicModelControlResponse, PublicModelResponse } from "@deeix/api-contract";
import { isRecord } from "../type-guards.ts";
import { resolveModelNativeToolProtocol } from "./option-policy.ts";

export const cameraModes = ["standard", "advanced"] as const;
export type CameraMode = typeof cameraModes[number];
export type CameraControlValue = string | number | boolean;
type ToolPayload = Record<string, unknown>;
type NativeTool = {
  toolKey: string;
  type: string;
  protocol: string;
  label: string;
  description: string;
  meteringOnly?: boolean;
  payload: ToolPayload;
};
export type CameraModeOptions = {
  controls?: Record<string, CameraControlValue>;
  tools?: ToolPayload[];
  mcpToolIDs?: number[];
  searchMCPToolID?: number;
};
export type CameraMCPGroup = { id: number; label: string; tools: { id: number; label: string }[] };

function parseJSON(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

export function readCameraModeOptions(text: string): CameraModeOptions {
  const value = parseJSON(text);
  if (!isRecord(value)) return {};
  const ids = value.mcpToolIDs;
  return {
    controls: isRecord(value.controls) ? Object.fromEntries(Object.entries(value.controls).filter(
      (entry): entry is [string, CameraControlValue] => ["string", "number", "boolean"].includes(typeof entry[1]),
    )) : undefined,
    tools: Array.isArray(value.tools) ? value.tools.filter(isRecord) : undefined,
    mcpToolIDs: Array.isArray(ids) ? ids.filter((id): id is number => Number.isSafeInteger(id) && id > 0) : undefined,
    searchMCPToolID: typeof value.searchMCPToolID === "number" ? value.searchMCPToolID : undefined,
  };
}

export function resetCameraModelOptions(text: string): string {
  const { mcpToolIDs, searchMCPToolID } = readCameraModeOptions(text);
  return JSON.stringify({ mcpToolIDs, searchMCPToolID });
}

function cameraProtocol(protocol: string) {
  const key = protocol.trim().toLowerCase();
  const normalized = resolveModelNativeToolProtocol(key);
  if (normalized === "openai_responses" && key !== "openai" && key !== "openai_responses") return key;
  return normalized;
}

export function cameraModelOptions(model: PublicModelResponse | undefined, catalog: readonly NativeTool[]) {
  if (!model) return { controls: [], tools: [] };
  const rawProtocols = parseJSON(model.protocolsJSON);
  const protocols = new Set(Array.isArray(rawProtocols) ? rawProtocols.filter(
    (protocol): protocol is string => typeof protocol === "string",
  ).map(cameraProtocol) : []);
  const matchesProtocol = (protocol: string) => protocols.has(cameraProtocol(protocol));
  const controls = (model.controls ?? []).filter(({ protocols }) => !protocols?.length || protocols.some(matchesProtocol));
  const capabilities = parseJSON(model.capabilitiesJSON);
  const configs = isRecord(capabilities) && Array.isArray(capabilities.nativeTools) ? capabilities.nativeTools.filter(isRecord) : [];
  const keys = isRecord(capabilities) && Array.isArray(capabilities.nativeToolKeys) ? capabilities.nativeToolKeys : [];
  const routedTools = new Map<string, NativeTool>();
  for (const tool of catalog) {
    if (tool.meteringOnly || !matchesProtocol(tool.protocol)) continue;
    const config = configs.find((item) => {
      const declaredProtocols = Array.isArray(item.protocols) ? item.protocols : typeof item.protocol === "string" ? [item.protocol] : [];
      const applies = !declaredProtocols.length || declaredProtocols.some((protocol) =>
        typeof protocol === "string" && cameraProtocol(protocol) === cameraProtocol(tool.protocol));
      const key = item.key ?? item.toolKey;
      const type = item.type ?? (isRecord(item.payload) ? item.payload.type : undefined);
      return applies && (key ? key === tool.toolKey : type === tool.type);
    });
    if (config ? config.enabled === false : configs.length || !keys.includes(tool.toolKey)) continue;
    routedTools.set(tool.toolKey, {
      ...tool,
      label: typeof config?.label === "string" && config.label ? config.label : tool.label,
      payload: { ...tool.payload, ...(isRecord(config?.payload) ? config.payload : {}) },
    });
  }
  return { controls, tools: [...routedTools.values()] };
}

export function cameraControlNumberIsValid(control: PublicModelControlResponse, text: string) {
  if (!text.trim()) return true;
  const value = Number(text);
  if (!Number.isFinite(value) || (control.integer && !Number.isInteger(value))) return false;
  if ((control.min != null && value < control.min) || (control.max != null && value > control.max)) return false;
  if (control.step == null || control.step <= 0) return true;
  const steps = (value - (control.min ?? 0)) / control.step;
  return Math.abs(steps - Math.round(steps)) < 1e-6;
}

export function setCameraControl(options: CameraModeOptions, id: string, value: CameraControlValue | undefined): CameraModeOptions {
  const controls = { ...options.controls };
  if (value === undefined) delete controls[id];
  else controls[id] = value;
  return { ...options, controls: Object.keys(controls).length ? controls : undefined };
}

export function cameraToolMatches(candidate: ToolPayload, payload: ToolPayload) {
  if (typeof payload.type === "string") return candidate.type === payload.type;
  return Object.keys(payload).some((key) => Object.hasOwn(candidate, key));
}

export function cameraManagesSearchTool(toolKey: string) {
  return [
    "openai.web_search", "openai.web_search_preview", "xai.web_search", "google.google_search",
    "anthropic.web_search", "deepseek.tool_search",
  ].includes(toolKey);
}

export function setCameraNativeTool(options: CameraModeOptions, payload: ToolPayload, checked: boolean): CameraModeOptions {
  const remaining = options.tools?.filter((tool) => !cameraToolMatches(tool, payload)) ?? [];
  return { ...options, tools: checked ? [...remaining, payload] : remaining };
}

export function setCameraMCPTools(options: CameraModeOptions, ids: number[] | undefined): CameraModeOptions {
  const searchID = options.searchMCPToolID;
  return {
    ...options,
    mcpToolIDs: ids,
    searchMCPToolID: ids === undefined || searchID !== undefined && ids.includes(searchID) ? searchID : undefined,
  };
}

export function cameraHistoryEdgeIsValid(value: string) {
  if (!value.trim()) return true;
  return /^\d+$/.test(value.trim()) && Number(value) >= 1024 && Number(value) <= 4096;
}
