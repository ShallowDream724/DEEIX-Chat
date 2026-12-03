import { ExpoSpeechRecognitionModule as recognizer, type ExpoSpeechRecognitionErrorCode } from 'expo-speech-recognition';
import { Platform } from 'react-native';
import type { VoiceCapture } from './speech-capture';

let pendingNativeEnd: Promise<void> | undefined;

function drainNativeEnd() {
  // Expo uses a shared event stream and can deliver `end` after `abort` or `error`.
  const pending = new Promise<void>((resolve) => {
    const complete = () => {
      clearTimeout(timer);
      subscription.remove();
      resolve();
    };
    const subscription = recognizer.addListener('end', complete);
    const timer = setTimeout(complete, 1000);
  });
  pendingNativeEnd = pending;
  void pending.then(() => {
    if (pendingNativeEnd === pending) pendingNativeEnd = undefined;
  });
}

function recognitionError(code: ExpoSpeechRecognitionErrorCode) {
  switch (code) {
    case 'not-allowed': return '请在系统设置中允许使用麦克风和语音识别';
    case 'service-not-allowed': return '设备的系统语音识别服务不可用';
    case 'language-not-supported': return '系统语音识别不支持当前设备语言';
    case 'network': return '系统语音识别网络连接失败';
    case 'audio-capture': return '无法录音，请检查麦克风是否被其他应用占用';
    case 'busy': return '系统语音识别正在使用，请稍后重试';
    default: return '系统语音识别失败，请重试';
  }
}

export async function createSystemRecognition(
  duration: number,
  signal: AbortSignal,
  fail: (error: Error) => void,
  onLevel: (level: number) => void,
  onSnapshot?: (text: string) => void,
  onInputEnd?: () => void,
): Promise<VoiceCapture> {
  if (!recognizer.isRecognitionAvailable()) throw new Error('此设备没有可用的系统语音识别服务');
  const permission = await recognizer.requestPermissionsAsync();
  if (!signal.aborted && pendingNativeEnd) await pendingNativeEnd;
  if (signal.aborted) throw new Error('录音已取消');
  if (!permission.granted) throw new Error('请在系统设置中允许使用麦克风和语音识别');

  const language = Intl.DateTimeFormat().resolvedOptions().locale;
  const separator = /^(zh|ja)(-|$)/i.test(language) ? '' : ' ';
  let stopped = false;
  let ended = false;
  let nativeState: 'active' | 'ending' | 'ended' = 'active';
  let disposed = false;
  let ready = false;
  let partial = '';
  const segments: string[] = [];
  let resolveReady: (error?: Error) => void = () => {};
  let resolveFinal: (result: { text: string } | { error: Error }) => void = () => {};
  const whenReady = new Promise<Error | undefined>((resolve) => { resolveReady = resolve; });
  const final = new Promise<{ text: string } | { error: Error }>((resolve) => { resolveFinal = resolve; });
  const readyTimer = setTimeout(() => settle({ error: new Error('系统语音识别启动超时') }), 8000);
  let finalTimer: ReturnType<typeof setTimeout> | undefined;

  function text(includePartial = false) {
    return (includePartial && partial ? [...segments, partial] : segments).join(separator);
  }

  function settle(result: { text: string } | { error: Error }) {
    if (ended) return;
    ended = true;
    clearTimeout(readyTimer);
    clearTimeout(finalTimer);
    resolveReady('error' in result ? result.error : undefined);
    resolveFinal(result);
    if (!ready || stopped || disposed) return;
    if ('error' in result) fail(result.error);
    else onInputEnd?.();
  }

  function settleInput() {
    settle(ready ? { text: text() } : { error: new Error('系统语音识别未能启动，请重试') });
  }

  const subscriptions = [
    recognizer.addListener('start', () => {
      if (ended) return;
      ready = true;
      clearTimeout(readyTimer);
      resolveReady();
    }),
    recognizer.addListener('volumechange', ({ value }) => {
      if (!stopped && !ended && Number.isFinite(value)) onLevel(Math.max(0, Math.min(1, value / 10)));
    }),
    recognizer.addListener('result', ({ results, isFinal }) => {
      if (ended || disposed) return;
      const transcript = results[0]?.transcript.trim();
      if (!transcript) return;
      if (isFinal) {
        segments.push(transcript);
        partial = '';
      } else {
        partial = transcript;
      }
      onSnapshot?.(text(true));
    }),
    recognizer.addListener('error', ({ error }) => {
      nativeState = 'ending';
      if (error === 'no-speech' || error === 'speech-timeout') {
        settleInput();
      } else if (error === 'client' && stopped && (segments.length || partial)) {
        // Some Android recognizers stop a segmented input with ERROR_CLIENT after delivering results.
        if (partial) segments.push(partial);
        settle({ text: text() });
      } else {
        settle({ error: new Error(recognitionError(error)) });
      }
    }),
    recognizer.addListener('end', () => {
      nativeState = 'ended';
      settleInput();
    }),
  ];

  function dispose() {
    if (disposed) return;
    disposed = true;
    signal.removeEventListener('abort', dispose);
    subscriptions.forEach((subscription) => subscription.remove());
    if (!ended) settle({ error: new Error('录音已取消') });
    if (nativeState !== 'ended') drainNativeEnd();
    if (nativeState === 'active') recognizer.abort();
  }

  function stop() {
    if (stopped || ended) return;
    stopped = true;
    finalTimer = setTimeout(() => settle({ error: new Error('等待系统语音识别超时') }), 8000);
    recognizer.stop();
  }

  signal.addEventListener('abort', dispose, { once: true });
  try {
    recognizer.start({
      lang: language,
      interimResults: true,
      maxAlternatives: 1,
      volumeChangeEventOptions: { enabled: true, intervalMillis: 80 },
      continuous: Platform.OS === 'ios' || (Platform.OS === 'android' && Number(Platform.Version) >= 33),
    });
    const initialError = await whenReady;
    if (initialError) throw initialError;
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    duration,
    stop,
    async finish() {
      stop();
      const result = await final;
      if ('error' in result) throw result.error;
      return result.text;
    },
    dispose,
  };
}
