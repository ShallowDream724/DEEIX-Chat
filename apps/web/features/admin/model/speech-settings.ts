import type { PatchSettingItem, SettingItem, SettingsGrouped } from "@/shared/api/settings-types";
import type { SettingsFieldType } from "@/features/admin/components/shared/settings-runtime-panel";

export type SpeechRole = "asr" | "tts";
export type SpeechSettingsGroup = "input" | "output" | "pricing";
export type SpeechSettingsField = {
  key: string;
  type: SettingsFieldType;
  defaultValue: string;
  group: SpeechSettingsGroup;
  subgroupKey?: SpeechRole | "mimo" | "fish-audio";
  outputProvider?: (typeof SPEECH_OUTPUT_PROVIDERS)[number];
  requiresOwnConnection?: boolean;
  useDefaultWhenBlank?: boolean;
  options?: readonly string[];
};

const DEFAULT_DEEPSEEK_URL = "https://api.deepseek.com";
const DEFAULT_FISH_AUDIO_MODEL = "s2.1-pro-free";
const DEFAULT_MIMO_STYLE = "自然、明亮、轻盈地朗读，亲切有活力。专业术语吐字清楚，保持自然流畅。忠实朗读原文，不增删内容。中文用普通话，英文按英文发音。";
const SPEED_OPTIONS = ["slow", "normal", "fast"] as const;
export const MAX_MIMO_STYLE_CHARACTERS = 500;
export const SPEECH_INPUT_PROVIDERS = ["browser", "doubao-ime", "wetype", "deepseek"] as const;
export const SPEECH_OUTPUT_PROVIDERS = ["deepseek", "mimo", "fish-audio"] as const;
export const FISH_AUDIO_MODELS = [DEFAULT_FISH_AUDIO_MODEL, "s2.1-pro", "s2-pro", "drama-3", "s3-pro", "s1"] as const;

export const SPEECH_SETTINGS_FIELDS: readonly SpeechSettingsField[] = [
  { key: "input_provider", type: "select", defaultValue: "browser", group: "input" },
  { key: "deepseek_asr_credentials_source", type: "select", defaultValue: "own", group: "input", subgroupKey: "asr" },
  { key: "deepseek_asr_base_url", type: "string", defaultValue: DEFAULT_DEEPSEEK_URL, group: "input", subgroupKey: "asr", requiresOwnConnection: true },
  { key: "deepseek_asr_api_key", type: "password", defaultValue: "", group: "input", subgroupKey: "asr", requiresOwnConnection: true },
  { key: "max_recording_seconds", type: "int", defaultValue: "120", group: "input" },
  { key: "max_concurrent_per_user", type: "int", defaultValue: "2", group: "input" },
  { key: "deepseek_tts_enabled", type: "bool", defaultValue: "false", group: "output" },
  { key: "tts_provider", type: "select", defaultValue: "deepseek", group: "output" },
  { key: "deepseek_tts_model", type: "string", defaultValue: "", group: "output", subgroupKey: "tts", outputProvider: "deepseek" },
  { key: "deepseek_tts_credentials_source", type: "select", defaultValue: "own", group: "output", subgroupKey: "tts" },
  { key: "deepseek_tts_base_url", type: "string", defaultValue: DEFAULT_DEEPSEEK_URL, group: "output", subgroupKey: "tts", requiresOwnConnection: true },
  { key: "deepseek_tts_api_key", type: "password", defaultValue: "", group: "output", subgroupKey: "tts", requiresOwnConnection: true },
  { key: "deepseek_tts_voice", type: "select", defaultValue: "stella", group: "output", subgroupKey: "tts", outputProvider: "deepseek", options: ["stella", "tide"] },
  { key: "mimo_model", type: "string", defaultValue: "mimo-v2.5-tts", group: "output", subgroupKey: "mimo", outputProvider: "mimo", useDefaultWhenBlank: true },
  { key: "mimo_base_url", type: "string", defaultValue: "https://api.xiaomimimo.com/v1", group: "output", subgroupKey: "mimo" },
  { key: "mimo_api_key", type: "password", defaultValue: "", group: "output", subgroupKey: "mimo" },
  { key: "mimo_voice", type: "select", defaultValue: "冰糖", group: "output", subgroupKey: "mimo", outputProvider: "mimo", options: ["冰糖", "茉莉", "苏打", "白桦", "Mia", "Chloe", "Milo", "Dean"] },
  { key: "mimo_speed", type: "select", defaultValue: "fast", group: "output", subgroupKey: "mimo", outputProvider: "mimo", options: SPEED_OPTIONS },
  { key: "mimo_style", type: "textarea", defaultValue: DEFAULT_MIMO_STYLE, group: "output", subgroupKey: "mimo", outputProvider: "mimo" },
  { key: "fish_audio_model", type: "string", defaultValue: DEFAULT_FISH_AUDIO_MODEL, group: "output", subgroupKey: "fish-audio", outputProvider: "fish-audio", useDefaultWhenBlank: true },
  { key: "fish_audio_base_url", type: "string", defaultValue: "https://api.fish.audio", group: "output", subgroupKey: "fish-audio" },
  { key: "fish_audio_api_key", type: "password", defaultValue: "", group: "output", subgroupKey: "fish-audio" },
  { key: "fish_audio_voice", type: "string", defaultValue: "default", group: "output", subgroupKey: "fish-audio", outputProvider: "fish-audio", useDefaultWhenBlank: true },
  { key: "fish_audio_speed", type: "select", defaultValue: "normal", group: "output", subgroupKey: "fish-audio", outputProvider: "fish-audio", options: SPEED_OPTIONS },
  { key: "charge_asr", type: "bool", defaultValue: "false", group: "pricing" },
  { key: "asr_cny_per_hour", type: "string", defaultValue: "0.39", group: "pricing" },
  { key: "charge_tts", type: "bool", defaultValue: "false", group: "pricing" },
  { key: "tts_cny_per_10000_characters", type: "string", defaultValue: "1.5", group: "pricing" },
];

export function flattenSpeechSettings(items: readonly SettingItem[]): Record<string, string> {
  const values = Object.fromEntries(SPEECH_SETTINGS_FIELDS.map((field) => [
    field.key,
    field.type === "password" ? "" : items.find((item) => item.key === field.key)?.value ?? field.defaultValue,
  ]));
  if (!SPEECH_INPUT_PROVIDERS.some((provider) => provider === values.input_provider)) values.input_provider = "browser";
  if (!SPEECH_OUTPUT_PROVIDERS.some((provider) => provider === values.tts_provider)) values.tts_provider = "deepseek";
  return values;
}

function peerRole(role: SpeechRole): SpeechRole { return role === "asr" ? "tts" : "asr"; }
export function speechCredentialsSourceKey(role: SpeechRole) { return `deepseek_${role}_credentials_source`; }

function hasSpeechAPIKey(key: string, values: Record<string, string>, items: readonly SettingItem[]) {
  return Boolean(values[key]?.trim()) || items.some((item) => item.key === key && item.configured);
}

function hasOwnSpeechConnection(role: SpeechRole, values: Record<string, string>, items: readonly SettingItem[]) {
  return validSpeechBaseURL(values[`deepseek_${role}_base_url`] ?? "") && hasSpeechAPIKey(`deepseek_${role}_api_key`, values, items);
}

function validSpeechBaseURL(value: string) {
  try {
    const url = new URL(value.trim());
    return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

function isOfficialSpeechEndpoint(value: string | undefined, host: string): boolean {
  if (!value?.trim()) return true;
  try {
    return new URL(value.trim()).hostname.toLowerCase().replace(/\.$/, "") === host;
  } catch { return false; }
}

export function fishAudioUsesOfficialEndpoint(values: Record<string, string>): boolean {
  return isOfficialSpeechEndpoint(values.fish_audio_base_url, "api.fish.audio");
}

export function deepSeekTTSUsesOfficialEndpoint(values: Record<string, string>): boolean {
  const baseURL = values.deepseek_tts_credentials_source === "asr" ? values.deepseek_asr_base_url : values.deepseek_tts_base_url;
  return isOfficialSpeechEndpoint(baseURL, "api.deepseek.com");
}

function validFishAudioModel(values: Record<string, string>): boolean {
  const model = values.fish_audio_model?.trim() || DEFAULT_FISH_AUDIO_MODEL;
  return /^[!-~]{1,256}$/.test(model);
}

export function canReuseSpeechConnection(role: SpeechRole, values: Record<string, string>, items: readonly SettingItem[]): boolean {
  const peer = peerRole(role);
  return values[speechCredentialsSourceKey(peer)] === "own" && hasOwnSpeechConnection(peer, values, items);
}

export function speechCredentialsSourceOptions(role: SpeechRole, values: Record<string, string>, items: readonly SettingItem[]): string[] {
  const peer = peerRole(role);
  return canReuseSpeechConnection(role, values, items) || values[speechCredentialsSourceKey(role)] === peer ? ["own", peer] : ["own"];
}

export function changeSpeechSetting(
  values: Record<string, string>, key: string, value: string, items: readonly SettingItem[], explicitSources: ReadonlySet<string> = new Set(),
): Record<string, string> {
  const next = { ...values, [key]: value };
  const role: SpeechRole | undefined = key === "input_provider" && value === "deepseek" && values.input_provider !== value ? "asr"
    : next.tts_provider === "deepseek" && next.deepseek_tts_enabled === "true"
      && (key === "deepseek_tts_enabled" && values.deepseek_tts_enabled !== value || key === "tts_provider" && values.tts_provider !== value) ? "tts" : undefined;
  if (!role) return next;
  const sourceKey = speechCredentialsSourceKey(role);
  const explicitlyConfigured = explicitSources.has(sourceKey);
  if (!explicitlyConfigured && next[sourceKey] === "own" && !hasSpeechAPIKey(`deepseek_${role}_api_key`, next, items)
    && next[`deepseek_${role}_base_url`] === DEFAULT_DEEPSEEK_URL && canReuseSpeechConnection(role, next, items)) {
    next[sourceKey] = peerRole(role);
  }
  return next;
}

export function isSpeechSettingsFieldVisible(key: string, values: Record<string, string>): boolean {
  const field = SPEECH_SETTINGS_FIELDS.find((field) => field.key === key);
  if (!field) return false;
  if (field.group === "output" && key !== "deepseek_tts_enabled" && values.deepseek_tts_enabled !== "true") return false;
  if (field.outputProvider) {
    return values.tts_provider === field.outputProvider && (key !== "mimo_voice" || values.mimo_model?.trim() !== "mimo-v2.5-tts-voicedesign");
  }
  const subgroup = field.subgroupKey;
  if (subgroup === "asr" || subgroup === "tts") {
    const enabled = subgroup === "asr" ? values.input_provider === "deepseek" : values.tts_provider === "deepseek";
    return enabled && (!field.requiresOwnConnection || values[speechCredentialsSourceKey(subgroup)] === "own");
  }
  if (subgroup) return values.tts_provider === subgroup;
  if (key === "charge_asr") return Boolean(values.input_provider) && values.input_provider !== "browser";
  if (key === "asr_cny_per_hour") return values.input_provider !== "browser" && Boolean(values.input_provider) && values.charge_asr === "true";
  if (key === "tts_cny_per_10000_characters") return values.charge_tts === "true";
  return true;
}

export function speechSettingsMissingConnectionFields(values: Record<string, string>, items: readonly SettingItem[]): ReadonlySet<string> {
  const missing = new Set<string>();
  for (const role of ["asr", "tts"] as const) {
    const active = role === "asr" ? values.input_provider === "deepseek" : values.deepseek_tts_enabled === "true" && values.tts_provider === "deepseek";
    if (!active) continue;
    const sourceKey = speechCredentialsSourceKey(role);
    if (values[sourceKey] !== "own") {
      if (values[sourceKey] !== peerRole(role) || !canReuseSpeechConnection(role, values, items)) missing.add(sourceKey);
    } else {
      if (!validSpeechBaseURL(values[`deepseek_${role}_base_url`] ?? "")) missing.add(`deepseek_${role}_base_url`);
      if (!hasSpeechAPIKey(`deepseek_${role}_api_key`, values, items)) missing.add(`deepseek_${role}_api_key`);
    }
  }
  const provider = values.tts_provider;
  if (values.deepseek_tts_enabled === "true" && (provider === "mimo" || provider === "fish-audio")) {
    const prefix = provider === "fish-audio" ? "fish_audio" : "mimo";
    const baseURLKey = `${prefix}_base_url`;
    const apiKey = `${prefix}_api_key`;
    if (!validSpeechBaseURL(values[baseURLKey] ?? "")) missing.add(baseURLKey);
    if (!hasSpeechAPIKey(apiKey, values, items)) missing.add(apiKey);
  }
  return missing;
}

export function speechSettingsMissingAPIKey(values: Record<string, string>, items: readonly SettingItem[]): boolean {
  return speechSettingsMissingConnectionFields(values, items).size > 0;
}

function speechSettingPatchValue(field: SpeechSettingsField, value: string | undefined): string {
  if (field.useDefaultWhenBlank && !value?.trim()) return field.defaultValue;
  return value ?? "";
}

export function buildSpeechSettingsPatch(current: Record<string, string>, saved: Record<string, string>): PatchSettingItem[] {
  const patches: PatchSettingItem[] = [];
  for (const field of SPEECH_SETTINGS_FIELDS) {
    const value = speechSettingPatchValue(field, current[field.key]);
    if (value === speechSettingPatchValue(field, saved[field.key]) || (field.type === "password" && !value.trim())) continue;
    patches.push({ namespace: "speech", key: field.key, value });
  }
  return patches;
}

export function buildSpeechSettingsGroupSave(
  current: Record<string, string>, saved: Record<string, string>, items: readonly SettingItem[], group: SpeechSettingsGroup,
) {
  const dirty = buildSpeechSettingsPatch(current, saved);
  if (group === "output" && current.deepseek_tts_enabled !== "true") {
    return { patches: dirty.filter(({ key }) => key === "deepseek_tts_enabled"), missingConnectionFields: new Set<string>() };
  }
  const groupKeys = new Set(SPEECH_SETTINGS_FIELDS.filter((field) => field.group === group).map((field) => field.key));
  const patches = dirty.filter(({ key }) => {
    if (!groupKeys.has(key)) return false;
    if (group !== "output") return true;
    return isSpeechSettingsFieldVisible(key, current) && (key !== "deepseek_tts_model" || !deepSeekTTSUsesOfficialEndpoint(current));
  });
  if (group === "pricing" || patches.length === 0) return { patches, missingConnectionFields: new Set<string>() };

  const effective = { ...saved, ...Object.fromEntries(patches.map((item) => [item.key, item.value])) };
  const role = group === "input" ? "asr" : "tts";
  const peer = peerRole(role);
  // A new reference may need the peer's connection in the same transaction,
  // while its enable switch and other unsaved fields remain local drafts.
  if ((role === "asr" || effective.tts_provider === "deepseek") && effective[speechCredentialsSourceKey(role)] === peer && !canReuseSpeechConnection(role, effective, items)) {
    const dependencyKeys = new Set([speechCredentialsSourceKey(peer), `deepseek_${peer}_base_url`, `deepseek_${peer}_api_key`]);
    for (const patch of dirty.filter((item) => dependencyKeys.has(item.key))) {
      patches.push(patch);
      effective[patch.key] = patch.value;
    }
  }
  const missingConnectionFields = new Set(speechSettingsMissingConnectionFields(effective, items));
  if (group === "output" && effective.tts_provider === "fish-audio" && !validFishAudioModel(effective)) {
    missingConnectionFields.add("fish_audio_model");
  }
  const fishVoice = patches.find(({ key }) => key === "fish_audio_voice")?.value.trim();
  if (fishVoice !== undefined && fishVoice !== "default" && !/^[\da-f]{32}$/i.test(fishVoice)) {
    missingConnectionFields.add("fish_audio_voice");
  }
  if (effective.deepseek_asr_credentials_source === "tts" && effective.deepseek_tts_credentials_source === "asr") {
    missingConnectionFields.add(speechCredentialsSourceKey("asr"));
    missingConnectionFields.add(speechCredentialsSourceKey("tts"));
  }
  return { patches, missingConnectionFields };
}

export function mergeSpeechSettingsDraft(
  current: Record<string, string>, saved: Record<string, string>, patches: readonly PatchSettingItem[], nextSaved: Record<string, string>,
): Record<string, string> {
  const next = { ...nextSaved };
  const submitted = new Map(patches.map((item) => [item.key, item.value]));
  for (const field of SPEECH_SETTINGS_FIELDS) {
    if (current[field.key] !== saved[field.key] && speechSettingPatchValue(field, current[field.key]) !== submitted.get(field.key)) {
      next[field.key] = current[field.key];
    }
  }
  return next;
}

export function speechSettingsFromResponse(grouped: SettingsGrouped): SettingItem[] {
  return grouped.speech ?? [];
}
