import type { Speech } from "@deeix/api-contract";
import { authedFetch, authedRequest } from "@/shared/api/authed-client";
import { resolveApiBaseURL } from "@/shared/api/http-client";

type ServerCapabilities = Speech.CapabilitiesList.ResponseBody["data"];
type SelectedSettings = "selected_input_provider" | "selected_tts_provider" | "max_recording_duration_ms";
// Before the first capabilities response the server-selected settings are unknown.
export type SpeechCapabilities = Omit<ServerCapabilities, SelectedSettings> & Partial<Pick<ServerCapabilities, SelectedSettings>>;
export type SpeechASRCapability = SpeechCapabilities["asr"][number];
export type SpeechTTSCapability = SpeechCapabilities["tts"][number];
type VoiceList = Speech.TtsVoicesList.ResponseBody["data"];
export type SpeechVoice = VoiceList["voices"][number];
export type SpeechTranscript = { session_id: string; sequence: number; text: string; final: boolean; duration_ms?: number };
export type SpeechSession = { id: string; ws_url?: string; provider?: string; session_token?: string; max_duration_ms: number; max_bytes: number };
export type SpeechSynthesis = Speech.GetSpeech.ResponseBody["data"];
export type SpeechSynthesisOptions = { provider: string; voice?: string; speed?: string; style?: string };
type SynthesisControls = SpeechSynthesisOptions & { configurationVersion?: string };
export type SpeechSynthesisStream = { result: SpeechSynthesis; audio?: Response };

export function getSpeechCapabilities(accessToken: string, signal?: AbortSignal) {
  return authedRequest<ServerCapabilities>("/api/v1/speech/capabilities", { accessToken, signal });
}
export function searchSpeechVoices(accessToken: string, provider: string, query: string, signal: AbortSignal) {
  const params = new URLSearchParams({ provider });
  if (query) params.set("q", query);
  return authedRequest<VoiceList>(`/api/v1/speech/tts/voices?${params}`, { accessToken, signal });
}
export function transcribeSpeech(accessToken: string, provider: string, draftID: string, requestID: string, audio: Blob, signal: AbortSignal, session?: SpeechSession) {
  const body = new FormData();
  body.set("file", audio, "speech.wav");
  body.set("provider", provider);
  body.set("draft_id", draftID);
  body.set("request_id", requestID);
  if (session) { body.set("session_id", session.id); if (session.session_token) body.set("session_token", session.session_token); }
  return authedRequest<SpeechTranscript>("/api/v1/speech/asr/transcriptions", { accessToken, method: "POST", body, signal });
}
export function createSpeechSession(accessToken: string, provider: string, draftID: string, signal: AbortSignal, format: "opus" | "wav" = "opus") {
  return authedRequest<SpeechSession>("/api/v1/speech/asr/sessions", { accessToken, method: "POST", body: { provider, draft_id: draftID, format, sample_rate: 16000, ready_after_provider: format === "opus" || undefined }, signal });
}
export function cancelSpeechSession(accessToken: string, id: string) {
  return authedRequest<unknown>(`/api/v1/speech/asr/sessions/${encodeURIComponent(id)}`, { accessToken, method: "DELETE", keepalive: true }, false);
}
function speechSynthesisBody(text: string, { provider, voice, speed, style, configurationVersion }: SynthesisControls, requestID: string, retry: boolean) {
  return { provider, voice, speed, style, configuration_version: configurationVersion, text, format: "wav", request_id: requestID, retry };
}

export function synthesizeSpeech(accessToken: string, text: string, controls: SynthesisControls, requestID: string, retry = false, signal?: AbortSignal) {
  return authedRequest<SpeechSynthesis>("/api/v1/speech/tts", { accessToken, method: "POST", body: speechSynthesisBody(text, controls, requestID, retry), signal });
}

export async function streamSpeechSynthesis(accessToken: string, text: string, controls: SynthesisControls, requestID: string, retry: boolean, signal: AbortSignal): Promise<SpeechSynthesisStream> {
  const response = await authedFetch("/api/v1/speech/tts", {
    accessToken, method: "POST", headers: { "Content-Type": "application/json", Accept: "audio/wav" },
    body: JSON.stringify(speechSynthesisBody(text, controls, requestID, retry)), signal,
  });
  if (response.headers.get("Content-Type")?.startsWith("audio/wav")) {
    const id = response.headers.get("X-Speech-Synthesis-ID");
    if (!id) { void response.body?.cancel().catch(() => {}); throw new Error("synthesisFailed"); }
    return { result: { id, status: "pending", media_url: `/api/v1/speech/tts/${encodeURIComponent(id)}/audio`, cache_hit: false }, audio: response };
  }
  // Type assertion: the successful JSON alternative of the WAV response uses the generated POST contract.
  const { data } = await response.json() as Speech.PostSpeech.ResponseBody;
  return { result: data };
}
export function getSpeechSynthesis(accessToken: string, id: string, signal?: AbortSignal) {
  return authedRequest<SpeechSynthesis>(`/api/v1/speech/tts/${encodeURIComponent(id)}`, { accessToken, signal });
}
export function speechResourceURL(path: string) {
  return new URL(path, `${resolveApiBaseURL() || window.location.origin}/`).href;
}
