import type { AudioStreamBuffer } from 'expo-audio';
import { getRandomValues } from 'expo-crypto';
import { Platform } from 'react-native';
import { createOpusSession } from '../opus-session';
import { resampleToMono16k } from '../pcm';
import { createDoubaoTransport } from './doubao';
import { createDirectIdentityStore } from './identity';
import { IncompleteAudioError, type DirectOptions, type DirectTransport } from './transport';
import { createWetypeTransport } from './wetype';

// Adapter between the composer's raw PCM and a provider transport. It owns
// resampling, Opus encoding, backpressure and teardown, so transports stay
// protocol-only and the composer keeps a single capture shape.
const SAMPLE_RATE = 16000;
const FRAME_MS = 20;
// Audio recorded before the upstream accepts input, and while the encoder is
// behind. Bounded so a stalled connection cannot grow without limit.
const MAX_PENDING_PCM_BYTES = SAMPLE_RATE * 2 * 20;
const READY_TIMEOUT_MS = 15_000;
// Finalization allowance mirrors the upstream pacing: a longer recording needs
// proportionally longer to drain. 10s base, plus runtime, capped so a stuck
// provider still fails in bounded time.
const FINISH_TIMEOUT_BASE_MS = 10_000;
const FINISH_TIMEOUT_MAX_MS = 60_000;

export type DirectProvider = 'wetype' | 'doubao-ime';

/** Splits a packed packet buffer into individual Opus frames. */
function packets(buffer: ArrayBuffer | null) {
  if (!buffer) return [];
  const frames = new DataView(buffer);
  const out: Uint8Array[] = [];
  for (let offset = 0; offset < frames.byteLength;) {
    if (offset + 2 > frames.byteLength) break;
    const length = frames.getUint16(offset, true);
    offset += 2;
    if (offset + length > frames.byteLength) break;
    // Copy: the native buffer is released once this call returns.
    out.push(new Uint8Array(buffer.slice(offset, offset + length)));
    offset += length;
  }
  return out;
}

export type DirectCaptureOptions = {
  provider: DirectProvider;
  sessionID: string;
  duration: number;
  signal: AbortSignal;
  origin: string;
  userID: string;
  /** Stops recording. Any partial text is for the draft only. */
  fail: (error: Error, partial?: string) => void;
  /** At most one snapshot per distinct cumulative text. */
  onSnapshot?: (text: string) => void;
};

export function directIdentityStore(options: Pick<DirectCaptureOptions, 'provider' | 'origin' | 'userID'>) {
  return createDirectIdentityStore(options.provider, options.origin, options.userID);
}

/**
 * Builds a capture that streams straight to the provider. Resolves once the
 * upstream can accept audio; rejects when the handshake fails, so the caller
 * reports a clear error instead of relaying through DEEIX.
 */
export async function createDirectCapture(options: DirectCaptureOptions) {
  if (Platform.OS !== 'android') throw new Error('此设备暂不支持语音直连');
  if (options.signal.aborted) throw new Error('录音已取消');
  const encoder = createOpusSession();
  if (!encoder) throw new Error('此设备无法使用站点选用的语音直连服务');

  const identity = directIdentityStore(options);
  const startupController = new AbortController();
  const shared: DirectOptions = {
    sessionID: options.sessionID, signal: startupController.signal, randomBytes,
    scope: `${options.provider}|${options.origin}|${options.userID}`,
    onInterrupted: failCapture,
  };

  let disposed = false;
  let cancelled = false;
  let failure: Error | undefined;
  let interrupt!: (error: Error) => void;
  const interrupted = new Promise<never>((_, reject) => { interrupt = reject; });
  let latestSnapshot = '';
  let transport: DirectTransport;
  const pendingPCM: Uint8Array[] = [];
  let totalFrames = 0;
  let pendingBytes = 0;
  let encoding: Promise<void> | undefined;
  let pcmBytes = 0;

  const maxPCMBytes = Math.floor(options.duration * SAMPLE_RATE / 1000) * 2;
  const pcmToMono16k = resampleToMono16k();

  const closeCapture = (reason?: Error) => {
    if (disposed) return;
    disposed = true;
    options.signal.removeEventListener('abort', onAbort);
    encoder.dispose();
    pendingPCM.length = 0;
    if (reason) {
      interrupt(reason);
      startupController.abort();
    }
    transport?.close();
  };

  function onAbort() {
    cancelled = true;
    closeCapture(new Error('录音已取消'));
  }

  const openTransport = async () => {
    const opened = options.provider === 'wetype'
      ? await createWetypeTransport({ ...shared, identity })
      : await createDoubaoTransport({ ...shared, identity });
    if (disposed) {
      opened.close();
      throw failure ?? new Error('录音已取消');
    }
    transport = opened;
    await opened.ready;
    opened.onSnapshot = (text) => {
      if (disposed) return;
      latestSnapshot = text;
      options.onSnapshot?.(text);
    };
  };

  options.signal.addEventListener('abort', onAbort, { once: true });
  const codecOpen = encoder.open('设备编码器不可用，请重试');
  const transportOpen = openTransport().catch((cause) => { throw mapHandshakeError(cause, options.signal); });
  let readyTimer: ReturnType<typeof setTimeout> | undefined;
  let codecTimer: ReturnType<typeof setTimeout> | undefined;
  const handshakeTimeout = new Promise<never>((_, reject) => {
    readyTimer = setTimeout(() => reject(new Error('连接语音服务超时，请重试')), READY_TIMEOUT_MS);
  });
  const codecTimeout = new Promise<never>((_, reject) => {
    codecTimer = setTimeout(() => reject(new Error('设备编码器启动超时，请重试')), READY_TIMEOUT_MS);
  });
  try {
    await Promise.race([
      Promise.all([
        Promise.race([transportOpen, handshakeTimeout]).finally(() => clearTimeout(readyTimer)),
        Promise.race([codecOpen, codecTimeout]).finally(() => clearTimeout(codecTimer)),
      ]),
      interrupted,
    ]);
    if (failure) throw failure;
    if (options.signal.aborted) throw new Error('录音已取消');
  } catch (cause) {
    closeCapture(failure ?? mapHandshakeError(cause, options.signal));
    throw failure ?? cause;
  } finally {
    clearTimeout(readyTimer);
    clearTimeout(codecTimer);
  }
  const send = (frame: Uint8Array) => {
    transport.push(frame);
    totalFrames++;
  };

  // Encoding is serialized: MediaCodec drains in order and the provider expects
  // ascending packets. A rejection stops the pipeline once.
  const encode = async () => {
    try {
      while (!disposed) {
        const pcm = pendingPCM.shift();
        if (!pcm) break;
        const encoded = await encoder.encode(pcm);
        pendingBytes -= pcm.byteLength;
        for (const frame of packets(encoded)) {
          if (disposed) return;
          send(frame);
        }
      }
    } catch (cause) {
      failCapture(cause);
    } finally {
      encoding = undefined;
    }
  };

  function failCapture(cause: unknown, partial = latestSnapshot) {
    if (disposed || options.signal.aborted) return;
    failure = cause instanceof Error ? cause : new Error('语音识别失败，请重试');
    closeCapture(failure);
    options.fail(failure, partial);
  }

  /** Waits until the encoder pipeline is drained, then flushes the tail. */
  const settle = async () => {
    await encoding;
    if (disposed) return;
    for (const frame of packets(await encoder.finish())) {
      if (disposed) return;
      try {
        send(frame);
      } catch (cause) {
        const error = cause instanceof IncompleteAudioError ? cause : new Error('录音末尾传输失败，本段未能完整转写');
        failCapture(error);
        throw error;
      }
    }
  };

  const finishOnce = async () => {
    const timer = setTimeout(() => failCapture(new Error('等待语音转写超时')), finishTimeoutMs(totalFrames));
    try {
      return await Promise.race([transport.finish(), interrupted]);
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    duration: options.duration,
    push(buffer: AudioStreamBuffer) {
      if (disposed || pcmBytes >= maxPCMBytes) return;
      const pcm = pcmToMono16k(buffer);
      const block = pcm.subarray(0, maxPCMBytes - pcmBytes);
      if (!block.byteLength) return;
      if (pendingBytes + block.byteLength > MAX_PENDING_PCM_BYTES) {
        failCapture(new Error('设备或网络处理语音过慢，请重新录制'));
        return;
      }
      pcmBytes += block.byteLength;
      pendingBytes += block.byteLength;
      pendingPCM.push(block);
      encoding ??= encode();
    },
    stop() {
      // The composer only stops feeding; recording length stays authoritative.
    },
    async finish() {
      try {
        if (failure) throw failure;
        if (!pcmBytes) throw new Error('录音太短，请再说一次');
        await Promise.race([settle(), interrupted]);
        if (failure) throw failure;
        if (disposed || options.signal.aborted) return '';
        if (!totalFrames) throw new Error('音频编码未产生可转写的录音');
        const text = await finishOnce();
        if (failure) throw failure;
        return cancelled || options.signal.aborted ? '' : text;
      } catch (error) {
        if (cancelled || options.signal.aborted) return '';
        throw failure ?? error;
      } finally {
        closeCapture();
      }
    },
    dispose: onAbort,
  };
}

function finishTimeoutMs(frames: number) {
  // Upstream needs roughly the recording duration again to finalize; the base
  // covers the normal case and the cap bounds a stuck provider.
  return Math.min(FINISH_TIMEOUT_MAX_MS, FINISH_TIMEOUT_BASE_MS + frames * FRAME_MS / 10);
}

function mapHandshakeError(cause: unknown, signal: AbortSignal) {
  if (signal.aborted) return new Error('录音已取消');
  if (!(cause instanceof Error)) return new Error('无法连接语音服务，请重试');
  return cause;
}

function randomBytes(length: number) {
  return getRandomValues(new Uint8Array(length));
}
