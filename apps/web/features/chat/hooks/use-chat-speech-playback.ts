"use client";
import * as React from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { useUserSettings } from "@/entities/user-settings";
import { configureSpeechPlayback, playSpeech, stopSpeechPlayback, type SpeechPlaybackOutput } from "@/features/chat/lib/speech-playback";
import { getSelectedSpeechTTSCapability, isSpeechAutoReadEnabled, resolveSpeechPreferences } from "@/features/chat/lib/speech-preferences";
import { subscribeLiveReplySpeech, subscribeResponseCompletion } from "@/features/chat/lib/response-completion";
import type { ReplySpeechStream } from "@/features/chat/lib/reply-speech-stream";
import type { SpeechCapabilities } from "@/shared/api/speech";
import { useOptionalAuthSession } from "@/shared/auth/auth-session-context";
import { refreshSpeechCapabilities, useSpeechCapabilities } from "@/shared/hooks/use-speech-capabilities";

function resolveSpeechPlaybackOutput(capabilities: SpeechCapabilities, settings: Readonly<Record<string, string | undefined>>): SpeechPlaybackOutput | undefined {
  const capability = getSelectedSpeechTTSCapability(capabilities);
  if (!capability) return undefined;
  return {
    ...resolveSpeechPreferences(capability, settings),
    model: capability.model,
    configurationVersion: capability.configuration_version,
    sampleRate: capability.sample_rate,
    maxWeightedCharacters: capability.max_weighted_characters,
    maxTextBytes: capability.max_text_bytes,
  };
}

export function useChatSpeechPlayback(conversationID: string | null, draftScope: string) {
  const auth = useOptionalAuthSession();
  const { settings, loaded } = useUserSettings();
  const capabilities = useSpeechCapabilities();
  const t = useTranslations("chat.speech");
  const scope = conversationID ?? draftScope;
  const { provider, voice, speed, style, model, configurationVersion, sampleRate, maxWeightedCharacters, maxTextBytes } = resolveSpeechPlaybackOutput(capabilities, settings) ?? {};
  const user = String(auth?.user?.publicID ?? auth?.user?.id ?? auth?.accessToken ?? "");
  const token = auth?.accessToken ?? "";
  const capabilitiesUser = auth?.user?.publicID || token;
  const autoReadEnabled = loaded && isSpeechAutoReadEnabled(capabilities, settings["chat.auto_read_replies"]);
  const latest = React.useRef({ conversationID, settings, scope, t, autoReadEnabled, loaded });
  latest.current = { conversationID, settings, scope, t, autoReadEnabled, loaded };
  const refreshOutput = React.useCallback(async () => {
    const fresh = await refreshSpeechCapabilities(token, capabilitiesUser);
    const { settings, loaded } = latest.current;
    const output = resolveSpeechPlaybackOutput(fresh, settings);
    return output && { ...output, autoReadEnabled: loaded && isSpeechAutoReadEnabled(fresh, settings["chat.auto_read_replies"]) };
  }, [token, capabilitiesUser]);
  React.useLayoutEffect(() => {
    const output = provider ? { provider, voice, speed, style, model, configurationVersion, sampleRate, maxWeightedCharacters, maxTextBytes } : undefined;
    configureSpeechPlayback({ scope, user, token, output, refreshOutput });
  }, [scope, user, token, provider, voice, speed, style, model, configurationVersion, sampleRate, maxWeightedCharacters, maxTextBytes, refreshOutput]);
  React.useEffect(() => {
    const attempted = new WeakSet<ReplySpeechStream>();
    function read(conversationID: string, messageID: string, content: string, stream?: ReplySpeechStream) {
      const value = latest.current;
      if (!value.autoReadEnabled || conversationID !== (value.conversationID ?? value.scope) || document.hidden) return;
      if (stream && (attempted.has(stream) || !stream.hasText)) return;
      if (stream) attempted.add(stream);
      void playSpeech(messageID, content, (reason) => toast.error(value.t(reason)), { autoRead: true, stream });
    }
    const stopLive = subscribeLiveReplySpeech((id, stream) => read(id, stream.id, "", stream));
    const stopCompleted = subscribeResponseCompletion((event) => read(event.conversationID, event.speechStream?.id ?? event.messageID, event.content, event.speechStream));
    return () => { stopLive(); stopCompleted(); };
  }, []);
  React.useEffect(() => () => stopSpeechPlayback(), []);
}
