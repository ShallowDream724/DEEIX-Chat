import { requestRecordingPermissionsAsync, useAudioStream, type AudioStreamBuffer } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Animated, AppState, Platform } from 'react-native';
import { createReadStore, sessionReadStore } from '../session/session-read-cache';
import type { MobileSession } from '../session/types';
import { androidDirectCaptureFor, releaseWarmedDirect } from './android-direct-capture';
import { pcmSpeechLevel } from './pcm';
import { createStreamingCapture, createWaveCapture, type VoiceCapture } from './speech-capture';
import { createSpeechInputHint } from './speech-input-hint';
import { limitDuration, openSpeechSession, releaseSpeechSession, speechError, SpeechRequestError, speechRequest, type SpeechCapabilities, type SpeechConnection } from './speech-service';
import { createSystemRecognition } from './system-recognition';

export type VoiceStatus = 'idle' | 'preparing' | 'recording' | 'transcribing';
type InputEnd = 'limit' | 'end';

type Attempt = {
  controller: AbortController;
  request: SpeechConnection['request'];
  phase: Exclude<VoiceStatus, 'idle'>;
  sessionID?: string;
  capture?: VoiceCapture;
  timer?: ReturnType<typeof setTimeout>;
  startupTimer?: ReturnType<typeof setTimeout>;
  lastLevel?: number;
  inputEnd?: InputEnd;
  recordingAt?: number;
  onRecordingStarted?: () => void;
  micStarted?: boolean;
  micStopRequested?: boolean;
  previewWhileTranscribing?: boolean;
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

// The native direct connection has one warm slot shared by all composers.
let warmOwner: object | undefined;

function selectInput(capabilities: SpeechCapabilities) {
  const provider = capabilities.selected_input_provider;
  if (provider === 'browser') return { kind: 'system' } as const;
  const input = capabilities.asr?.find((entry) => entry.id === provider);
  if (Platform.OS === 'android' && input && input.android_transport !== 'relay') {
    const createCapture = androidDirectCaptureFor(provider);
    if (input.android_transport === 'direct') {
      return createCapture
        ? { kind: 'direct', input, createCapture } as const
        : { kind: 'unavailable', message: '此设备暂无法使用站点选用的语音直连服务' } as const;
    }
    // Older servers omit the route for both metered and unmetered input.
    if (createCapture) {
      return { kind: 'unavailable', message: '站点未提供语音连接方式，请联系管理员更新 DEEIX 服务端' } as const;
    }
  }
  const format = input?.streaming ? 'opus' : 'wav';
  return input?.formats.includes(format)
    ? { kind: 'relay', input, format } as const
    : { kind: 'unavailable', message: '站点选用的语音输入服务当前不可用' } as const;
}

const usesLocalMicrophone = (input: ReturnType<typeof selectInput>) => input.kind === 'direct' || input.kind === 'relay';

export function useVoiceComposer({ origin, request }: SpeechConnection, enabled: boolean, accountScope: string, session?: MobileSession) {
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [error, setError] = useState<string | null>(null);
  const [inputEnd, setInputEnd] = useState<InputEnd | null>(null);
  const [snapshot, setSnapshot] = useState('');
  const [level] = useState(() => new Animated.Value(0));
  const current = useRef<Attempt | null>(null);
  const micOwner = useRef<Attempt | null>(null);
  const sessionID = session?.sessionID;
  const userID = sessionID ? session.user.publicID : undefined;
  const hint = useMemo(() => userID ? createSpeechInputHint(origin, userID) : undefined, [origin, userID]);
  const rememberInput = useCallback((capabilities?: SpeechCapabilities) => {
    if (capabilities) hint?.remember(usesLocalMicrophone(selectInput(capabilities)));
  }, [hint]);
  const routing = useMemo(() => {
    const read = (signal: AbortSignal) => speechRequest<SpeechCapabilities>(request, '/capabilities', { signal });
    return session ? sessionReadStore(session, 'speechCapabilities', read, CAPABILITIES_READ_OPTIONS)
      : createReadStore(read, CAPABILITIES_READ_OPTIONS);
  }, [origin, request, accountScope, session, sessionID]);
  const onCaptureError = useRef<(attempt: Attempt, cause: unknown) => void>(() => {});
  const reportLevel = useCallback((attempt: Attempt, value: number) => {
    if (current.current !== attempt || attempt.phase !== 'recording' || attempt.inputEnd) return;
    const previous = attempt.lastLevel ?? 0;
    if (value === previous) return;
    attempt.lastLevel = value;
    Animated.timing(level, { toValue: value, duration: value > previous ? 45 : 90, useNativeDriver: true, isInteraction: false }).start();
  }, [level]);
  const markRecording = useCallback((attempt: Attempt) => {
    if (attempt.phase !== 'preparing') return;
    attempt.recordingAt = performance.now();
    attempt.phase = 'recording';
    setStatus('recording');
    attempt.onRecordingStarted?.();
  }, []);
  const { stream } = useAudioStream({
    sampleRate: 16000,
    channels: 1,
    encoding: 'int16',
    onBuffer(buffer) {
      const attempt = current.current;
      if (!attempt || attempt.micStopRequested || micOwner.current !== attempt) return;
      try {
        // A native buffer may arrive before the start promise resolves.
        markRecording(attempt);
        if (attempt.capture) {
          attempt.capture.push?.(buffer);
        } else {
          attempt.bufferedBytes += buffer.data.byteLength;
          if (attempt.bufferedBytes > MAX_STARTUP_PCM_BYTES) throw new Error('连接语音服务超时，请重试');
          attempt.bufferedAudio.push(buffer);
        }
        if (attempt.phase === 'recording' && !attempt.inputEnd) reportLevel(attempt, pcmSpeechLevel(buffer));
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
    if (!current.current || current.current === attempt) {
      level.setValue(0);
      setSnapshot('');
    }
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
    setInputEnd(null);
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
    setInputEnd(null);
    retire(attempt, false);
  }, [retire]);

  const stopInput = useCallback((attempt: Attempt, reason: InputEnd) => {
    if (current.current !== attempt || attempt.phase !== 'recording' || attempt.inputEnd) return;
    attempt.inputEnd = reason;
    clearTimeout(attempt.timer);
    level.setValue(0);
    setInputEnd(reason);
    if (reason !== 'limit') return;
    stopMicrophone(attempt);
    try {
      attempt.capture?.stop?.();
    } catch (cause) {
      fail(attempt, cause);
    }
  }, [fail, level, stopMicrophone]);

  const enforceDuration = useCallback((attempt: Attempt, duration: number) => {
    if (current.current !== attempt || attempt.phase !== 'recording' || attempt.inputEnd || attempt.recordingAt === undefined) return;
    clearTimeout(attempt.timer);
    const remaining = attempt.recordingAt + duration - performance.now();
    if (remaining <= 0) stopInput(attempt, 'limit');
    else attempt.timer = setTimeout(() => stopInput(attempt, 'limit'), remaining);
  }, [stopInput]);

  const startMicrophone = useCallback(async (attempt: Attempt) => {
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
    markRecording(attempt);
  }, [markRecording, stopMicrophone, stream]);

  const prepare = useCallback(() => {
    if (enabled && !current.current) void routing.load();
  }, [enabled, routing]);

  const start = useCallback((onPreview?: (text: string) => void) => {
    const appState = AppState.currentState;
    if (!enabled || current.current || micOwner.current || (appState && appState !== 'active')) return false;
    const draftID = `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    const attempt: Attempt = { controller: new AbortController(), request, phase: 'preparing', bufferedAudio: [], bufferedBytes: 0 };
    const { signal } = attempt.controller;
    current.current = attempt;
    setError(null);
    setInputEnd(null);
    setSnapshot('');
    level.setValue(0);
    setStatus('preparing');
    attempt.startupTimer = setTimeout(() => fail(attempt, new Error('启动语音输入超时')), STARTUP_TIMEOUT);

    const cached = routing.readFresh();
    let route = cached && selectInput(cached);
    let permission: Promise<void> | undefined;
    let mic: Promise<void> | undefined;
    const authorize = () => permission ??= requestRecordingPermissionsAsync().then(({ granted }) => {
      if (!granted) throw new Error('请在系统设置中允许使用麦克风');
    }).catch((cause) => fail(attempt, cause));
    const startLocal = () => mic ??= authorize().then(() => {
      if (!signal.aborted && (!route || usesLocalMicrophone(route))) return startMicrophone(attempt);
    }).catch((cause) => fail(attempt, cause));
    // A last-known network route starts local capture only. A current policy and session govern transmission.
    if (route ? usesLocalMicrophone(route) : hint?.network) void startLocal();
    else if (!cached) {
      // Android's system recognizer and the PCM recorder both need this permission.
      if (Platform.OS === 'android' && hint?.network === undefined) void authorize();
      void hint?.restore().then((useNetwork) => {
        if (useNetwork && !route && !signal.aborted) void startLocal();
      });
    }
    attempt.preparation = (async () => {
      let capabilities = cached;
      if (!capabilities) {
        await routing.load();
        capabilities = routing.readFresh();
        rememberInput(capabilities);
        if (signal.aborted) return;
        if (!capabilities) throw routing.read().error ?? new Error('语音服务暂不可用，请重试');
      }
      if (signal.aborted) return;
      const resolved = selectInput(capabilities);
      // Capture may already have started against the earlier policy. A
      // different destination means the buffered audio belongs elsewhere, so the
      // segment restarts instead of being sent to the wrong place.
      if (route && route.kind !== resolved.kind) throw new Error(speechError('speech.input_provider_changed'));
      route = resolved;
      if (route.kind === 'unavailable') throw new Error(route.message);
      let duration = limitDuration(capabilities.max_recording_duration_ms || DEFAULT_DURATION, MAX_DURATION);
      const reportError = (cause: Error) => fail(attempt, cause);
      const reportSnapshot = (text: string) => {
        if (current.current !== attempt) return;
        // A hold-to-send preview freezes on release unless the recognizer withdraws it.
        if (attempt.phase === 'transcribing' && text && !attempt.previewWhileTranscribing) return;
        onPreview?.(text);
        setSnapshot(text);
      };
      let capture: VoiceCapture;
      if (route.kind === 'system') {
        if (micOwner.current === attempt || attempt.recordingAt !== undefined) throw new Error(speechError('speech.input_provider_changed'));
        if (permission) await permission;
        if (signal.aborted) return;
        capture = await createSystemRecognition(duration, signal, reportError, (value) => reportLevel(attempt, value), reportSnapshot, () => {
          if (current.current !== attempt) return;
          // The recognizer may start and end before its capture is ready to return.
          markRecording(attempt);
          stopInput(attempt, 'end');
        });
      } else {
        const { input } = route;
        duration = limitDuration(input.max_duration_ms, duration);
        // After permission is granted, the recorder and recognizer can start
        // independently. Android can deliver PCM before stream.start() settles.
        void startLocal().then(() => enforceDuration(attempt, duration));
        await authorize();
        if (signal.aborted) return;
        if (route.kind === 'direct') {
          // A direct attempt gets its own identifier and never touches the
          // DEEIX session API, so nothing about it can reach the relay.
          if (!userID) throw new Error('语音服务暂不可用，请重试');
          warmOwner = current;
          capture = await route.createCapture({
            sessionID: randomUUID(), duration, signal, origin, userID,
            fail: (error, partial) => {
              if (current.current !== attempt || signal.aborted) return;
              // Preserve the last revision for the draft even if the user just released.
              if (partial !== undefined) onPreview?.(partial);
              reportError(error);
            },
            onSnapshot: reportSnapshot,
          });
        } else {
          const relay = await openSpeechSession(request, input.id, route.format, draftID, Platform.OS);
          if (!relay.id) throw new Error('语音服务没有返回会话');
          if (signal.aborted) {
            releaseSpeechSession(request, relay.id);
            return;
          }
          attempt.sessionID = relay.id;
          duration = limitDuration(relay.max_duration_ms, duration);
          enforceDuration(attempt, duration);
          capture = input.streaming
            ? await createStreamingCapture(origin, relay, duration, signal, reportError, reportSnapshot)
            : createWaveCapture(request, relay, draftID, duration, signal);
        }
      }

      attempt.capture = capture;
      if (signal.aborted) {
        retire(attempt, false);
        return;
      }
      for (const buffer of attempt.bufferedAudio) capture.push?.(buffer);
      attempt.bufferedAudio.length = 0;
      if (signal.aborted) return;
      if (route.kind === 'system') markRecording(attempt);
      // PCM can establish recording before Android acknowledges stream.start().
      // Finalization needs the capture, while native mic ownership lasts until stop.
      duration = limitDuration(capture.duration, duration);
      const onRecordingStarted = () => {
        clearTimeout(attempt.startupTimer);
        if (attempt.inputEnd === 'limit') capture.stop?.();
        else enforceDuration(attempt, duration);
      };
      if (attempt.phase === 'preparing') attempt.onRecordingStarted = onRecordingStarted;
      else onRecordingStarted();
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
  }, [enabled, enforceDuration, fail, hint, level, markRecording, origin, rememberInput, reportLevel, request, retire, routing, startMicrophone, stopInput, userID]);

  useEffect(() => {
    if (!enabled) return;
    const rememberPolicy = () => rememberInput(routing.readFresh());
    rememberPolicy();
    void hint?.restore();
    if (!AppState.currentState || AppState.currentState === 'active') void routing.load().then(rememberPolicy);
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active' && !current.current) void routing.refresh().then(rememberPolicy);
      else if (state === 'background') routing.invalidate();
    });
    return () => {
      listener.remove();
      if (!session) routing.invalidate();
    };
  }, [enabled, hint, rememberInput, routing, session]);

  const finish = useCallback(async ({ silentIfPreparing = false, previewWhileTranscribing = false } = {}) => {
    const attempt = current.current;
    if (!attempt) return '';
    if (attempt.phase === 'preparing') {
      cancel();
      if (!silentIfPreparing) setError('录音尚未开始，请重试');
      return '';
    }
    if (attempt.work) return attempt.work;
    attempt.previewWhileTranscribing = previewWhileTranscribing;
    attempt.phase = 'transcribing';
    clearTimeout(attempt.timer);
    stopMicrophone(attempt);
    level.setValue(0);
    setInputEnd(null);
    setStatus('transcribing');
    attempt.timer = setTimeout(() => fail(attempt, new Error('等待语音转写超时')), 120000);
    const transcribe = async () => {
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
    };
    const { signal } = attempt.controller;
    let onAbort: () => void;
    const cancelled = new Promise<string>((resolve) => {
      onAbort = () => resolve('');
      signal.addEventListener('abort', onAbort, { once: true });
    });
    attempt.work = Promise.race([transcribe(), cancelled]).finally(() => signal.removeEventListener('abort', onAbort));
    return attempt.work;
  }, [cancel, fail, level, retire, stopMicrophone]);

  useLayoutEffect(() => {
    const releaseWarmConnection = () => {
      if (warmOwner !== current) return;
      warmOwner = undefined;
      releaseWarmedDirect();
    };
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'background' || (state === 'inactive' && current.current?.phase !== 'preparing')) cancel();
      // The warmed connection is only worth keeping while the app is in front:
      // the system may freeze or drop the socket meanwhile.
      if (state !== 'active') releaseWarmConnection();
    });
    return () => {
      listener.remove();
      cancel();
      releaseWarmConnection();
    };
  }, [accountScope, cancel, enabled, origin, sessionID, userID]);

  return { prepare, start, finish, cancel, status, error, atLimit: inputEnd === 'limit', inputEnded: inputEnd !== null, level, snapshot };
}
