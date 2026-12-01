import type { Capability, SpeechCapabilities, TTSInput, TTSResult } from '@deeix/api-contract';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import * as Speech from 'expo-speech';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { normalizeSpeechContent } from '../../../../web/features/chat/lib/speech-text';
import type { MobileSession } from '../../session/types';
import type { ChatMessage } from '../runtime/types';
import { cacheResponse, clearCacheFile } from './cache-file';
import { requestData, resolveHttpURL } from './chat-web-api';

type Preferences = Record<string, string | undefined>;
type Run = { id: string; controller: AbortController };

function splitText(text: string, limits?: Capability) {
  const maxWeight = Math.min(limits?.max_weighted_characters || 1800, 1800);
  const maxBytes = Math.min(limits?.max_text_bytes || 65536, 65536);
  const parts: string[] = [];
  let start = 0;
  let index = 0;
  let weight = 0;
  let bytes = 0;
  const flush = () => {
    if (index > start) parts.push(text.slice(start, index));
    start = index;
    weight = 0;
    bytes = 0;
  };
  for (const character of text) {
    const point = character.codePointAt(0) || 0;
    const nextWeight = /\p{Script=Han}/u.test(character) ? 2 : 1;
    const nextBytes = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
    if (nextWeight > maxWeight || nextBytes > maxBytes || parts.length > 100) throw new Error('回复过长，无法朗读');
    if (weight + nextWeight > maxWeight || bytes + nextBytes > maxBytes) flush();
    index += character.length;
    weight += nextWeight;
    bytes += nextBytes;
    if (/[。！？.!?]/u.test(character) && (weight > maxWeight * 0.65 || bytes > maxBytes * 0.65)) flush();
  }
  flush();
  return parts;
}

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

async function playFile(uri: string, signal: AbortSignal) {
  if (signal.aborted) return;
  const player = createAudioPlayer(uri, { updateInterval: 180 });
  try {
    await new Promise<void>((resolve, reject) => {
      let loadTimeout: ReturnType<typeof setTimeout> | undefined;
      const subscription = player.addListener('playbackStatusUpdate', (status) => {
        if (status.isLoaded) { clearTimeout(loadTimeout); loadTimeout = undefined; }
        if (status.didJustFinish) finish();
      });
      const finish = (failure?: Error) => {
        clearTimeout(loadTimeout);
        signal.removeEventListener('abort', abort);
        subscription.remove();
        if (failure) reject(failure); else resolve();
      };
      const abort = () => finish();
      signal.addEventListener('abort', abort, { once: true });
      loadTimeout = setTimeout(() => finish(new Error('无法载入语音')), 15_000);
      try { player.play(); } catch { finish(new Error('无法播放语音')); }
    });
  } finally {
    player.remove();
  }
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
  const [autoRead, setAutoRead] = useState(false);
  const [speakingID, setSpeakingID] = useState<string>();
  const [host, setHost] = useState<{ capabilities?: SpeechCapabilities; settings: Preferences }>({ settings: {} });
  const active = useRef<Run | null>(null);
  const cache = useRef(new Map<string, TTSResult>());
  const autoReadOverride = useRef(false);
  const { request, origin } = session;
  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      requestData<SpeechCapabilities>(request, '/api/v1/speech/capabilities', { signal: controller.signal }).catch(() => undefined),
      requestData<{ settings?: Preferences }>(request, '/api/v1/user/settings', { signal: controller.signal }).catch(() => undefined),
    ]).then(([capabilities, preferences]) => {
      if (controller.signal.aborted) return;
      const settings = preferences?.settings ?? {};
      setHost({ capabilities, settings });
      if (!autoReadOverride.current) setAutoRead(settings['chat.auto_read_replies'] === 'true' || settings['chat.auto_read_replies'] !== 'false' && Boolean(capabilities?.auto_read_replies_default));
    });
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
  }, [scope, stop]);

  const read = useCallback((message: ChatMessage) => {
    if (active.current?.id === message.publicID) { stop(); return; }
    stop();
    const text = normalizeSpeechContent(message.content);
    if (!text) return;
    const run = { id: message.publicID, controller: new AbortController() };
    active.current = run;
    setSpeakingID(run.id);
    const { signal } = run.controller;
    void (async () => {
      const capability = host.capabilities?.selected_tts_provider
        ? host.capabilities.tts.find((item) => item.id === host.capabilities?.selected_tts_provider)
        : host.capabilities?.tts[0];
      const parts = splitText(text, capability);
      if (!capability || capability.id === 'system' || capability.id === 'browser') {
        const locale = /\p{Script=Han}/u.test(text) ? 'zh-CN' : session.user.locale || undefined;
        for (const part of parts) { if (signal.aborted) return; await playSystem(part, locale, signal); }
        return;
      }
      await setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'duckOthers' });
      const controls = providerOptions(capability, host.settings);
      for (const part of parts) {
        if (signal.aborted) return;
        const key = JSON.stringify([controls, part]);
        const generate = (retry = false) => requestData<TTSResult>(request, '/api/v1/speech/tts', {
          method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...controls, retry, request_id: randomUUID(), text: part, format: 'wav' } satisfies TTSInput),
        });
        let result = cache.current.get(key) ?? await generate();
        const readAudio = () => {
          const uri = resolveHttpURL(origin, result.media_url);
          const parsed = uri ? new URL(uri) : undefined;
          if (!parsed || parsed.origin !== new URL(origin).origin || !parsed.pathname.startsWith('/api/v1/speech/')) throw new Error('语音地址无效');
          return request(`${parsed.pathname}${parsed.search}`, { signal });
        };
        let response = await readAudio();
        if (response.status === 410) { result = await generate(true); response = await readAudio(); }
        const file = await cacheResponse(response, 'speech.wav', signal);
        try {
          const settled = await requestData<TTSResult>(request, `/api/v1/speech/tts/${encodeURIComponent(result.id)}`, { signal });
          if (settled.status !== 'complete' || settled.audio_bytes && settled.audio_bytes !== file.size) throw new Error('语音结果未完整生成');
          cache.current.set(key, settled);
          if (cache.current.size > 30) cache.current.delete(cache.current.keys().next().value ?? '');
          await playFile(file.uri, signal);
        } finally { clearCacheFile(file); }
      }
    })().catch((error) => {
      if (!signal.aborted) onError(error instanceof Error ? error.message : '无法朗读回复');
    }).finally(() => { if (active.current === run) stop(); });
  }, [host, onError, origin, request, session.user.locale, stop]);

  const toggleAutoRead = useCallback(() => {
    autoReadOverride.current = true;
    const value = !autoRead;
    setAutoRead(value);
    if (!value) stop();
    void requestData(request, '/api/v1/user/settings', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: { 'chat.auto_read_replies': String(value) } }),
    }).catch((error) => onError(error instanceof Error ? error.message : '无法同步自动朗读设置'));
  }, [autoRead, onError, request, stop]);

  return useMemo(() => ({ autoRead, speakingID, read, stop, toggleAutoRead }), [autoRead, speakingID, read, stop, toggleAutoRead]);
}
