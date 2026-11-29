"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Input } from "@/components/ui/input";
import { SettingsFieldEditor } from "@/features/admin/components/shared/settings-runtime-panel";
import { FISH_VOICE_PRESETS } from "@/shared/lib/fish-voice-presets";

export function SpeechFishVoiceField({ value, dirty, disabled, error, onChange }: {
  value: string; dirty: boolean; disabled: boolean; error?: string; onChange: (value: string) => void;
}) {
  const t = useTranslations("adminSpeech");
  const tVoice = useTranslations("settings.chatPage.speech.fishVoiceLanguages");
  const [editingID, setEditingID] = useState(false);
  const id = value.trim().toLowerCase();
  const preset = FISH_VOICE_PRESETS.find((voice) => voice.id === id);
  const custom = editingID || Boolean(id && id !== "default" && !preset);
  return (
    <SettingsFieldEditor
      field={{
        id: "speech.fish_audio_voice", type: "select",
        label: t("fields.fish_audio_voice.label"), description: t("fields.fish_audio_voice.description"),
        options: [
          { value: "default", label: t("serviceDefaultVoice") },
          ...FISH_VOICE_PRESETS.map((voice) => ({ value: voice.id, label: `${voice.name} · ${tVoice(voice.locale)}` })),
          { value: "custom", label: t("customVoiceID") },
        ],
      }}
      value={custom ? "custom" : preset?.id ?? "default"}
      disabled={disabled}
      dirty={dirty}
      onChange={(next) => {
        setEditingID(next === "custom");
        if (next !== "custom") onChange(next);
      }}
      afterControl={<>
        {custom ? <Input
          aria-label={t("customVoiceID")} aria-invalid={Boolean(error)}
          autoComplete="off" spellCheck={false} disabled={disabled}
          placeholder={t("voiceIDPlaceholder")} value={id === "default" ? "" : value}
          onChange={(event) => onChange(event.target.value)}
          onBlur={() => setEditingID(false)}
          className="h-8 font-mono text-xs"
        /> : null}
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      </>}
    />
  );
}
