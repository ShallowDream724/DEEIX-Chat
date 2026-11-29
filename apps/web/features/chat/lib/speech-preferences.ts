import type { SpeechCapabilities, SpeechSynthesisOptions, SpeechTTSCapability } from "@/shared/api/speech";

export type SpeechProviderPreferences = { voice?: string; voice_name?: string; speed?: string; style?: string };
export type SpeechPreferences = Record<string, SpeechProviderPreferences>;

export function parseSpeechPreferences(value?: string): SpeechPreferences {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).flatMap(([provider, entry]) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
      const preferences: SpeechProviderPreferences = {};
      for (const key of ["voice", "speed", "style"] as const) {
        if (key in entry && typeof entry[key] === "string") preferences[key] = entry[key];
      }
      if (preferences.voice && "voice_name" in entry && typeof entry.voice_name === "string") {
        const name = normalizeSpeechVoiceName(entry.voice_name);
        if (name && name !== preferences.voice) preferences.voice_name = name;
      }
      return [[provider, preferences]];
    }));
  } catch { return {}; }
}

export function getSelectedSpeechTTSCapability(capabilities: SpeechCapabilities): SpeechTTSCapability | undefined {
  // Older servers expose their only enabled provider without a selection field.
  return capabilities.selected_tts_provider
    ? capabilities.tts.find((item) => item.id === capabilities.selected_tts_provider)
    : capabilities.tts[0];
}

export function getSpeechAutoReadPreference(value?: string): "inherit" | "true" | "false" {
  return value === "true" || value === "false" ? value : "inherit";
}

export function isSpeechAutoReadEnabled(capabilities: SpeechCapabilities, value?: string): boolean {
  const preference = getSpeechAutoReadPreference(value);
  return Boolean(getSelectedSpeechTTSCapability(capabilities)) &&
    (preference === "true" || (preference === "inherit" && capabilities.auto_read_replies_default === true));
}

export function normalizeSpeechVoiceID(value?: string): string | undefined {
  const id = value?.trim();
  return id && /^[0-9a-f]{32}$/i.test(id) ? id.toLowerCase() : undefined;
}

export function normalizeSpeechVoiceName(value: string): string | undefined {
  const name = value.trim();
  return name && !/\p{Cc}/u.test(name) ? [...name].slice(0, 120).join("").trimEnd() : undefined;
}

export function resolveSpeechPreferenceControls(capability: SpeechTTSCapability, settings: Readonly<Record<string, string | undefined>>) {
  const preferences = parseSpeechPreferences(settings["chat.speech_preferences"])[capability.id];
  const selectedVoice = preferences?.voice ?? (capability.id === "deepseek" ? settings["chat.speech_voice"] : undefined);
  const voice = capability.voices?.find((item) => item.id === selectedVoice)?.id ??
    (capability.supports_voice_search ? normalizeSpeechVoiceID(selectedVoice) : undefined);
  const supportedDefaultVoice = capability.supports_voice_search ? capability.default_voice :
    capability.voices?.find((item) => item.id === capability.default_voice)?.id;
  const style = preferences?.style;

  return {
    defaults: {
      voice: supportedDefaultVoice ?? capability.voices?.[0]?.id,
      speed: capability.speeds?.find((speed) => speed.id === capability.default_speed)?.id ?? capability.speeds?.[0]?.id,
      style: capability.supports_style ? capability.default_style ?? "" : undefined,
    },
    overrides: {
      voice,
      voice_name: voice ? preferences?.voice_name : undefined,
      speed: capability.speeds?.find((speed) => speed.id === preferences?.speed)?.id,
      style: capability.supports_style && style !== undefined && (!capability.max_style_characters || [...style].length <= capability.max_style_characters) ? style : undefined,
    },
  };
}

export function resolveSpeechPreferences(capability: SpeechTTSCapability, settings: Readonly<Record<string, string | undefined>>): SpeechSynthesisOptions {
  const { defaults, overrides } = resolveSpeechPreferenceControls(capability, settings);
  return {
    provider: capability.id,
    voice: overrides.voice ?? defaults.voice,
    speed: overrides.speed ?? defaults.speed,
    style: overrides.style ?? defaults.style,
  };
}
