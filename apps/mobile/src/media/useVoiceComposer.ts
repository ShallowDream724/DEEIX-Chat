import { requestRecordingPermissionsAsync, useAudioStream } from 'expo-audio';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, AppState } from 'react-native';
import { createStreamingCapture, createWaveCapture, type VoiceCapture } from './speech-capture';
import { limitDuration, openSpeechSession, releaseSpeechSession, speechRequest, type SpeechCapabilities, type SpeechConnection } from './speech-service';
import { createSystemRecognition } from './system-recognition';

export type VoiceStatus = 'idle' | 'preparing' | 'recording' | 'transcribing';

type Attempt = {
  controller: AbortController;
  request: SpeechConnection['request'];
  phase: Exclude<VoiceStatus, 'idle'>;
  sessionID?: string;
  capture?: VoiceCapture;
  timer?: ReturnType<typeof setTimeout>;
  lastLevelAt?: number;
  reachedLimit?: boolean;
  micStarted?: boolean;
  work?: Promise<string>;
};

const DEFAULT_DURATION = 120000;
const MAX_DURATION = 1800000;

export function useVoiceComposer({ origin, request }: SpeechConnection) {
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [atLimit, setAtLimit] = useState(false);
  const [hasLevel, setHasLevel] = useState(false);
  const [level] = useState(() => new Animated.Value(0));
  const current = useRef<Attempt | null>(null);
  const micOwner = useRef<Attempt | null>(null);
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
      if (!attempt || attempt.phase === 'transcribing' || micOwner.current !== attempt) return;
      try {
        attempt.capture?.push?.(buffer);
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
    if (micOwner.current !== attempt || !attempt.micStarted) return;
    micOwner.current = null;
    try {
      stream.stop();
    } catch {
      // The operating system may have already interrupted the native stream.
    }
  }, [stream]);

  const retire = useCallback((attempt: Attempt, succeeded: boolean) => {
    clearTimeout(attempt.timer);
    stopMicrophone(attempt);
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

  const start = useCallback(async () => {
    if (current.current || micOwner.current) return false;
    const draftID = `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const attempt: Attempt = { controller: new AbortController(), request, phase: 'preparing' };
    const { signal } = attempt.controller;
    current.current = attempt;
    setError(null);
    setAtLimit(false);
    setHasLevel(false);
    level.setValue(0);
    setStatus('preparing');
    try {
      attempt.timer = setTimeout(() => fail(attempt, new Error('启动语音输入超时')), 30000);
      const capabilities = await speechRequest<SpeechCapabilities>(request, '/capabilities', { signal });
      if (signal.aborted) return;
      const provider = capabilities.selected_input_provider;
      const duration = limitDuration(capabilities.max_recording_duration_ms || DEFAULT_DURATION, MAX_DURATION);
      const reportError = (cause: Error) => fail(attempt, cause);
      if (provider === 'browser') {
        attempt.capture = await createSystemRecognition(duration, signal, reportError, (value) => reportLevel(attempt, value));
      } else {
        const capability = capabilities.asr?.find((entry) => entry.id === provider);
        const format = capability?.streaming ? 'opus' : 'wav';
        if (!capability?.formats.includes(format)) throw new Error('站点选用的语音输入服务当前不可用');
        const permission = await requestRecordingPermissionsAsync();
        if (signal.aborted) return;
        if (!permission.granted) throw new Error('请在系统设置中允许使用麦克风');
        const session = await openSpeechSession(request, provider, format, draftID);
        if (!session.id) throw new Error('语音服务没有返回会话');
        if (signal.aborted) {
          releaseSpeechSession(request, session.id);
          return;
        }
        attempt.sessionID = session.id;
        const sessionDuration = limitDuration(session.max_duration_ms, limitDuration(capability.max_duration_ms, duration));
        attempt.capture = capability.streaming
          ? await createStreamingCapture(origin, session, sessionDuration, signal, reportError)
          : createWaveCapture(request, session, draftID, sessionDuration, signal);
        if (!signal.aborted) {
          micOwner.current = attempt;
          try {
            await stream.start();
            attempt.micStarted = true;
          } catch {
            micOwner.current = null;
            throw new Error('无法录音，请检查麦克风是否被其他应用占用');
          }
        }
      }

      if (signal.aborted) {
        retire(attempt, false);
        return;
      }
      clearTimeout(attempt.timer);
      attempt.phase = 'recording';
      setStatus('recording');
      attempt.timer = setTimeout(() => {
        if (current.current !== attempt) return;
        attempt.reachedLimit = true;
        level.setValue(0);
        stopMicrophone(attempt);
        attempt.capture?.stop?.();
        setAtLimit(true);
      }, attempt.capture.duration);
      return true;
    } catch (cause) {
      if (signal.aborted) {
        retire(attempt, false);
        return;
      }
      fail(attempt, cause);
      throw cause;
    }
  }, [fail, level, origin, reportLevel, request, retire, stopMicrophone, stream]);

  const finish = useCallback(async () => {
    const attempt = current.current;
    if (!attempt) return '';
    if (attempt.phase === 'preparing') {
      cancel();
      return '';
    }
    if (attempt.work) return attempt.work;
    const capture = attempt.capture;
    if (!capture) return '';
    attempt.phase = 'transcribing';
    clearTimeout(attempt.timer);
    stopMicrophone(attempt);
    level.setValue(0);
    setAtLimit(false);
    setStatus('transcribing');
    attempt.timer = setTimeout(() => fail(attempt, new Error('等待语音转写超时')), 120000);
    attempt.work = (async () => {
      try {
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
  }, [cancel, origin, retire]);

  return { start, finish, cancel, status, error, atLimit, hasLevel, level };
}
