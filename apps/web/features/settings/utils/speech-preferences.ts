import type { SpeechPreferences, SpeechProviderPreferences } from "@/features/chat";

export const SITE_DEFAULT_SPEECH_OPTION = "__site_default__";

export function buildSpeechPreferencesUpdate(
  preferences: SpeechPreferences,
  provider: string,
  changes: SpeechProviderPreferences,
): string {
  const choice = { ...preferences[provider] };
  if ("voice" in changes) delete choice.voice_name;
  Object.assign(choice, changes);
  if (!choice.voice) delete choice.voice_name;
  for (const field of ["voice", "voice_name", "speed", "style"] as const) {
    if (choice[field] === undefined) delete choice[field];
  }
  const next = { ...preferences, [provider]: choice };
  if (Object.keys(next[provider]).length === 0) delete next[provider];
  return JSON.stringify(next);
}
