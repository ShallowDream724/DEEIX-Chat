import { requireOptionalNativeModule } from 'expo';
import type { AudioStreamBuffer } from 'expo-audio';
import { File, FileMode, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { deleteCapture } from './attachments';
import { limitDuration, speechError, speechRequest, type SpeechConnection, type SpeechSession } from './speech-service';

export type VoiceCapture = {
  duration: number;
  push?: (buffer: AudioStreamBuffer) => void;
  stop?: () => void;
  finish: () => Promise<string>;
  dispose: () => void;
};

const SAMPLE_RATE = 16000;
const WAV_HEADER_BYTES = 44;
const MAX_PENDING_PCM_BYTES = SAMPLE_RATE * 2 * 30;

export function createWaveCapture(
  request: SpeechConnection['request'],
  session: SpeechSession,
  draftID: string,
  duration: number,
  signal: AbortSignal,
): VoiceCapture {
  const token = session.session_token;
  if (!token) throw new Error('语音服务没有返回上传凭据');
  const file = new File(Paths.cache, 'speech-' + session.id + '.wav');
  file.create();
  let handle: ReturnType<File['open']> | undefined;
  try {
    handle = file.open(FileMode.ReadWrite);
    handle.writeBytes(new Uint8Array(WAV_HEADER_BYTES));
  } catch (error) {
    handle?.close();
    deleteCapture(file.uri);
    throw error;
  }
  const byteLimit = limitDuration(session.max_bytes, 8 * 1024 * 1024) - WAV_HEADER_BYTES;
  const pcmToMono16k = resampleToMono16k();
  let bytes = 0;
  const maxSamples = Math.min(Math.floor(duration * SAMPLE_RATE / 1000), Math.floor(byteLimit / 2));

  return {
    duration: maxSamples * 1000 / SAMPLE_RATE,
    push(buffer) {
      if (!handle || bytes >= maxSamples * 2) return;
      const pcm = pcmToMono16k(buffer);
      const block = pcm.subarray(0, maxSamples * 2 - bytes);
      handle.writeBytes(block);
      bytes += block.byteLength;
    },
    async finish() {
      if (!handle || !bytes) throw new Error('录音太短，请按住说话后再松开');
      try {
        handle.offset = 0;
        handle.writeBytes(makeWaveHeader(bytes));
      } finally {
        handle.close();
        handle = undefined;
      }
      const form = new FormData();
      form.append('file', file);
      form.append('provider', session.provider);
      form.append('draft_id', draftID);
      form.append('request_id', session.id);
      form.append('session_id', session.id);
      form.append('session_token', token);
      const result = await speechRequest<{ text: string }>(request, '/asr/transcriptions', {
        method: 'POST', body: form, signal,
      });
      return result.text;
    },
    dispose() {
      try {
        handle?.close();
      } finally {
        handle = undefined;
        deleteCapture(file.uri);
      }
    },
  };
}

type OpusModule = {
  open(id: string): Promise<void>;
  encode(id: string, pcm: Uint8Array): Promise<ArrayBuffer | null>;
  finish(id: string): Promise<ArrayBuffer | null>;
  close(id: string): Promise<void>;
};

export async function createStreamingCapture(
  origin: string,
  session: SpeechSession,
  duration: number,
  signal: AbortSignal,
  fail: (error: Error) => void,
  onSnapshot?: (text: string) => void,
): Promise<VoiceCapture> {
  const codec = Platform.OS === 'android' ? requireOptionalNativeModule<OpusModule>('DeeixOpus') : null;
  if (!codec) throw new Error('此设备无法使用站点配置的实时语音服务');
  if (!session.ws_url) throw new Error('语音服务没有返回实时连接');
  const target = new URL(session.ws_url, origin);
  const expectedPath = `/api/v1/speech/asr/sessions/${encodeURIComponent(session.id)}/stream`;
  if (target.origin !== origin || target.pathname !== expectedPath || target.username || target.password) {
    throw new Error('语音连接地址不属于当前服务');
  }
  target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
  try {
    await codec.open(session.id);
  } catch {
    throw new Error('此设备无法编码站点语音服务所需的音频格式');
  }
  if (signal.aborted) {
    void codec.close(session.id).catch(() => {});
    throw new Error('录音已取消');
  }

  let socket: WebSocket;
  try {
    // This native client has no browser document Origin. Authentication uses the one-use session ticket.
    const NativeWebSocket = WebSocket as unknown as new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocket;
    socket = new NativeWebSocket(target.href, [], { headers: { origin: '' } });
  } catch (error) {
    void codec.close(session.id).catch(() => {});
    throw error;
  }

  let live = true;
  let ready = false;
  let disposed = false;
  let markReady: (error?: Error) => void = () => {};
  let complete: (result: { text: string } | { error: Error }) => void = () => {};
  const whenReady = new Promise<Error | undefined>((resolve) => { markReady = resolve; });
  const final = new Promise<{ text: string } | { error: Error }>((resolve) => { complete = resolve; });
  const readyTimer = setTimeout(() => failConnection(new Error('连接语音服务超时')), 15000);
  const pcmToMono16k = resampleToMono16k();
  let pending = Promise.resolve();
  let queuedBytes = 0;
  let nextSendAt = 0;
  let bytesSent = 0;
  let pcmBytes = 0;
  let sequence = -1;
  const maxPCMBytes = Math.floor(duration * SAMPLE_RATE / 1000) * 2;

  function failConnection(error: Error) {
    if (!live) return;
    live = false;
    markReady(error);
    complete({ error });
    if (ready) fail(error);
  }

  function sendPackets(packets: ArrayBuffer | null) {
    if (!packets || !live || socket.readyState !== WebSocket.OPEN) return;
    const frames = new DataView(packets);
    for (let offset = 0; offset < frames.byteLength;) {
      const length = frames.getUint16(offset, true);
      offset += 2;
      bytesSent += length;
      if (session.max_bytes > 0 && bytesSent > session.max_bytes) throw new Error('录音已超过语音服务的数据大小限制');
      socket.send(new Uint8Array(packets, offset, length));
      offset += length;
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(readyTimer);
    signal.removeEventListener('abort', abort);
    const cancelled = live;
    live = false;
    if (cancelled) {
      markReady(new Error('录音已取消'));
      complete({ error: new Error('录音已取消') });
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'cancel' }));
    }
    socket.close();
    void codec?.close(session.id).catch(() => {});
  }

  function abort() {
    dispose();
  }

  socket.onmessage = ({ data }) => {
    if (!live || typeof data !== 'string') return;
    let event: { type: string; session_id?: string; sequence?: number; text?: string; code?: string };
    try {
      event = JSON.parse(data);
    } catch {
      failConnection(new Error('语音服务返回了无法读取的消息'));
      return;
    }
    if (!event || event.session_id !== session.id) return;
    if (event.type === 'error') {
      failConnection(new Error(speechError(event.code)));
      return;
    }
    if (typeof event.sequence !== 'number' || event.sequence <= sequence) return;
    sequence = event.sequence;
    if (event.type === 'ready') {
      ready = true;
      clearTimeout(readyTimer);
      markReady();
    } else if (event.type === 'transcript') {
      if (ready && typeof event.text === 'string' && event.text.trim()) onSnapshot?.(event.text);
    } else if (event.type === 'final') {
      live = false;
      complete({ text: event.text ?? '' });
    }
  };
  socket.onerror = () => failConnection(new Error('无法连接语音服务'));
  socket.onclose = () => failConnection(new Error('语音连接已中断'));
  socket.onopen = () => { if (disposed) socket.close(); };
  signal.addEventListener('abort', abort, { once: true });
  const initialError = await whenReady;
  if (initialError) {
    dispose();
    throw initialError;
  }

  return {
    duration,
    push(buffer) {
      if (!live || pcmBytes >= maxPCMBytes) return;
      const available = pcmToMono16k(buffer);
      const pcm = available.subarray(0, maxPCMBytes - pcmBytes);
      if (!pcm.byteLength) return;
      if (queuedBytes + pcm.byteLength > MAX_PENDING_PCM_BYTES) {
        failConnection(new Error('设备或网络处理语音过慢，请重新录制'));
        return;
      }
      pcmBytes += pcm.byteLength;
      queuedBytes += pcm.byteLength;
      pending = pending
        .then(async () => {
          if (!live) return;
          const packets = await codec.encode(session.id, pcm);
          // The server accepts a bounded number of frames while its provider
          // connects. Send locally buffered audio at its recorded pace.
          const delay = nextSendAt - performance.now();
          if (live && delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
          if (!live) return;
          sendPackets(packets);
          const now = performance.now();
          const duration = pcm.byteLength * 1000 / (SAMPLE_RATE * 2);
          nextSendAt = Math.max(nextSendAt, now - 20) + duration;
        })
        .catch((error: Error) => failConnection(error))
        .finally(() => { queuedBytes -= pcm.byteLength; });
    },
    async finish() {
      if (!pcmBytes) throw new Error('录音太短，请按住说话后再松开');
      await pending;
      if (live) {
        sendPackets(await codec.finish(session.id));
        if (live) socket.send(JSON.stringify({ type: 'finish' }));
      }
      const timer = setTimeout(() => failConnection(new Error('等待语音转写超时')), 25000);
      try {
        const result = await final;
        if ('error' in result) throw result.error;
        return result.text;
      } finally {
        clearTimeout(timer);
      }
    },
    dispose,
  };
}

function makeWaveHeader(pcmBytes: number) {
  const header = new Uint8Array(WAV_HEADER_BYTES);
  const view = new DataView(header.buffer);
  header.set([82, 73, 70, 70], 0); // RIFF
  view.setUint32(4, pcmBytes + 36, true);
  header.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  header.set([100, 97, 116, 97], 36); // data
  view.setUint32(40, pcmBytes, true);
  return header;
}

function resampleToMono16k() {
  let phase = 0;
  let sum = 0;
  let total = 0;
  return ({ data, channels, sampleRate }: AudioStreamBuffer) => {
    if (sampleRate === SAMPLE_RATE && channels === 1) return new Uint8Array(data);
    const input = new Int16Array(data);
    const output = new Int16Array(Math.ceil(input.length / channels * SAMPLE_RATE / sampleRate));
    let count = 0;
    for (let index = 0; index < input.length; index += channels) {
      const sample = channels === 1 ? input[index] : (input[index] + input[index + 1]) / 2;
      sum += sample;
      total++;
      phase += SAMPLE_RATE;
      while (phase >= sampleRate) {
        output[count++] = total ? sum / total : sample;
        phase -= sampleRate;
        sum = 0;
        total = 0;
      }
    }
    return new Uint8Array(output.buffer, 0, count * 2);
  };
}
