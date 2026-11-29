"use client";

import { RefreshCw, Save } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { SettingsFieldEditor } from "@/features/admin/components/shared/settings-runtime-panel";
import { useAdminSpeechSettings } from "@/features/admin/hooks/use-admin-speech-settings";
import {
  FISH_AUDIO_MODELS,
  MAX_MIMO_STYLE_CHARACTERS,
  SPEECH_INPUT_PROVIDERS,
  SPEECH_OUTPUT_PROVIDERS,
  SPEECH_SETTINGS_FIELDS,
  deepSeekTTSUsesOfficialEndpoint,
  fishAudioUsesOfficialEndpoint,
  isSpeechSettingsFieldVisible,
  speechCredentialsSourceKey,
  speechCredentialsSourceOptions,
  type SpeechSettingsField,
} from "@/features/admin/model/speech-settings";
import { SettingsFieldInset, SettingsFieldItem, SettingsFieldList, SettingsFieldRow, SettingsPage, SettingsSection, SettingsSectionSeparator } from "@/shared/components/settings-layout";
import { SpeechFishVoiceField } from "./speech-fish-voice-field";

const GROUPS = ["input", "output", "pricing"] as const;
const FISH_AUDIO_ERRORS = [["fish_audio_model", "fishAudioModelRequired"], ["fish_audio_voice", "fishAudioVoiceInvalid"]] as const;

function credentialSourceRole({ key, subgroupKey }: SpeechSettingsField) {
  if ((subgroupKey === "asr" || subgroupKey === "tts") && key === speechCredentialsSourceKey(subgroupKey)) return subgroupKey;
}

function fieldBlocks(fields: readonly SpeechSettingsField[]) {
  const blocks: { key: string; inset: boolean; fields: SpeechSettingsField[] }[] = [];
  for (const field of fields) {
    const key = field.subgroupKey ?? field.key;
    const previous = blocks.at(-1);
    if (field.subgroupKey && previous?.key === key) previous.fields.push(field);
    else blocks.push({ key, inset: Boolean(field.subgroupKey), fields: [field] });
  }
  return blocks;
}

export function AdminSpeechPage() {
  const t = useTranslations("adminSpeech");
  const tActions = useTranslations("common.actions");
  const tPlayback = useTranslations("settings.chatPage.speech");
  const settings = useAdminSpeechSettings();
  const disabled = settings.loading || settings.saving || Boolean(settings.error);
  const officialFishAudio = fishAudioUsesOfficialEndpoint(settings.values);
  const groups = GROUPS.map((group) => ({ group, blocks: fieldBlocks(SPEECH_SETTINGS_FIELDS.filter((field) => {
    if (field.group !== group || !isSpeechSettingsFieldVisible(field.key, settings.values)) return false;
    const role = credentialSourceRole(field);
    return !role || speechCredentialsSourceOptions(role, settings.values, settings.items).length > 1;
  })) })).filter(({ blocks }) => blocks.length > 0);

  const renderEditor = (field: SpeechSettingsField) => {
    if (field.key === "deepseek_tts_model" && deepSeekTTSUsesOfficialEndpoint(settings.values)) {
      return (
        <SettingsFieldRow key={field.key} title={t("fields.deepseek_tts_model.label")}>
          <span id="speech.deepseek_tts_model" className="text-xs text-muted-foreground">{t("serviceDefaultModel")}</span>
        </SettingsFieldRow>
      );
    }
    const credentialSource = credentialSourceRole(field);
    const officialFishAudioModel = field.key === "fish_audio_model" && officialFishAudio;
    const fishVoice = field.key === "fish_audio_voice";
    const providerOptions = field.key === "input_provider" ? SPEECH_INPUT_PROVIDERS : field.key === "tts_provider" ? SPEECH_OUTPUT_PROVIDERS : undefined;
    const playbackOptions = field.options?.map((value) => ({
      value,
      label: field.key === "deepseek_tts_voice" ? tPlayback(value) : field.key.endsWith("_speed") ? tPlayback(`speeds.${value}`) : value,
    }));
    const options = credentialSource
      ? speechCredentialsSourceOptions(credentialSource, settings.values, settings.items).map((value) => ({ value, label: t(`connectionSources.${value}`) }))
      : officialFishAudioModel ? FISH_AUDIO_MODELS.map((value) => ({ value, label: value }))
        : playbackOptions ?? providerOptions?.map((value) => ({ value, label: t(`providers.${value}`) }));
    const missing = !settings.loading && settings.missingConnectionFields.has(field.key);
    const fishError = !settings.loading && FISH_AUDIO_ERRORS.find(([key]) => (
      field.key === key || (field.key === "tts_provider" && settings.values.tts_provider !== "fish-audio")
    ) && (settings.missingConnectionFields.has(key) || settings.groupSaves.output.missingConnectionFields.has(key)));
    const validationMessage = fishError ? t(fishError[1]) : missing
      ? t(credentialSource ? "connectionRequired" : field.type === "password" ? "apiKeyRequired" : "baseURLRequired")
      : undefined;
    const draft = settings.values[field.key] ?? "";
    if (fishVoice) {
      return <SpeechFishVoiceField key={field.key} value={draft} dirty={settings.dirtyKeys.has(field.key)} disabled={disabled}
        error={validationMessage} onChange={(next) => settings.setValue(field.key, next)} />;
    }
    const value = officialFishAudioModel ? (fishError ? "" : draft.trim() || field.defaultValue) : draft;
    const placeholder = field.useDefaultWhenBlank && !officialFishAudioModel ? field.defaultValue : undefined;
    return <SettingsFieldEditor
      key={field.key}
      field={{
        id: `speech.${field.key}`,
        type: officialFishAudioModel ? "select" : field.type,
        label: t(`fields.${field.key}.label`),
        description: t(`fields.${field.key}.description`),
        placeholder,
        options,
        valueSuffix: field.key === "max_recording_seconds" ? t("seconds") : undefined,
      }}
      value={value}
      configured={settings.items.some((item) => item.key === field.key && item.configured)}
      dirty={settings.dirtyKeys.has(field.key)}
      disabled={disabled}
      afterControl={validationMessage ? <p role="alert" className="text-xs text-destructive">{validationMessage}</p> : undefined}
      onChange={(next) => settings.setValue(field.key, field.key === "mimo_style" ? Array.from(next).slice(0, MAX_MIMO_STYLE_CHARACTERS).join("") : next)}
    />;
  };

  return (
    <SettingsPage>
      {settings.error ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
          <p className="text-xs text-destructive">{settings.error}</p>
          <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => void settings.load()}>
            <RefreshCw className="size-3.5 stroke-1" />
            {tActions("retry")}
          </Button>
        </div>
      ) : null}
      {groups.map(({ group, blocks }, groupIndex) => (
        <div key={group}>
          {groupIndex > 0 ? <SettingsSectionSeparator /> : null}
          <SettingsSection
            title={t(`sections.${group}`)}
            actions={settings.groupSaves[group].patches.length > 0 ? (
              <Button type="button" size="sm" disabled={disabled || settings.groupSaves[group].missingConnectionFields.size > 0} onClick={() => void settings.save(group)}>
                <Save className="size-3.5" />
                {settings.savingGroup === group ? tActions("saving") : tActions("save")}
              </Button>
            ) : undefined}
          >
            <SettingsFieldList>
              {group === "pricing" && settings.values.input_provider === "browser" ? <SettingsFieldRow title={t("fields.charge_asr.label")} description={t("browserFree")}><span className="text-xs text-muted-foreground">{t("free")}</span></SettingsFieldRow> : null}
              <AnimatePresence initial={false}>
                {blocks.map((block, index) => {
                  const itemIndex = index + (group === "pricing" && settings.values.input_provider === "browser" ? 1 : 0);
                  if (!block.inset) return <SettingsFieldItem key={block.key} index={itemIndex}>{block.fields.map(renderEditor)}</SettingsFieldItem>;
                  return <motion.div
                    key={block.key}
                    className="min-w-0"
                    initial={{ opacity: 0, gridTemplateRows: "0fr" }}
                    animate={{ opacity: 1, gridTemplateRows: "1fr" }}
                    exit={{ opacity: 0, gridTemplateRows: "0fr" }}
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    style={{ display: "grid" }}
                  >
                    <div className="-mx-px overflow-hidden px-px pb-px">
                      <SettingsFieldItem index={itemIndex}>
                        <SettingsFieldInset>
                          <SettingsFieldList className="gap-3 md:gap-4">{block.fields.map(renderEditor)}</SettingsFieldList>
                        </SettingsFieldInset>
                      </SettingsFieldItem>
                    </div>
                  </motion.div>;
                })}
              </AnimatePresence>
            </SettingsFieldList>
          </SettingsSection>
        </div>
      ))}
    </SettingsPage>
  );
}
