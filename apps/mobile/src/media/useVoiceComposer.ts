import { requestRecordingPermissionsAsync, useAudioStream, type AudioStreamBuffer } from 'expo-audio';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState } from 'react-native';
import { createReadStore, sessionReadStore } from '../session/session-read-cache';
import type { MobileSession } from '../session/types';
import { createStreamingCapture, createWaveCapture, type VoiceCapture } from './speech-capture';
import { limitDuration, openSpeechSession, releaseSpeechSession, speechError, SpeechRequestError, speechRequest, type SpeechCapabilities, type SpeechConnection } from './speech-service';
import { createSystemRecognition } from './system-recognition';

export type VoiceStatus = 'idle' | 'preparing' | 'recording' | 'transcribing';

type Attempt = {
  controller: AbortController;
  request: SpeechConnection['request'];
  phase: Exclude<VoiceStatus, 'idle'>;
  sessionID?: string;
  capture?: VoiceCapture;
  timer?: ReturnType<typeof setTimeout>;
  startupTimer?: ReturnType<typeof setTimeout>;
  lastLevelAt?: number;
  reachedLimit?: boolean;
  recordingAt?: number;
  micStarted?: boolean;
  micStopRequested?: boolean;
  bufferedAudio: AudioStreamBuffer[];
  bufferedBytes: number;
  preparation?: Promise<VoiceCapture | undefined>;
  work?: Promise<string>;
};

const DEFAULT_DURATION = 120000;
const MAX_DURATION = 1800000;
const STARTUP_TIMEOUT = 30000;
const MAX_STARTUP_PCM_BYTES = 3 * 1024 * 1024;
const CAPABILITIES_READ_OPTIONS = { ttl: 15000, discardOnInvalidation: true };

function selectedCloudInput(capabilities: SpeechCapabilities) {
  const selected = capabilities.asr?.find((entry) => entry.id === capabilities.selected_input_provider);
  const format = selected?.streaming ? 'opus' : 'wav';
  return selected?.formats.includes(format) ? { ...selected, format } as const : undefined;
}

export function useVoiceComposer({ origin, request }: SpeechConnection, enabled: boolean, accountScope: string, session?: MobileSession) {
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [atLimit, setAtLimit] = useState(false);
  const [hasLevel, setHasLevel] = useState(false);
  const [level] = useState(() => new Animated.Value(0));
  const current = useRef<Attempt | null>(null);
  const micOwner = useRef<Attempt | null>(null);
  const routing = useMemo(() => {
    const read = (signal: AbortSignal) => speechRequest<SpeechCapabilities>(request, '/capabilities', { signal });
    return session ? sessionReadStore(session, 'speechCapabilities', read, CAPABILITIES_READ_OPTIONS)
      : createReadStore(read, CAPABILITIES_READ_OPTIONS);
  }, [origin, request, accountScope, session]);
  const onCaptureError = useRef<(attempt: Attempt, cause: unknown) => void>(() => {});
  const reportLevel = useCallback((attempt: Attempt, value: number, now = Date.now()) => {
    if (current.current !== attempt || attempt.phase !== 'recording' || attempt.reachedLimit) return;
    if (attempt.lastLevelAt === undefined) setHasLevel(true);
    attempt.lastLevelAt = now;
    Animated.timing(level, { toValue: value, duration: 85, useNativeDriver: true, isInteraction: false }).start();
  }, [level]);
  const { stream } = useAudioStream({
    sampleRate: 16000,
    channels: 1,
    encoding: 'int16',
    onBuffer(buffer) {
      const attempt = current.current;
      if (!attempt || attempt.micStopRequested || micOwner.current !== attempt) return;
      try {
        if (attempt.capture) {
          attempt.capture.push?.(buffer);
        } else {
          attempt.bufferedBytes += buffer.data.byteLength;
          if (attempt.bufferedBytes > MAX_STARTUP_PCM_BYTES) throw new Error('连接语音服务超时，请重试');
          attempt.bufferedAudio.push(buffer);
        }
        const now = Date.now();
        if (attempt.phase === 'recording' && !attempt.reachedLimit && now - (attempt.lastLevelAt ?? 0) >= 80) {
          const samples = new Int16Array(buffer.data);
          const step = Math.max(1, Math.floor(samples.length / 96));
          let energy = 0;
          let count = 0;
          for (let index = 0; index < samples.length; index += step) {
            energy += (samples[index] / 32768) ** 2;
            count++;
          }
          if (count) reportLevel(attempt, Math.min(1, Math.max(0, (10 * Math.log10(energy / count) + 54) / 42)), now);
        }
      } catch (cause) {
        onCaptureError.current(attempt, cause);
      }
    },
  });

  const stopMicrophone = useCallback((attempt: Attempt) => {
    if (micOwner.current !== attempt) return;
    attempt.micStopRequested = true;
    // Keep ownership until an in-flight native start can be stopped.
    if (!attempt.micStarted) return;
    micOwner.current = null;
    try {
      stream.stop();
    } catch {
      // The operating system may have already interrupted the native stream.
    }
  }, [stream]);

  const retire = useCallback((attempt: Attempt, succeeded: boolean) => {
    clearTimeout(attempt.timer);
    clearTimeout(attempt.startupTimer);
    stopMicrophone(attempt);
    attempt.bufferedAudio.length = 0;
    if (!current.current || current.current === attempt) level.setValue(0);
    if (!succeeded) {
      attempt.controller.abort();
      if (attempt.sessionID) {
        releaseSpeechSession(attempt.request, attempt.sessionID);
        attempt.sessionID = undefined;
      }
    }
    try {
      attempt.capture?.dispose();
    } catch {
      // Native cleanup may race with the operating system closing the recorder.
    } finally {
      attempt.capture = undefined;
    }
  }, [level, stopMicrophone]);

  const fail = useCallback((attempt: Attempt, cause: unknown) => {
    if (current.current !== attempt) return;
    current.current = null;
    setStatus('idle');
    setAtLimit(false);
    setError(cause instanceof Error ? cause.message : '录音失败，请重试');
    retire(attempt, false);
  }, [retire]);
  onCaptureError.current = fail;

  const cancel = useCallback(() => {
    const attempt = current.current;
    setError(null);
    if (!attempt) return;
    current.current = null;
    setStatus('idle');
    setAtLimit(false);
    retire(attempt, false);
  }, [retire]);

  const enforceDuration = useCallback((attempt: Attempt, duration: number) => {
    if (current.current !== attempt || attempt.phase !== 'recording' || attempt.reachedLimit || attempt.recordingAt === undefined) return;
    clearTimeout(attempt.timer);
    const limit = () => {
      if (current.current !== attempt || attempt.phase !== 'recording') return;
      attempt.reachedLimit = true;
      level.setValue(0);
      stopMicrophone(attempt);
      attempt.capture?.stop?.();
      setAtLimit(true);
    };
    const remaining = attempt.recordingAt + duration - performance.now();
    if (remaining <= 0) limit();
    else attempt.timer = setTimeout(limit, remaining);
  }, [level, stopMicrophone]);

  const markRecording = useCallback((attempt: Attempt, duration: number) => {
    attempt.recordingAt = performance.now();
    attempt.phase = 'recording';
    setStatus('recording');
    enforceDuration(attempt, duration);
  }, [enforceDuration]);

  const startMicrophone = useCallback(async (attempt: Attempt, duration: number) => {
    const permission = await requestRecordingPermissionsAsync();
    if (attempt.controller.signal.aborted) return;
    if (!permission.granted) throw new Error('请在系统设置中允许使用麦克风');
    micOwner.current = attempt;
    try {
      await stream.start();
      attempt.micStarted = true;
    } catch {
      micOwner.current = null;
      throw new Error('无法录音，请检查麦克风是否被其他应用占用');
    }
    if (attempt.micStopRequested || attempt.controller.signal.aborted) {
      stopMicrophone(attempt);
      return;
    }
    markRecording(attempt, duration);
  }, [markRecording, stopMicrophone, stream]);

  const start = useCallback(() => {
    const appState = AppState.currentState;
    if (!enabled || current.current || micOwner.current || (appState && appState !== 'active')) return false;
    const draftID = `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const attempt: Attempt = { controller: new AbortController(), request, phase: 'preparing', bufferedAudio: [], bufferedBytes: 0 };
    const { signal } = attempt.controller;
    current.current = attempt;
    setError(null);
    setAtLimit(false);
    setHasLevel(false);
    level.setValue(0);
    setStatus('preparing');
    attempt.startupTimer = setTimeout(() => fail(attempt, new Error('启动语音输入超时')), STARTUP_TIMEOUT);

    const cached = routing.readFresh();
    const last = routing.read().value;
    const initial = !cached && last && last.selected_input_provider !== 'browser' ? selectedCloudInput(last) : undefined;
    // A previous cloud route lets capture begin while we confirm current site policy.
    // Audio remains local until the fresh policy and session are available.
    const mic = initial && last
      ? startMicrophone(attempt, limitDuration(initial.max_duration_ms, limitDuration(last.max_recording_duration_ms || DEFAULT_DURATION, MAX_DURATION)))
        .catch((cause) => fail(attempt, cause))
      : undefined;
    attempt.preparation = (async () => {
      let capabilities = cached;
      if (!capabilities) {
        await routing.load();
        const result = routing.read();
        if (signal.aborted) return;
        if (!result.value) throw result.error ?? new Error('语音服务暂不可用，请重试');
        capabilities = result.value;
      }
      if (signal.aborted) return;
      const provider = capabilities.selected_input_provider;
      const duration = limitDuration(capabilities.max_recording_duration_ms || DEFAULT_DURATION, MAX_DURATION);
      const reportError = (cause: Error) => fail(attempt, cause);
      let capture: VoiceCapture;
      if (provider === 'browser') {
        if (mic) throw new Error(speechError('speech.input_provider_changed'));
        capture = await createSystemRecognition(duration, signal, reportError, (value) => reportLevel(attempt, value));
      } else {
        const input = selectedCloudInput(capabilities);
        if (!input) throw new Error('站点选用的语音输入服务当前不可用');
        const configuredDuration = limitDuration(input.max_duration_ms, duration);
        await (mic ?? startMicrophone(attempt, configuredDuration));
        if (signal.aborted) return;
        enforceDuration(attempt, configuredDuration);
        const session = await openSpeechSession(request, provider, input.format, draftID);
        if (!session.id) throw new Error('语音服务没有返回会话');
        if (signal.aborted) {
          releaseSpeechSession(request, session.id);
          return;
        }
        attempt.sessionID = session.id;
        const sessionDuration = limitDuration(session.max_duration_ms, configuredDuration);
        enforceDuration(attempt, sessionDuration);
        capture = input.streaming
          ? await createStreamingCapture(origin, session, sessionDuration, signal, reportError)
          : createWaveCapture(request, session, draftID, sessionDuration, signal);
      }

      attempt.capture = capture;
      if (signal.aborted) {
        retire(attempt, false);
        return;
      }
      clearTimeout(attempt.startupTimer);
      for (const buffer of attempt.bufferedAudio) capture.push?.(buffer);
      attempt.bufferedAudio.length = 0;
      if (provider === 'browser') markRecording(attempt, capture.duration);
      else enforceDuration(attempt, capture.duration);
      return capture;
    })().catch((cause) => {
      if (signal.aborted) retire(attempt, false);
      else {
        if (cause instanceof SpeechRequestError && cause.code === 'speech.input_provider_changed') {
          routing.invalidate();
          void routing.load();
        }
        fail(attempt, cause);
      }
      return undefined;
    });
    return true;
  }, [enabled, enforceDuration, fail, level, markRecording, origin, reportLevel, request, retire, routing, startMicrophone]);

  useEffect(() => {
    if (!enabled) return;
    if (!AppState.currentState || AppState.currentState === 'active') void routing.load();
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active' && !current.current) void routing.refresh();
      else if (state === 'background') routing.invalidate();
    });
    return () => {
      listener.remove();
      if (!session) routing.invalidate();
    };
  }, [enabled, routing, session]);

  const finish = useCallback(async () => {
    const attempt = current.current;
    if (!attempt) return '';
    if (attempt.phase === 'preparing') {
      cancel();
      setError('录音尚未开始，请按住说话');
      return '';
    }
    if (attempt.work) return attempt.work;
    attempt.phase = 'transcribing';
    clearTimeout(attempt.timer);
    stopMicrophone(attempt);
    level.setValue(0);
    setAtLimit(false);
    setStatus('transcribing');
    attempt.timer = setTimeout(() => fail(attempt, new Error('等待语音转写超时')), 120000);
    attempt.work = (async () => {
      try {
        const capture = await attempt.preparation;
        if (!capture || current.current !== attempt) return '';
        const transcript = (await capture.finish()).trim();
        if (current.current !== attempt) return '';
        current.current = null;
        retire(attempt, true);
        setStatus('idle');
        if (!transcript) setError('未识别到清晰的语音，请重试');
        return transcript;
      } catch (cause) {
        fail(attempt, cause);
        return '';
      }
    })();
    return attempt.work;
  }, [cancel, fail, level, retire, stopMicrophone]);

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background' || (state === 'inactive' && current.current?.phase !== 'preparing')) cancel();
    });
    return () => {
      listener.remove();
      const attempt = current.current;
      current.current = null;
      if (attempt) retire(attempt, false);
    };
  }, [accountScope, cancel, origin, retire]);

  return { start, finish, cancel, status, error, atLimit, hasLevel, level };
}
