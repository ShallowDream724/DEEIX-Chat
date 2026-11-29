"use client";

import * as React from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { normalizeSpeechVoiceID, normalizeSpeechVoiceName } from "@/features/chat";
import { useSettingsSpeechVoices } from "@/features/settings/hooks/use-settings-speech-voices";
import { SITE_DEFAULT_SPEECH_OPTION } from "@/features/settings/utils/speech-preferences";
import type { SpeechVoice } from "@/shared/api/speech";
import { FISH_VOICE_PRESETS } from "@/shared/lib/fish-voice-presets";

const LANGUAGE_ALIASES = {
  zh: ["Chinese", "Mandarin", "中文", "普通话", "普通話", "汉语", "漢語", "中国語"],
  en: ["English", "英语", "英語", "英文"],
  ja: ["Japanese", "日语", "日語", "日文", "日本語"],
};

type FishVoicePreset = SpeechVoice & (typeof FISH_VOICE_PRESETS)[number];

function normalizeVoiceQuery(value: string) {
  return value.normalize("NFKC").toLowerCase();
}

function getLanguageName(names: Intl.DisplayNames, code: string) {
  try { return names.of(code) ?? code; } catch { return code; }
}

export function SpeechVoicePicker({ accessToken, provider, defaultVoice, voices, value, valueName, disabled, onChange }: {
  accessToken: string;
  provider: string;
  defaultVoice?: string;
  voices?: SpeechVoice[];
  value?: string;
  valueName?: string;
  disabled: boolean;
  onChange: (voice?: string, name?: string) => Promise<boolean>;
}) {
  const t = useTranslations("settings.chatPage.speech");
  const locale = useLocale();
  const languageNames = React.useMemo(() => new Intl.DisplayNames(locale, { type: "language" }), [locale]);
  const languageList = React.useMemo(() => new Intl.ListFormat(locale, { style: "narrow", type: "conjunction" }), [locale]);
  const [open, setOpen] = React.useState(false);
  const [input, setInput] = React.useState("");
  const [lastChoice, setLastChoice] = React.useState<SpeechVoice>();
  const [activeChoice, setActiveChoice] = React.useState<{ query: string; id: string }>();
  const saving = React.useRef(false);
  const query = input.trim();
  const pastedVoice = normalizeSpeechVoiceID(query);
  const { result: current, retry } = useSettingsSpeechVoices(accessToken, provider, query, open && !pastedVoice);

  const selected = value ?? SITE_DEFAULT_SPEECH_OPTION;
  const presets = new Map<string, FishVoicePreset>(provider === "fish-audio" ? FISH_VOICE_PRESETS.map((preset) => [preset.id, {
    ...preset, description: t(`fishVoiceDescriptions.${preset.key}`),
  }]) : []);
  const directory = new Map(current?.voices?.map((voice) => [voice.id, presets.get(voice.id) ?? voice]));
  const listedVoices = new Map(voices?.filter(({ id }) => !presets.has(id)).map((voice) => [
    voice.id, voice.id === "default" ? { ...voice, name: t("voiceVendorDefault") } : voice,
  ]));
  const knownVoice = (id: string) => presets.get(id) ?? directory.get(id) ?? listedVoices.get(id);
  const defaultName = defaultVoice === "default" ? t("voiceVendorDefault") : defaultVoice ? knownVoice(defaultVoice)?.name ?? defaultVoice : undefined;
  const siteDefaultName = defaultName ? t("siteDefaultValue", { value: defaultName }) : t("siteDefault");
  const siteDefault = { id: SITE_DEFAULT_SPEECH_OPTION, name: siteDefaultName };
  const saved = presets.get(selected) ?? directory.get(selected) ?? {
    ...listedVoices.get(selected),
    id: selected,
    name: valueName ?? listedVoices.get(selected)?.name ?? (lastChoice?.id === selected ? lastChoice.name : selected),
  };
  const pinned = new Map<string, SpeechVoice>([
    [siteDefault.id, siteDefault],
    ...presets,
    ...listedVoices,
    ...(value ? [[saved.id, saved] as const] : []),
  ]);
  const normalizedQuery = normalizeVoiceQuery(query);
  const localMatches = [...pinned.values()].filter((voice) => {
    if (!query) return true;
    const preset = presets.get(voice.id);
    const names = preset ? [voice.name, preset.locale, t(`fishVoiceLanguages.${preset.locale}`), ...LANGUAGE_ALIASES[preset.locale]] : [voice.name, voice.id];
    return names.some((name) => normalizeVoiceQuery(name).includes(normalizedQuery));
  });
  const options = pastedVoice
    ? [pinned.get(pastedVoice) ?? { id: pastedVoice, name: pastedVoice }]
    : [...new Map([...localMatches.map((voice) => [voice.id, voice] as const), ...directory]).values()];
  const selectedName = value ? saved.name : siteDefaultName;
  const activeID = activeChoice?.query === query && options.some(({ id }) => id === activeChoice.id)
    ? activeChoice.id : query ? options[0]?.id ?? "" : selected;
  const directoryStatus = pastedVoice ? null : !current ? "voiceSearchLoading"
    : !current.voices ? "voiceSearchFailed" : query && !options.length ? "voiceSearchEmpty" : null;

  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setLastChoice({ id: selected, name: selectedName });
      setInput(""); setActiveChoice(undefined);
    }
  };
  const choose = async (voice: SpeechVoice) => {
    if (disabled || saving.current) return;
    const useDefault = voice.id === SITE_DEFAULT_SPEECH_OPTION;
    const name = normalizeSpeechVoiceID(voice.id) && normalizeSpeechVoiceID(voice.name) !== voice.id ? normalizeSpeechVoiceName(voice.name) : undefined;
    if (voice.id === selected && (!name || name === valueName)) { changeOpen(false); return; }
    saving.current = true;
    try {
      if (await onChange(useDefault ? undefined : voice.id, name)) {
        changeOpen(false);
        setLastChoice({ id: voice.id, name: name ?? voice.id });
      }
    } finally { saving.current = false; }
  };

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-8 w-full min-w-0 justify-between font-normal" disabled={disabled} title={selectedName} aria-label={`${t("voiceTitle")} · ${selectedName}`}>
          <span className="min-w-0 truncate">{selectedName}</span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label={t("voiceTitle")} className="w-[min(22rem,var(--radix-popover-content-available-width))] p-0">
        <Command shouldFilter={false} label={t("voiceTitle")} value={activeID} onValueChange={(id) => setActiveChoice({ query, id })}>
          <CommandInput autoComplete="off" spellCheck={false} aria-label={t("voiceSearch")} placeholder={t("voiceSearch")} value={input} onValueChange={(value) => {
            const next = [...value].slice(0, 80).join("");
            setInput(next);
          }} />
          <CommandList scrollContainerClassName="max-h-[min(18rem,max(4rem,calc(var(--radix-popover-content-available-height)_-_5rem)))]">
            <CommandGroup>
              {options.map((voice) => {
                const preset = presets.get(voice.id);
                const name = pastedVoice === voice.id && voice.name === voice.id ? t("voiceUseID", { id: voice.id }) : voice.name;
                const languages = preset ? t(`fishVoiceLanguages.${preset.locale}`) : languageList.format(voice.languages?.map((code) => getLanguageName(languageNames, code)) ?? []);
                const details = [languages, voice.description].filter(Boolean).join(" · ");
                return (
                  <CommandItem key={voice.id} value={voice.id} aria-current={voice.id === selected || undefined} disabled={disabled} onSelect={() => void choose(voice)}>
                    <Check aria-hidden="true" className={voice.id === selected ? "opacity-100" : "opacity-0"} />
                    <span className="min-w-0">
                      <span className="block truncate" title={name}>{name}</span>
                      {details ? <span className="line-clamp-2 break-words text-xs text-muted-foreground" title={details}>{details}</span> : null}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
          {directoryStatus ? (
            <div className="flex min-h-8 items-center justify-between gap-2 border-t px-3 py-1 text-xs text-muted-foreground">
              <span role="status">{t(directoryStatus)}</span>
              {directoryStatus === "voiceSearchFailed" ? (
                <Button type="button" size="xs" variant="ghost" onClick={retry}>{t("voiceSearchRetry")}</Button>
              ) : null}
            </div>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
