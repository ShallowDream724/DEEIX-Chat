import { authedFetch } from "@/shared/api/authed-client";
import { ApiError, ApiNetworkError } from "@/shared/api/http-client";
import { getSpeechSynthesis, streamSpeechSynthesis, synthesizeSpeech, type SpeechSynthesis, type SpeechSynthesisOptions, type SpeechSynthesisStream } from "@/shared/api/speech";
import { isRecordingActive } from "@/shared/lib/media-activity";
import { normalizeSpeechContent } from "@/features/chat/lib/speech-text";
import { createSpeechPlaybackLifecycle } from "@/features/chat/lib/speech-playback-lifecycle";
import { createReplySpeechStream, createSpeechSegmentQueue, type ReplySpeechStream } from "@/features/chat/lib/reply-speech-stream";
import { splitNormalizedSpeech, type SpeechSegmentLimits } from "@/features/chat/lib/speech-segments";

export type SpeechPlaybackState = { messageID: string; status: "idle" | "loading" | "playing" | "paused" | "error" };
type SpeechPlaybackError = "configurationChanged" | "failed" | "generationInterrupted" | "networkError" | "serviceUnavailable" | "tooLong";
export type SpeechPlaybackOutput = SpeechSynthesisOptions & { model?: string; configurationVersion?: string; sampleRate?: number; maxWeightedCharacters?: number; maxTextBytes?: number; autoReadEnabled?: boolean };
type SpeechPlaybackConfig = { scope: string; user: string; token: string; output?: SpeechPlaybackOutput; refreshOutput: () => Promise<SpeechPlaybackOutput | undefined> };
type SpeechPlaybackSnapshot = SpeechPlaybackOutput & Pick<SpeechPlaybackConfig, "scope" | "user" | "token">;
const idle: SpeechPlaybackState = { messageID: "", status: "idle" };
let state = idle;
const listeners = new Set<() => void>();
type SynthesisEntry = { requestID: string; retry: boolean; pending?: Promise<SpeechSynthesis>; pendingSignal?: AbortSignal; result?: SpeechSynthesis; error?: unknown };
const cache = new Map<string, SynthesisEntry>();
let config: SpeechPlaybackConfig | undefined;
let active: (ReturnType<typeof createSpeechPlaybackLifecycle> & { identity: string; text: string; stream?: ReplySpeechStream; cursor?: number; output?: SpeechPlaybackOutput }) | null = null;
export function subscribeSpeechPlayback(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function getSpeechPlaybackState() { return state; }
export function getServerSpeechPlaybackState() { return idle; }
export function isSpeechPlaybackAvailable() { return Boolean(config?.output); }
function update(next: SpeechPlaybackState) { state = next; for (const listener of listeners) listener(); }
export function configureSpeechPlayback(next: SpeechPlaybackConfig) {
  // A playback awaiting its own refresh can adopt the newly published output.
  const outputInvalidated = outputChanged(config?.output, next.output) &&
    (!active || !next.output || (active.output && outputChanged(active.output, next.output)));
  if (!next.token || config?.scope !== next.scope || config.user !== next.user || outputInvalidated) stopSpeechPlayback();
  if (config?.user !== next.user) cache.clear();
  config = next;
  update({ ...state });
}
export function stopSpeechPlayback() {
  const previous = active; active = null;
  previous?.dispose();
  update(idle);
}
export function normalizeSpeechText(text: string) {
  return normalizeSpeechContent(text);
}
export function stopSpeechPlaybackForMessage(messageID: string) { if (state.messageID === messageID) stopSpeechPlayback(); }
export function reconcileSpeechPlaybackMessage(messageID: string, text: string, disabled = false) {
  if (state.messageID === messageID && active && (disabled || !active.stream && active.text !== normalizeSpeechText(text))) stopSpeechPlayback();
}
export function splitSpeechText(text: string, limits: SpeechSegmentLimits = {}) {
  return splitNormalizedSpeech(normalizeSpeechText(text), limits);
}
function controlsKey(output: SpeechPlaybackOutput) { return JSON.stringify([output.provider, output.model, output.configurationVersion, "wav", output.voice, output.speed, output.style]); }
function outputChanged(previous: SpeechPlaybackOutput | undefined, next: SpeechPlaybackOutput | undefined) {
  return previous !== next && (!previous || !next || controlsKey(previous) !== controlsKey(next) ||
    previous.sampleRate !== next.sampleRate || previous.maxWeightedCharacters !== next.maxWeightedCharacters || previous.maxTextBytes !== next.maxTextBytes);
}
function synthesisKey(text: string, snapshot: SpeechPlaybackSnapshot) { return JSON.stringify([snapshot.scope, snapshot.user, controlsKey(snapshot), text]); }
function rememberSynthesis(text: string, snapshot: SpeechPlaybackSnapshot, result: SpeechSynthesis) {
  const entry = cache.get(synthesisKey(text, snapshot));
  if (entry?.result?.id === result.id) entry.result = result;
}
class UncertainSynthesisError extends Error {
  constructor() { super("synthesisUncertain"); }
}
function assertSynthesisAvailable(result: SpeechSynthesis | undefined): asserts result is SpeechSynthesis {
  if (result?.status === "uncertain") throw new UncertainSynthesisError();
  if (!result || ["failed", "cancelled", "expired"].includes(result.status)) throw new Error("synthesisFailed");
}
async function synthesis(text: string, snapshot: SpeechPlaybackSnapshot, manual: boolean, signal: AbortSignal, reconcileTransport = false): Promise<SpeechSynthesisStream> {
  if (signal.aborted) throw abortError();
  const key = synthesisKey(text, snapshot);
  let entry = cache.get(key);
  const terminalStatus = entry?.result?.status ?? (entry?.error instanceof ApiError && entry.error.errorCode === "speech.uncertain" ? "uncertain" : undefined);
  if (entry && manual && ["expired", "cancelled", "failed", "uncertain"].includes(terminalStatus ?? "")) {
    // An explicit retry creates a new paid attempt; expiry is a fresh synthesis, not a retry of uncertainty.
    entry = undefined;
  }
  if (!entry) {
    entry = { requestID: crypto.randomUUID(), retry: terminalStatus === "uncertain" || terminalStatus === "cancelled" || terminalStatus === "failed" };
    cache.set(key, entry);
    if (cache.size > 64) cache.delete(cache.keys().next().value ?? "");
  }
  if (entry.pendingSignal?.aborted) {
    // Stop aborts transport, not the accepted backend job. Settle the old read
    // before reconciling that same request ID on a new playback.
    await entry.pending?.catch(() => {});
    if (signal.aborted) throw abortError();
  }
  if (entry.error && !manual && (!reconcileTransport || entry.retry || !isTransientTransportError(entry.error))) throw entry.error;
  let audio: Response | undefined;
  if (!entry.result && !entry.pending) {
    const attempt = entry;
    // A transport failure keeps its request identity. A later manual click safely reconciles that same attempt.
    const { provider, voice, speed, style, configurationVersion } = snapshot;
    const controls = { provider, voice, speed, style, configurationVersion };
    const request = reconcileTransport || attempt.error
      ? synthesizeSpeech(snapshot.token, text, controls, attempt.requestID, attempt.retry, signal)
      : streamSpeechSynthesis(snapshot.token, text, controls, attempt.requestID, attempt.retry, signal).then((opened) => {
        if (signal.aborted) { void opened.audio?.body?.cancel().catch(() => {}); throw abortError(); }
        audio = opened.audio;
        return opened.result;
      });
    attempt.pendingSignal = signal;
    attempt.pending = abortable(request, signal).then((result) => {
      attempt.pending = undefined; attempt.pendingSignal = undefined; attempt.error = undefined; attempt.result = result; return result;
    }, (error: unknown) => { attempt.pending = undefined; attempt.pendingSignal = undefined; attempt.error = signal.aborted ? undefined : error; throw error; });
  }
  let result = entry.result ?? await abortable(entry.pending ?? Promise.reject(new Error("synthesisFailed")), signal);
  if (signal.aborted) throw abortError();
  assertSynthesisAvailable(result);
  if (!result.media_url) {
    result = await abortable(getSpeechSynthesis(snapshot.token, result.id, signal), signal);
    rememberSynthesis(text, snapshot, result);
    assertSynthesisAvailable(result);
    if (!result.media_url) throw new Error("synthesisFailed");
  }
  return { result, audio };
}
function abortError() { return new DOMException("Aborted", "AbortError"); }
function isTransientTransportError(error: unknown) {
  return error instanceof Error && (error.name === "ApiNetworkError" || error.name === "TypeError" || error.name === "SyntaxError" ||
    ("status" in error && (error.status === 408 || error.status === 502 || error.status === 503 || error.status === 504)));
}
function playbackErrorReason(error: unknown): SpeechPlaybackError {
  if (error instanceof UncertainSynthesisError) return "generationInterrupted";
  if (error instanceof ApiNetworkError) return "networkError";
  if (error instanceof ApiError) {
    switch (error.errorCode) {
      case "speech.uncertain": return "generationInterrupted";
      case "speech.unavailable": return "serviceUnavailable";
      case "speech.tts_configuration_changed": return "configurationChanged";
    }
  }
  return "failed";
}
function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = () => { signal.removeEventListener("abort", aborted); reject(abortError()); };
    signal.addEventListener("abort", aborted, { once: true });
    pending.then((value) => { signal.removeEventListener("abort", aborted); resolve(value); }, (error: unknown) => { signal.removeEventListener("abort", aborted); reject(error); });
    if (signal.aborted) aborted();
  });
}
type WavPosition = { frames: number; sampleRate: number; dataOffset: number };
const WAV_READ_BYTES = 32 * 1024;
const WAV_MAX_HEADER_BYTES = 64 * 1024;
const AUDIO_MAX_SAMPLE_RATE = 48000;
const AUDIO_PREBUFFER_SECONDS = 1.2;
const AUDIO_QUEUE_AHEAD_SECONDS = 0.6;
const AUDIO_START_LEAD_SECONDS = 0.025;

function createPlaybackContext(rate = 24000) {
  // At the PCM rate, adjacent sources share a sample grid. The browser then
  // converts the continuous mix to the device rate once, across all boundaries.
  const sampleRate = Number.isInteger(rate) && rate >= 8000 && rate <= AUDIO_MAX_SAMPLE_RATE ? rate : 24000;
  try { return new AudioContext({ sampleRate }); }
  catch (error) {
    if (!(error instanceof DOMException && error.name === "NotSupportedError")) throw error;
    return new AudioContext();
  }
}

async function readAudioChunk(reader: ReadableStreamDefaultReader<Uint8Array>, signal: AbortSignal, timeout: boolean) {
  const read = reader.read();
  if (!timeout) return abortable(read, signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), 25000); });
    return await abortable(Promise.race([read, deadline]), signal);
  } finally { clearTimeout(timer); }
}

async function readWav(response: Response, playback: NonNullable<typeof active>, scope: string, allowRecovery: boolean, position?: WavPosition) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("audioUnavailable");
  const maxPendingBytes = Math.max(WAV_MAX_HEADER_BYTES, Math.ceil(AUDIO_MAX_SAMPLE_RATE * AUDIO_PREBUFFER_SECONDS) * 2);
  const pending = new Uint8Array(maxPendingBytes + WAV_READ_BYTES);
  let pendingBytes = 0;
  let dataOffset = 0;
  let dataBytes = 0;
  let sampleRate = 24000;
  let cursor = playback.cursor;
  let frames = 0;
  let byteCount = 0;
  let interrupted = false;
  let formatValid = false;
  let incoming: Uint8Array | undefined;
  let incomingOffset = 0;
  let done = false;
  const ensureActive = () => { if (active !== playback || config?.scope !== scope || playback.controller.signal.aborted || isRecordingActive()) throw abortError(); };
  const wait = async () => {
    ensureActive();
    await playback.waitUntilRunning();
    ensureActive();
    while (cursor !== undefined && cursor - playback.context.currentTime > AUDIO_QUEUE_AHEAD_SECONDS) {
      await playback.waitForClock(50);
      await playback.waitUntilRunning();
      ensureActive();
    }
  };
  try {
    playback.ownReader(reader);
    while (true) {
      await wait();
      // Fetch chunks are transport-dependent: a proxy or buffered response can
      // deliver megabytes at once. Bound our parsing/copying, not its chunk size.
      if (!incoming || incomingOffset >= incoming.length) {
        const next = await readAudioChunk(reader, playback.controller.signal, allowRecovery).catch((error: unknown) => {
          if (allowRecovery && isTransientTransportError(error)) return undefined;
          throw error;
        });
        interrupted = !next;
        incoming = next?.value;
        byteCount += incoming?.length ?? 0;
        incomingOffset = 0;
        done = !next || next.done;
      }
      ensureActive();
      const value = incoming?.subarray(incomingOffset, incomingOffset + WAV_READ_BYTES);
      incomingOffset += value?.length ?? 0;
      if (value?.length) {
        pending.set(value, pendingBytes);
        pendingBytes += value.length;
      }
      if (!dataOffset) {
        if (pendingBytes < 12) { if (done) break; continue; }
        const tag = (offset: number) => String.fromCharCode(...pending.subarray(offset, offset + 4));
        if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("invalidAudio");
        let offset = 12;
        const view = new DataView(pending.buffer, 0, pendingBytes);
        while (offset + 8 <= pendingBytes) {
          const size = view.getUint32(offset + 4, true);
          const kind = tag(offset);
          if (kind === "data") {
            if (!formatValid) throw new Error("invalidAudio");
            dataOffset = offset + 8;
            if (position && (position.sampleRate !== sampleRate || position.dataOffset !== dataOffset)) throw new Error("audioChanged");
            if (dataOffset > WAV_MAX_HEADER_BYTES) throw new Error("invalidAudio");
            pending.copyWithin(0, dataOffset, pendingBytes);
            pendingBytes -= dataOffset;
            dataBytes = size;
            break;
          }
          if (offset + 8 + size > pendingBytes) break;
          if (kind === "fmt " && size >= 16) {
            formatValid = view.getUint16(offset + 8, true) === 1 && view.getUint16(offset + 10, true) === 1 && view.getUint16(offset + 22, true) === 16;
            sampleRate = view.getUint32(offset + 12, true);
            if (sampleRate < 8000 || sampleRate > AUDIO_MAX_SAMPLE_RATE) throw new Error("invalidAudio");
          }
          offset += 8 + size + (size % 2);
        }
        if (!dataOffset) { if (pendingBytes > WAV_MAX_HEADER_BYTES) throw new Error("invalidAudio"); if (done) break; continue; }
      }
      const skip = Math.min(Math.floor(pendingBytes / 2), Math.max(0, (position?.frames ?? 0) - frames));
      let offset = skip * 2;
      frames += skip;
      while (offset + 1 < pendingBytes) {
        await wait();
        if (cursor === undefined || cursor <= playback.context.currentTime) {
          // Keep a little speech in hand before starting or after the queue has run dry.
          const available = pendingBytes - offset;
          const hasTail = done || dataBytes > 0 && frames * 2 + available >= dataBytes;
          if (!hasTail && available < Math.ceil(sampleRate * AUDIO_PREBUFFER_SECONDS) * 2) break;
          cursor = playback.context.currentTime + AUDIO_START_LEAD_SECONDS;
        }
        const count = Math.min(4800, Math.floor(sampleRate * 0.2), Math.floor((pendingBytes - offset) / 2));
        frames += count;
        if (frames > sampleRate * 1800) throw new Error("audioTooLong");
        const buffer = playback.context.createBuffer(1, count, sampleRate);
        const channel = buffer.getChannelData(0);
        const view = new DataView(pending.buffer, pending.byteOffset + offset, count * 2);
        for (let i = 0; i < count; i++) channel[i] = view.getInt16(i * 2, true) / 32768;
        const source = playback.context.createBufferSource(); source.buffer = buffer;
        source.connect(playback.context.destination);
        // Analysis taps the exact scheduled playback rather than the download rate.
        source.connect(playback.analyzer);
        playback.ownSource(source);
        source.start(cursor);
        cursor += buffer.duration;
        playback.cursor = cursor;
        playback.markPlaying();
        offset += count * 2;
      }
      if (offset > 0) {
        pending.copyWithin(0, offset, pendingBytes);
        pendingBytes -= offset;
      }
      if (done) break;
    }
    ensureActive();
    const incomplete = interrupted || !dataOffset || frames === 0 || pendingBytes !== 0 || frames < (position?.frames ?? 0);
    return { position: dataOffset && frames >= (position?.frames ?? 0) ? { frames, sampleRate, dataOffset } : position, byteCount, incomplete };
  } finally { playback.releaseReader(reader); void reader.cancel().catch(() => {}); try { reader.releaseLock(); } catch {} }
}
export async function playSpeech(messageID: string, text: string, onError: (reason: SpeechPlaybackError) => void, options: { manual?: boolean; autoRead?: boolean; stream?: ReplySpeechStream } = {}) {
  const start = config;
  if (!start?.output || !start.token || isRecordingActive()) return;
  const normalized = options.stream ? "" : normalizeSpeechText(text);
  const identity = JSON.stringify([start.scope, start.user, messageID, options.stream ? null : normalized]);
  if (active && state.messageID === messageID && active.stream && options.autoRead) return;
  if (active && (active.identity === identity || active.stream && state.messageID === messageID)) {
    if (options.autoRead) return;
    if (state.status === "loading") return;
    if (state.status === "playing") { await active.pause(); return; }
    if (state.status === "paused") { await active.resume(true); return; }
  }
  stopSpeechPlayback();
  if (!normalized && !options.stream) return;
  const context = createPlaybackContext(start.output.sampleRate);
  const playback: NonNullable<typeof active> = {
    ...createSpeechPlaybackLifecycle(context, messageID, (status) => { if (active === playback && state.status !== status) update({ messageID, status }); }, () => { if (active === playback) stopSpeechPlayback(); }),
    identity, text: normalized, stream: options.stream,
  };
  active = playback;
  update({ messageID, status: "loading" });
  try {
    await playback.resume(true);
    const signal = playback.controller.signal;
    if (signal.aborted) throw abortError();
    const output = await abortable(start.refreshOutput(), signal);
    if (active !== playback || isRecordingActive()) throw abortError();
    if (!output || (options.autoRead && !output.autoReadEnabled)) { stopSpeechPlayback(); return; }
    playback.output = output;
    const snapshot = { ...output, scope: start.scope, user: start.user, token: config?.token ?? start.token };
    const source = options.stream ?? createReplySpeechStream(messageID);
    if (!options.stream) source.finish(text);
    const queue = createSpeechSegmentQueue(source, output, signal, stopSpeechPlayback, Boolean(options.autoRead) || !source.snapshot.done);
    let recoveries = options.autoRead ? 2 : 0;
    const ensureActive = () => { if (active !== playback || config?.scope !== snapshot.scope || signal.aborted || isRecordingActive()) throw abortError(); };
    const recover = async () => {
      if (!recoveries) return false;
      recoveries--;
      await playback.waitUntilRunning();
      await playback.waitForClock(250);
      await playback.waitUntilRunning();
      ensureActive();
      return true;
    };
    const retryableRead = async <T>(read: () => Promise<T>): Promise<T> => {
      try { return await read(); }
      catch (error) {
        if (!isTransientTransportError(error) || !await recover()) throw error;
        return read();
      }
    };
    const drain = async () => {
      while (playback.cursor !== undefined && playback.cursor > playback.context.currentTime) {
        await playback.waitUntilRunning();
        await playback.waitForClock(50);
      }
      ensureActive();
    };
    const submit = (part: string) => {
      snapshot.token = config?.token ?? snapshot.token;
      return synthesis(part, snapshot, Boolean(options.manual), signal);
    };
    let index = 0;
    let canPrefetch = false;
    let ahead: { part: string; result: Promise<SpeechSynthesisStream> } | undefined;
    // Rejection is consumed when this part reaches the head; cancellation can
    // dispose the entire queue before either response is used.
    const prefetch = () => {
      const part = queue.peek();
      if (!part || !canPrefetch || ahead || signal.aborted || state.status === "paused") return;
      const result = submit(part);
      void result.catch(() => {});
      ahead = { part, result };
    };
    queue.onAvailable(prefetch);
    for (let textPart = await queue.next(); textPart !== undefined; textPart = await queue.next(), index++) {
      await playback.waitUntilRunning();
      ensureActive();
      const submitted = ahead?.part === textPart ? ahead.result : submit(textPart);
      ahead = undefined;
      canPrefetch = index === 0;
      prefetch();
      let opened: SpeechSynthesisStream;
      try { opened = await submitted; }
      catch (error) {
        if (!index || !isTransientTransportError(error) || !await recover()) throw error;
        // Reconcile only this segment's original request ID after a confirmed preceding segment.
        opened = await synthesis(textPart, snapshot, false, signal, true);
      }
      canPrefetch = true;
      prefetch();
      let { result, audio } = opened;
      let position: WavPosition | undefined;
      let replacedExpired = false;
      while (true) {
        ensureActive();
        let response: Response;
        try {
          response = audio ?? await retryableRead(() => abortable(authedFetch(new URL(result.media_url, window.location.origin).pathname, { accessToken: snapshot.token, signal }).then((response) => {
            if (active !== playback || signal.aborted || isRecordingActive()) { void response.body?.cancel().catch(() => {}); throw abortError(); }
            return response;
          }), signal));
        } catch (error) {
          if (error instanceof ApiError && error.errorCode === "speech.uncertain") {
            // The media endpoint has confirmed that this attempt can no longer stream.
            rememberSynthesis(textPart, snapshot, { ...result, status: "uncertain" });
            throw error;
          }
          if (!(error instanceof Error && "status" in error && error.status === 410)) throw error;
          rememberSynthesis(textPart, snapshot, { ...result, status: "expired" });
          if (!options.manual || replacedExpired || position) throw error;
          replacedExpired = true;
          ensureActive();
          ({ result, audio } = await synthesis(textPart, snapshot, true, signal));
          continue;
        }
        audio = undefined;
        const wav = await readWav(response, playback, snapshot.scope, Boolean(options.autoRead), position);
        await playback.waitUntilRunning();
        ensureActive();
        const settled = await retryableRead(() => abortable(getSpeechSynthesis(snapshot.token, result.id, signal), signal));
        ensureActive();
        if (settled.id && settled.id !== result.id) throw new Error("audioChanged");
        const confirmed = { ...result, ...settled };
        rememberSynthesis(textPart, snapshot, confirmed);
        if (confirmed.status === "uncertain") throw new UncertainSynthesisError();
        const expected = confirmed.audio_bytes;
        const finished = settled.status === "complete" || (result.status === "complete" && settled.status === "expired");
        // A proxy can end the HTTP stream cleanly before the completed WAV is delivered.
        if (finished && !wav.incomplete && (!expected || wav.byteCount === expected)) break;
        // Commit scheduled frames on the clock before reconnecting at this position.
        await drain();
        if ((settled.status !== "complete" && settled.status !== "pending") || (expected && wav.byteCount > expected) || !await recover()) throw new Error("incompleteAudio");
        result = confirmed;
        position = wav.position;
      }
      canPrefetch = false;
    }
    queue.dispose();
    await drain();
    if (active === playback) stopSpeechPlayback();
  } catch (error) {
    if (active === playback) {
      stopSpeechPlayback(); update({ messageID, status: "error" });
      if (!(error instanceof DOMException && error.name === "AbortError")) onError(error instanceof Error && error.message === "tooLong" ? "tooLong" : playbackErrorReason(error));
    }
  } finally { playback.dispose(); }
}
