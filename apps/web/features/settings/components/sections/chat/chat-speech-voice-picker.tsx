"use client";

import * as React from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { normalizeSpeechVoiceID, normalizeSpeechVoiceName } from "@/features/chat";
import { useSettingsSpeechVoices } from "@/features/settings/hooks/use-settings-speech-voices";
import { SITE_DEFAULT_SPEECH_OPTION } from "@/features/settings/utils/speech-preferences";
import type { SpeechVoice } from "@/shared/api/speech";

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
  const [open, setOpen] = React.useState(false);
  const [input, setInput] = React.useState("");
  const [lastChoice, setLastChoice] = React.useState<SpeechVoice>();
  const [activeChoice, setActiveChoice] = React.useState<{ query: string; id: string }>();
  const saving = React.useRef(false);
  const query = input.trim();
  const pastedVoice = normalizeSpeechVoiceID(query);
  const { result: current, retry } = useSettingsSpeechVoices(accessToken, provider, query, open && !pastedVoice);
  React.useEffect(() => {
    if (query && current?.voices) setActiveChoice(undefined);
  }, [query, current]);

  const selected = value ?? SITE_DEFAULT_SPEECH_OPTION;
  const directory = new Map(current?.voices?.map((voice) => [voice.id, voice]));
  const listedVoices = (voices ?? []).map((voice) => voice.id === "default" ? { ...voice, name: t("voiceVendorDefault") } : voice);
  const defaultName = defaultVoice === "default" ? t("voiceVendorDefault") : defaultVoice ? (directory.get(defaultVoice)?.name ?? listedVoices.find(({ id }) => id === defaultVoice)?.name ?? defaultVoice) : undefined;
  const siteDefaultName = defaultName ? t("siteDefaultValue", { value: defaultName }) : t("siteDefault");
  const listedSelection = listedVoices.find(({ id }) => id === selected);
  const saved = directory.get(selected) ?? { id: selected, name: valueName ?? listedSelection?.name ?? (lastChoice?.id === selected ? lastChoice.name : selected) };
  const pinned = [{ id: SITE_DEFAULT_SPEECH_OPTION, name: siteDefaultName }, ...listedVoices.filter(({ id }) => !directory.has(id)).map((voice) => voice.id === selected ? saved : voice)];
  if (value && !pinned.some(({ id }) => id === selected) && !directory.has(selected)) pinned.push(saved);
  const options = query ? [...directory.values(), ...pinned] : [...pinned, ...directory.values()];
  const selectedName = value ? saved.name : siteDefaultName;
  const activeID = activeChoice?.query === query ? activeChoice.id : pastedVoice ?? (query ? options[0].id : selected);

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
          <CommandList scrollContainerClassName="max-h-[min(14rem,max(4rem,calc(var(--radix-popover-content-available-height)_-_5rem)))]">
            <CommandGroup>
              {pastedVoice ? (
                <CommandItem value={pastedVoice} aria-current={pastedVoice === selected || undefined} disabled={disabled} onSelect={() => void choose({ id: pastedVoice, name: pastedVoice })}>
                  <Check className={pastedVoice === selected ? "opacity-100" : "opacity-0"} />
                  <span className="min-w-0 truncate">{t("voiceUseID", { id: pastedVoice })}</span>
                </CommandItem>
              ) : null}
              {options.filter((voice) => voice.id !== pastedVoice).map((voice) => (
                <CommandItem key={voice.id} value={voice.id} aria-current={voice.id === selected || undefined} disabled={disabled} onSelect={() => void choose(voice)}>
                  <Check className={voice.id === selected ? "opacity-100" : "opacity-0"} />
                  <span className="min-w-0 truncate" title={voice.name}>{voice.name}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
          {pastedVoice || current?.voices?.length ? null : (
            <div className="flex min-h-8 items-center justify-between gap-2 border-t px-3 py-1 text-xs text-muted-foreground">
              <span role="status">{!current ? t("voiceSearchLoading") : current.voices ? t("voiceSearchEmpty") : t("voiceSearchFailed")}</span>
              {current && !current.voices ? (
                <Button type="button" size="xs" variant="ghost" onClick={retry}>{t("voiceSearchRetry")}</Button>
              ) : null}
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  );
}
