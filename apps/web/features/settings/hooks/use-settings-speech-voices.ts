"use client";

import * as React from "react";
import { searchSpeechVoices, type SpeechVoice } from "@/shared/api/speech";

export function useSettingsSpeechVoices(accessToken: string, provider: string, query: string, enabled: boolean) {
  const [attempt, setAttempt] = React.useState(0);
  const [result, setResult] = React.useState<{ query: string; voices?: SpeechVoice[] }>();
  React.useEffect(() => {
    setResult(undefined);
    if (!enabled || !accessToken) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void searchSpeechVoices(accessToken, provider, query, controller.signal).then(({ voices }) => {
        if (!controller.signal.aborted) setResult({ query, voices });
      }, () => {
        if (!controller.signal.aborted) setResult({ query });
      });
    }, query ? 300 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, accessToken, provider, query, attempt]);
  return {
    result: enabled && result?.query === query ? result : undefined,
    retry: () => setAttempt((previous) => previous + 1),
  };
}
