import { randomUUID } from 'expo-crypto';
import { Platform } from 'react-native';
import { androidDirectCaptureFor } from './android-direct-capture';
import { createStreamingCapture, createWaveCapture, type VoiceCapture } from './speech-capture';
import { limitDuration, openSpeechSession, releaseSpeechSession, type SpeechCapabilities, type SpeechConnection } from './speech-service';

export function selectSpeechInput(capabilities: SpeechCapabilities) {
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

type SpeechInput = ReturnType<typeof selectSpeechInput>;
type NetworkInput = Extract<SpeechInput, { kind: 'direct' | 'relay' }>;

export const usesLocalMicrophone = (input: SpeechInput): input is NetworkInput =>
  input.kind === 'direct' || input.kind === 'relay';

type NetworkRecording = SpeechConnection & {
  userID?: string;
  signal: AbortSignal;
  duration: number;
  onDuration: (duration: number) => void;
  onError: (error: Error, partial?: string) => void;
  onSnapshot: (text: string) => void;
};

export async function openNetworkRecording(route: NetworkInput, recording: NetworkRecording): Promise<VoiceCapture | undefined> {
  const { origin, request, userID, signal, duration, onDuration, onError, onSnapshot } = recording;
  if (route.kind === 'direct') {
    if (!userID) throw new Error('语音服务暂不可用，请重试');
    return route.createCapture({ sessionID: randomUUID(), duration, signal, origin, userID, fail: onError, onSnapshot });
  }

  const draftID = 'mobile-' + randomUUID();
  // Even after cancellation, receive the ticket so it can be released on the issuing account.
  const session = await openSpeechSession(request, route.input.id, route.format, draftID, Platform.OS);
  if (!session.id) throw new Error('语音服务没有返回会话');
  const release = () => releaseSpeechSession(request, session.id);
  if (signal.aborted) {
    release();
    return;
  }
  signal.addEventListener('abort', release, { once: true });
  try {
    const effectiveDuration = limitDuration(session.max_duration_ms, duration);
    onDuration(effectiveDuration);
    const capture = route.format === 'opus'
      ? await createStreamingCapture(origin, session, effectiveDuration, signal, onError, onSnapshot)
      : createWaveCapture(request, session, draftID, effectiveDuration, signal);
    return {
      ...capture,
      dispose() {
        signal.removeEventListener('abort', release);
        capture.dispose();
      },
    };
  } catch (cause) {
    signal.removeEventListener('abort', release);
    if (!signal.aborted) release();
    throw cause;
  }
}
