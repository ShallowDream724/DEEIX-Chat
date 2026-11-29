"use client";

import * as React from "react";
import { Save } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { loadUserSettingsSnapshot, updateUserSettings, useUserSettings } from "@/entities/user-settings";
import { getSelectedSpeechTTSCapability, getSpeechAutoReadPreference, parseSpeechPreferences, resolveSpeechPreferenceControls, type SpeechProviderPreferences } from "@/features/chat";
import { buildSpeechPreferencesUpdate, SITE_DEFAULT_SPEECH_OPTION } from "@/features/settings/utils/speech-preferences";
import { useLocalizedErrorMessage } from "@/i18n/use-localized-error";
import { useAuthSession } from "@/shared/auth/auth-session-context";
import { SettingsFieldList, SettingsFieldRow, SettingsSection } from "@/shared/components/settings-layout";
import { useSpeechCapabilities } from "@/shared/hooks/use-speech-capabilities";
import { SpeechVoicePicker } from "./chat-speech-voice-picker";

export function ChatSpeechSettings({
  loading,
  onAutoReadChange,
}: {
  loading: boolean;
  onAutoReadChange: (value: string) => void;
}) {
  const t = useTranslations("settings.chatPage.speech");
  const tActions = useTranslations("common.actions");
  const tToasts = useTranslations("settings.chatPage.toasts");
  const translateError = useLocalizedErrorMessage();
  const { accessToken, user } = useAuthSession();
  const userSettings = useUserSettings();
  const capabilities = useSpeechCapabilities();
  const capability = getSelectedSpeechTTSCapability(capabilities);
  const [saving, setSaving] = React.useState(false);
  const [styleDraft, setStyleDraft] = React.useState<{ provider: string; value: string } | null>(null);
  const styleID = React.useId();
  const { defaults, overrides } = capability ? resolveSpeechPreferenceControls(capability, userSettings.settings) : {};
  const savedStyle = overrides?.style ?? defaults?.style ?? "";
  const style = styleDraft && styleDraft.provider === capability?.id ? styleDraft.value : savedStyle;
  const styleDirty = style !== savedStyle;
  const disabled = loading || !userSettings.loaded || saving;
  const voices = capability?.voices;
  const speeds = capability?.speeds;
  const labelVoice = (id: string, name: string) => capability?.id === "deepseek" && (id === "stella" || id === "tide") ? t(id) : name;
  const labelSpeed = (id: string, name: string) => ["slow", "normal", "fast"].includes(id) ? t(`speeds.${id}`) : name;
  const defaultVoice = voices?.find(({ id }) => id === defaults?.voice);
  const defaultSpeed = speeds?.find(({ id }) => id === defaults?.speed);
  const autoRead = getSpeechAutoReadPreference(userSettings.settings["chat.auto_read_replies"]);

  const savePreference = async (changes: SpeechProviderPreferences) => {
    if (!capability || disabled) return false;
    setSaving(true);
    try {
      const latest = await loadUserSettingsSnapshot(accessToken);
      await updateUserSettings(accessToken, {
        "chat.speech_preferences": buildSpeechPreferencesUpdate(parseSpeechPreferences(latest["chat.speech_preferences"]), capability.id, changes),
        ...(capability.id === "deepseek" && "voice" in changes && changes.voice === undefined ? { "chat.speech_voice": "" } : {}),
      });
      return true;
    } catch (error) {
      toast.error(tToasts("saveFailed"), { description: translateError(error, tToasts("retryLater")) });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const saveStyle = async (value: string | undefined) => {
    if (await savePreference({ style: value })) setStyleDraft(null);
  };

  return (
    <SettingsSection
      title={t("sectionTitle")}
      actions={capability?.supports_style && styleDirty ? (
        <Button type="button" size="sm" disabled={disabled} onClick={() => void saveStyle(style)}>
          <Save className="size-3.5" />
          {saving ? tActions("saving") : tActions("save")}
        </Button>
      ) : undefined}
    >
      <SettingsFieldList>
        <SettingsFieldRow title={t("autoReadTitle")} description={capability ? t("autoReadDescription") : t("unavailable")}>
          <Select value={autoRead} onValueChange={onAutoReadChange} disabled={disabled || !capability}>
            <SelectTrigger size="sm" aria-label={t("autoReadTitle")}><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="inherit">{t("siteDefaultValue", { value: t(capabilities.auto_read_replies_default ? "autoReadOn" : "autoReadOff") })}</SelectItem>
              <SelectItem value="true">{t("autoReadOn")}</SelectItem>
              <SelectItem value="false">{t("autoReadOff")}</SelectItem>
            </SelectContent>
          </Select>
        </SettingsFieldRow>
        {capability?.supports_voice_search || voices?.length ? <div className="pt-4">
          <SettingsFieldRow title={t("voiceTitle")} description={t("voiceDescription")}>
            {capability?.supports_voice_search ? (
              <SpeechVoicePicker
                key={JSON.stringify([user?.publicID, capability.id, capability.configuration_version])}
                accessToken={accessToken}
                provider={capability.id}
                defaultVoice={defaults?.voice}
                voices={voices}
                value={overrides?.voice}
                valueName={overrides?.voice_name}
                disabled={disabled}
                onChange={(voice, voice_name) => savePreference({ voice, voice_name })}
              />
            ) : (
              <Select value={overrides?.voice ?? SITE_DEFAULT_SPEECH_OPTION} onValueChange={(voice) => void savePreference({ voice: voice === SITE_DEFAULT_SPEECH_OPTION ? undefined : voice })} disabled={disabled}>
                <SelectTrigger size="sm" aria-label={t("voiceTitle")}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={SITE_DEFAULT_SPEECH_OPTION}>{defaultVoice ? t("siteDefaultValue", { value: labelVoice(defaultVoice.id, defaultVoice.name) }) : t("siteDefault")}</SelectItem>
                  {voices?.map(({ id, name }) => <SelectItem key={id} value={id}>{labelVoice(id, name)}</SelectItem>)}
                </SelectContent>
              </Select>
            )}
          </SettingsFieldRow>
        </div> : null}
        {speeds?.length ? <div className="pt-4">
          <SettingsFieldRow title={t("speedTitle")}>
            <Select value={overrides?.speed ?? SITE_DEFAULT_SPEECH_OPTION} onValueChange={(speed) => void savePreference({ speed: speed === SITE_DEFAULT_SPEECH_OPTION ? undefined : speed })} disabled={disabled}>
              <SelectTrigger size="sm" aria-label={t("speedTitle")}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={SITE_DEFAULT_SPEECH_OPTION}>{defaultSpeed ? t("siteDefaultValue", { value: labelSpeed(defaultSpeed.id, defaultSpeed.name) }) : t("siteDefault")}</SelectItem>
                {speeds.map(({ id, name }) => <SelectItem key={id} value={id}>{labelSpeed(id, name)}</SelectItem>)}
              </SelectContent>
            </Select>
          </SettingsFieldRow>
        </div> : null}
        {capability?.supports_style ? <Field className="gap-2 pt-4">
          <div className="flex items-center justify-between gap-3">
            <FieldLabel htmlFor={styleID} className="mb-0">{t("styleTitle")}</FieldLabel>
            <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs" disabled={disabled || !styleDirty && overrides?.style === undefined} onClick={() => void saveStyle(undefined)}>
              {t("restoreDefault")}
            </Button>
          </div>
          <Textarea
            id={styleID}
            aria-label={t("styleTitle")}
            value={style}
            disabled={disabled}
            rows={3}
            className="min-h-20 resize-y text-xs"
            onChange={(event) => setStyleDraft({ provider: capability.id, value: Array.from(event.target.value).slice(0, capability.max_style_characters ?? 500).join("") })}
          />
        </Field> : null}
      </SettingsFieldList>
    </SettingsSection>
  );
}
