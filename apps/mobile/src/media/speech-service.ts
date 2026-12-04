import type { MobileSession } from '../session/types';

export type SpeechConnection = Pick<MobileSession, 'origin' | 'request'>;
export type SpeechCapabilities = {
  selected_input_provider: string;
  max_recording_duration_ms: number;
  asr: {
    id: string;
    streaming: boolean;
    formats: string[];
    max_duration_ms: number;
    max_bytes: number;
    android_transport?: 'direct' | 'relay';
  }[];
};
export type SpeechSession = {
  id: string;
  provider: string;
  ws_url?: string;
  session_token?: string;
  max_duration_ms: number;
  max_bytes: number;
};

const SPEECH_API = '/api/v1/speech';

export function speechError(code?: string, fallback = '语音服务暂不可用，请重试') {
  switch (code) {
    case 'speech.input_provider_changed': return '语音输入服务已更改，请重新录制';
    case 'speech.duration_limit': return '录音已超过语音服务的时长限制';
    case 'speech.limited':
    case 'billing.concurrency_limit_exceeded': return '语音服务正在处理其他请求，请稍后重试';
    case 'speech.backpressure': return '语音服务暂时跟不上录音，请重试';
    case 'billing.insufficient_funds':
    case 'billing.period_credit_exceeded': return '账户当前可用额度不足，无法转写语音';
    case 'speech.forbidden': return '当前账号无权使用此语音服务';
    default: return fallback;
  }
}

export class SpeechRequestError extends Error {
  constructor(readonly code?: string) {
    super(speechError(code));
  }
}

export async function speechRequest<T>(
  request: SpeechConnection['request'],
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await request(SPEECH_API + path, init);
  const envelope = await response.json().catch(() => null) as { data?: T; errorCode?: string } | null;
  if (!response.ok || !envelope?.data) throw new SpeechRequestError(envelope?.errorCode);
  return envelope.data;
}

export async function openSpeechSession(
  request: SpeechConnection['request'],
  provider: string,
  format: 'wav' | 'opus',
  draftID: string,
  clientPlatform: string,
) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 12000);
  try {
    return await speechRequest<SpeechSession>(request, '/asr/sessions', {
      method: 'POST',
      body: JSON.stringify({
        provider, format, sample_rate: 16000, draft_id: draftID, client_platform: clientPlatform,
        ...(format === 'opus' && { ready_after_provider: true }),
      }),
      headers: { 'Content-Type': 'application/json' },
      signal: deadline.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function releaseSpeechSession(request: SpeechConnection['request'], id: string) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), 8000);
  void request(`${SPEECH_API}/asr/sessions/${encodeURIComponent(id)}`, {
    method: 'DELETE', signal: deadline.signal,
  }).catch(() => {}).finally(() => clearTimeout(timer));
}

export function limitDuration(value: number, fallback: number) {
  return Number.isFinite(value) && value > 0 ? Math.min(value, fallback) : fallback;
}
