import type { Capability, SpeechCapabilities, TTSInput, TTSResult } from '@deeix/api-contract';
import { createAudioPlayer, createAudioPlaylist, setAudioModeAsync, type AudioSource } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { createReplySpeechStream, createSpeechSegmentQueue, findReplySpeechStream } from '../../../../web/features/chat/lib/reply-speech-stream';
import type { MobileSession } from '../../session/types';
import { readData, ServiceError } from '../../session/host';
import { useNativeUserSettings } from '../../settings/api';
import type { ChatMessage } from '../runtime/types';
import { cacheResponse, clearCacheFile } from './cache-file';
import { requestData, resolveHttpURL } from './chat-web-api';
import { isReplyAudioTruncated, replyAudioResumeStart } from './reply-audio-resume';

type Preferences = Record<string, string | undefined>;
type Run = { id: string; controller: AbortController };
type Attempt = { requestID: string; retry: boolean; result?: TTSResult; terminalStatus?: 'uncertain' | 'expired' };
type AudioFile = Awaited<ReturnType<typeof cacheResponse>>;

function playSystem(text: string, locale: string | undefined, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) { resolve(); return; }
    const finish = () => { signal.removeEventListener('abort', abort); resolve(); };
    const abort = () => { void Speech.stop(); finish(); };
    signal.addEventListener('abort', abort, { once: true });
    Speech.speak(text, { language: locale, onDone: finish, onStopped: finish,
      onError: (error) => { signal.removeEventListener('abort', abort); reject(error); } });
  });
}

async function playRemote(source: AudioSource, signal: AbortSignal, onProgress: (time: number) => void, startAt = 0) {
  if (signal.aborted) return;
  const player = createAudioPlayer(source, { updateInterval: 150, preferredForwardBufferDuration: 1 });
  try {
    return await new Promise<number | undefined>((resolve, reject) => {
      let loadTimeout: ReturnType<typeof setTimeout> | undefined;
      let finished = false;
      const subscription = player.addListener('playbackStatusUpdate', (status) => {
        onProgress(status.currentTime);
        if (status.error) { finish(new Error('无法播放语音')); return; }
        if (status.isLoaded) { clearTimeout(loadTimeout); loadTimeout = undefined; }
        // Expo takes a fresh Media3 position snapshot when STATE_ENDED fires.
        if (status.didJustFinish) finish(undefined, status.currentTime);
      });
      const finish = (failure?: Error, position?: number) => {
        if (finished) return;
        finished = true;
        clearTimeout(loadTimeout);
        signal.removeEventListener('abort', abort);
        subscription.remove();
        if (failure) reject(failure); else resolve(position);
      };
      const abort = () => finish();
      signal.addEventListener('abort', abort, { once: true });
      loadTimeout = setTimeout(() => finish(new Error('无法载入语音')), 15_000);
      void (async () => {
        if (startAt > 0) await player.seekTo(startAt);
        if (!finished) player.play();
      })().catch(() => finish(new Error('无法播放语音')));
    });
  } finally {
    player.remove();
  }
}

function createReplyPlaylist() {
  const playlist = createAudioPlaylist({ updateInterval: 150 });
  const tracks = new Map<number, { file: AudioFile; finish: () => void }>();
  let drained = true;
  let rejectPlayback!: (error: Error) => void;
  const failure = new Promise<never>((_, reject) => { rejectPlayback = reject; });
  const finish = (index: number) => {
    const track = tracks.get(index);
    if (!track) return;
    clearCacheFile(track.file);
    track.finish();
    tracks.delete(index);
  };
  const changed = playlist.addListener('trackChanged', ({ previousIndex, currentIndex }) => {
    if (currentIndex > previousIndex) finish(previousIndex);
  });
  const status = playlist.addListener('playlistStatusUpdate', (state) => {
    if ('error' in state) rejectPlayback(new Error('无法播放语音'));
    if (state.didJustFinish) {
      drained = true;
      finish(state.currentIndex);
    }
  });
  return {
    failure,
    add(file: AudioFile, startImmediately = true) {
      const index = playlist.trackCount;
      const played = new Promise<void>((resolve) => tracks.set(index, { file, finish: resolve }));
      playlist.add(file.uri);
      const start = () => {
        if (!drained || !tracks.has(index)) return;
        drained = false;
        if (index) playlist.skipTo(index);
        playlist.play();
      };
      if (startImmediately) start();
      return { played, start };
    },
    dispose() {
      changed.remove();
      status.remove();
      playlist.release();
      for (const index of tracks.keys()) finish(index);
    },
  };
}

function providerOptions(capability: Capability, settings: Preferences): Pick<TTSInput, 'provider' | 'configuration_version' | 'voice' | 'speed' | 'style'> {
  let preference: { voice?: string; speed?: string; style?: string } = {};
  try { preference = JSON.parse(settings['chat.speech_preferences'] || '{}')?.[capability.id] ?? {}; } catch { /* use server defaults */ }
  const preferredVoice = preference.voice ?? (capability.id === 'deepseek' ? settings['chat.speech_voice'] : undefined);
  return {
    provider: capability.id,
    configuration_version: capability.configuration_version,
    voice: capability.voices?.find((item) => item.id === preferredVoice)?.id ?? (preferredVoice && capability.supports_voice_search && /^[a-f0-9]{32}$/i.test(preferredVoice) ? preferredVoice : capability.default_voice || capability.voices?.[0]?.id),
    speed: capability.speeds?.find((item) => item.id === preference.speed)?.id ?? (capability.default_speed || capability.speeds?.[0]?.id),
    style: capability.supports_style ? preference.style ?? capability.default_style : undefined,
  };
}

export function useReplyAudio(session: MobileSession, scope: string, onError: (value: string) => void) {
  const [speakingID, setSpeakingID] = useState<string>();
  const [capabilities, setCapabilities] = useState<SpeechCapabilities>();
  const active = useRef<Run | null>(null);
  const cache = useRef(new Map<string, Attempt>());
  const automatic = useRef(new WeakSet<object>());
  const { settings, update } = useNativeUserSettings(session);
  const autoRead = Boolean(capabilities && (settings['chat.auto_read_replies'] === 'true' ||
    settings['chat.auto_read_replies'] !== 'false' && capabilities.auto_read_replies_default));
  const { request, origin } = session;
  useEffect(() => {
    const controller = new AbortController();
    void requestData<SpeechCapabilities>(request, '/api/v1/speech/capabilities', { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) setCapabilities(result);
    }, () => undefined);
    return () => controller.abort();
  }, [request]);

  const stop = useCallback(() => {
    const playback = active.current;
    active.current = null;
    playback?.controller.abort();
    setSpeakingID(undefined);
  }, []);

  useEffect(() => {
    const entries = cache.current;
    return () => { stop(); entries.clear(); };
  }, [scope, session.sessionID, stop]);

  const read = useCallback((message: ChatMessage, auto = false) => {
    const id = message.runID || message.publicID;
    const live = findReplySpeechStream(id);
    if (auto && message.streaming && !live) return;
    if (auto && live && automatic.current.has(live)) return;
    if (active.current?.id === id) { if (!auto) stop(); return; }
    if (!message.content && !live?.snapshot.markdown) return;
    if (live) automatic.current.add(live);
    stop();
    const source = live && (auto || message.streaming || live.matchesText(message.content)) ? live : createReplySpeechStream(id);
    if (source !== live) source.finish(message.content);
    const run = { id, controller: new AbortController() };
    active.current = run;
    setSpeakingID(run.id);
    const { signal } = run.controller;
    void (async () => {
      const capability = capabilities?.selected_tts_provider
        ? capabilities.tts.find((item) => item.id === capabilities.selected_tts_provider)
        : capabilities?.tts[0];
      const queue = createSpeechSegmentQueue(source, { maxWeightedCharacters: capability?.max_weighted_characters, maxTextBytes: capability?.max_text_bytes }, signal, stop);
      if (!capability || capability.id === 'system' || capability.id === 'browser') {
        for (let part = await queue.next(); part !== undefined; part = await queue.next()) {
          const locale = /\p{Script=Han}/u.test(part) ? 'zh-CN' : session.user.locale || undefined;
          await playSystem(part, locale, signal);
        }
        return;
      }
      await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'duckOthers' });
      const controls = providerOptions(capability, settings);
      const terminal = new Set(['failed', 'cancelled', 'uncertain', 'expired']);
      const synthesize = async (part: string, regenerate = false, streaming = false) => {
        const key = JSON.stringify([controls, part]);
        let attempt = cache.current.get(key);
        const status = attempt?.result?.status || attempt?.terminalStatus || '';
        if (auto && terminal.has(status)) throw new Error('语音结果未完整生成');
        if (!attempt || regenerate || !auto && terminal.has(status)) {
          attempt = { requestID: randomUUID(), retry: terminal.has(status) && status !== 'expired' };
          cache.current.set(key, attempt);
          if (cache.current.size > 30) cache.current.delete(cache.current.keys().next().value!);
        }
        let audio: Response | undefined;
        if (!attempt.result) {
          const response = await request('/api/v1/speech/tts', {
            method: 'POST', signal, headers: { 'Content-Type': 'application/json', ...(streaming ? { Accept: 'audio/wav' } : {}) },
            body: JSON.stringify({ ...controls, retry: attempt.retry, request_id: attempt.requestID, text: part, format: 'wav' } satisfies TTSInput),
          });
          if (response.ok && response.headers.get('content-type')?.startsWith('audio/wav')) {
            const id = response.headers.get('x-speech-synthesis-id');
            if (!id) { void response.body?.cancel().catch(() => undefined); throw new Error('语音地址无效'); }
            attempt.result = { id, status: 'pending', media_url: `/api/v1/speech/tts/${encodeURIComponent(id)}/audio`, cache_hit: false };
            audio = response;
          } else {
            try { attempt.result = await readData<TTSResult>(response); }
            catch (error) {
              if (error instanceof ServiceError && error.errorCode === 'speech.uncertain') attempt.terminalStatus = 'uncertain';
              if (error instanceof ServiceError && error.status === 410) attempt.terminalStatus = 'expired';
              throw error;
            }
          }
        }
        const result = attempt.result;
        if (terminal.has(result.status)) throw new Error('语音结果未完整生成');
        const uri = resolveHttpURL(origin, result.media_url);
        const url = uri ? new URL(uri) : undefined;
        if (!url || url.origin !== new URL(origin).origin || !url.pathname.startsWith('/api/v1/speech/')) throw new Error('语音地址无效');
        const settle = async () => {
          const settled = await requestData<TTSResult>(request, `/api/v1/speech/tts/${encodeURIComponent(result.id)}`, { signal });
          attempt.result = settled;
          return settled;
        };
        return { result, attempt, url, settle, audio };
      };
      const download = async (part: string, original?: Awaited<ReturnType<typeof synthesize>>) => {
        let job = original ?? await synthesize(part, false, true);
        const fetchAudio = () => job.audio ?? request(`${job.url.pathname}${job.url.search}`, { signal });
        let response = await fetchAudio();
        if (response.status === 410) {
          job.attempt.result = { ...job.result, status: 'expired' };
          void response.body?.cancel().catch(() => undefined);
          if (!auto && !original) { job = await synthesize(part, true, true); response = await fetchAudio(); }
        }
        const file = await cacheResponse(response, 'speech.wav', signal);
        try {
          const settled = original?.attempt.result?.status === 'complete' ? original.attempt.result : await job.settle();
          if (settled.status !== 'complete' || settled.audio_bytes && settled.audio_bytes !== file.size) throw new Error('语音结果未完整生成');
          return file;
        } catch (error) { clearCacheFile(file); throw error; }
      };
      const playFirst = async (part: string) => {
        const job = await synthesize(part);
        const resume = async (position: number, useOriginal: boolean) => {
          const file = await download(part, useOriginal ? job : undefined);
          try { await playRemote(file.uri, signal, () => {}, replyAudioResumeStart(position)); }
          finally { clearCacheFile(file); }
        };
        let position = 0;
        let endPosition: number | undefined;
        try {
          endPosition = await playRemote({ uri: job.url.href, headers: { Authorization: `Bearer ${session.accessToken}` } }, signal,
            (time) => { if (Number.isFinite(time)) position = Math.max(position, time); });
        } catch {
          if (signal.aborted) return;
          // The native extractor reports playback errors without the HTTP status. The authenticated
          // download reconciles expiry or a refreshed token before the first sample, and after it
          // resumes a dropped stream from where it stopped once the server has the whole segment.
          await resume(position, position > 0);
          return;
        }
        if (signal.aborted) return;
        const settled = await job.settle();
        if (signal.aborted) return;
        if (settled.status !== 'complete' && settled.status !== 'pending') throw new Error('语音结果未完整生成');
        const end = endPosition !== undefined && Number.isFinite(endPosition) && endPosition >= 0 ? endPosition : position;
        if (settled.status === 'pending' || isReplyAudioTruncated(settled.duration_ms, end)) await resume(end, true);
      };
      const first = await queue.next();
      if (!first || signal.aborted) return;
      const playlist = createReplyPlaylist();
      let rejectFirst!: (error: unknown) => void;
      const firstFailure = new Promise<never>((_, reject) => { rejectFirst = reject; });
      let finishAbort!: () => void;
      const aborted = new Promise<void>((resolve) => { finishAbort = resolve; });
      signal.addEventListener('abort', finishAbort, { once: true });
      const play = async () => {
        let played = Platform.OS === 'android' ? playFirst(first) : playlist.add(await download(first)).played;
        void played.catch(rejectFirst);
        let progressive = Platform.OS === 'android';
        for (let part = await queue.next(); part !== undefined; part = await queue.next()) {
          const file = await download(part);
          if (signal.aborted) { clearCacheFile(file); return; }
          const next = playlist.add(file, !progressive);
          await played;
          if (signal.aborted) return;
          if (progressive) next.start();
          progressive = false;
          played = next.played;
        }
        await played;
      };
      try { await Promise.race([play(), playlist.failure, firstFailure, aborted]); }
      finally { signal.removeEventListener('abort', finishAbort); playlist.dispose(); }
    })().catch((error) => {
      if (!signal.aborted) onError(error instanceof Error ? error.message === 'tooLong' ? '回复过长，无法朗读' : error.message : '无法朗读回复');
    }).finally(() => { if (active.current === run) stop(); });
  }, [capabilities, onError, origin, request, session.accessToken, session.user.locale, settings, stop]);

  const toggleAutoRead = useCallback(() => {
    const value = !autoRead;
    if (!value) stop();
    void update({ 'chat.auto_read_replies': String(value) })
      .catch((error) => onError(error instanceof Error ? error.message : '无法同步自动朗读设置'));
  }, [autoRead, onError, stop, update]);

  return useMemo(() => ({ autoRead, speakingID, read, stop, toggleAutoRead }), [autoRead, speakingID, read, stop, toggleAutoRead]);
}
