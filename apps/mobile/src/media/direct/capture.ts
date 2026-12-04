import { requireOptionalNativeModule } from 'expo';
import type { AudioStreamBuffer } from 'expo-audio';
import { getRandomValues } from 'expo-crypto';
import { Platform } from 'react-native';
import { resampleToMono16k } from '../pcm';
import { createDoubaoTransport } from './doubao';
import { createDirectIdentityStore } from './identity';
import { IncompleteAudioError, REJECTED, type DirectIdentity, type DirectIdentityPort, type DirectOptions, type DirectTransport } from './transport';
import { createWetypeTransport } from './wetype';

// Adapter between the composer's raw PCM and a provider transport. It owns
// resampling, Opus encoding, backpressure and teardown, so transports stay
// protocol-only and the composer keeps a single capture shape.
const SAMPLE_RATE = 16000;
const FRAME_MS = 20;
// Audio recorded before the upstream accepts input, and while the encoder is
// behind. Bounded so a stalled connection cannot grow without limit.
const MAX_PENDING_PCM_BYTES = SAMPLE_RATE * 2 * 20;
const MAX_QUEUED_FRAMES = 24;
const READY_TIMEOUT_MS = 15_000;
// Finalization allowance mirrors the upstream pacing: a longer recording needs
// proportionally longer to drain. 10s base, plus runtime, capped so a stuck
// provider still fails in bounded time.
const FINISH_TIMEOUT_BASE_MS = 10_000;
const FINISH_TIMEOUT_MAX_MS = 60_000;

export type DirectProvider = 'wetype' | 'doubao-ime';

type OpusModule = {
  open(id: string): Promise<void>;
  encode(id: string, pcm: Uint8Array): Promise<ArrayBuffer | null>;
  finish(id: string): Promise<ArrayBuffer | null>;
  close(id: string): Promise<void>;
};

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
  /** Called once with the final text; failures go through here too. */
  fail: (error: Error) => void;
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
  const codec = requireOptionalNativeModule<OpusModule>('DeeixOpus');
  if (!codec) throw new Error('此设备无法使用站点选用的语音直连服务');

  const identity = withCache(directIdentityStore(options));
  const startupController = new AbortController();
  const shared: DirectOptions = { sessionID: options.sessionID, signal: startupController.signal, randomBytes, scope: `${options.provider}|${options.origin}|${options.userID}` };

  let closed = false;
  let ready = false;
  let disposed = false;
  let cancelled = false;
  let failure: Error | undefined;
  let latestSnapshot = '';
  const pendingPCM: Uint8Array[] = [];
  const queue: Uint8Array[] = [];
  let totalFrames = 0;
  let pendingBytes = 0;
  let pumping = false;
  let pcmBytes = 0;

  const maxPCMBytes = Math.floor(options.duration * SAMPLE_RATE / 1000) * 2;
  const pcmToMono16k = resampleToMono16k();

  const open = async (): Promise<DirectTransport> => {
    const transport = options.provider === 'wetype'
      ? await createWetypeTransport({ ...shared, identity })
      : await createDoubaoTransport({ ...shared, identity });
    try { await transport.ready; } catch (error) { transport.close(); throw error; }
    transport.onSnapshot = (text) => {
      if (closed || disposed) return;
      latestSnapshot = text;
      options.onSnapshot?.(text);
    };
    return transport;
  };

  let abandoned = false;
  const closeCodec = () => { void codec.close(options.sessionID).catch(() => {}); };
  const onAbort = () => { abandoned = true; startupController.abort(); closeCodec(); };
  options.signal.addEventListener('abort', onAbort, { once: true });
  const codecOpen = codec.open(options.sessionID).then(() => {
    if (abandoned || options.signal.aborted) closeCodec();
  }, () => { throw new Error('设备编码器不可用，请重试'); });
  const openWithRetry = async () => {
    try { return await open(); }
    catch (cause) {
      if (abandoned || options.signal.aborted || !(cause instanceof Error) || cause.message !== REJECTED || !(await identity.reject()) || abandoned || options.signal.aborted) throw cause;
      return open();
    }
  };
  const transportOpen = openWithRetry().then((value) => {
    if (abandoned || options.signal.aborted) value.close();
    return value;
  }, (cause) => { throw mapHandshakeError(cause, options.signal); });
  let readyTimer: ReturnType<typeof setTimeout>;
  let codecTimer: ReturnType<typeof setTimeout>;
  const handshakeTimeout = new Promise<never>((_, reject) => {
    readyTimer = setTimeout(() => reject(new Error('连接语音服务超时，请重试')), READY_TIMEOUT_MS);
  });
  const codecTimeout = new Promise<never>((_, reject) => {
    codecTimer = setTimeout(() => reject(new Error('设备编码器启动超时，请重试')), READY_TIMEOUT_MS);
  });
  let transport: DirectTransport;
  try {
    if (options.signal.aborted) onAbort();
    [transport] = await Promise.all([
      Promise.race([transportOpen, handshakeTimeout]).finally(() => clearTimeout(readyTimer)),
      Promise.race([codecOpen, codecTimeout]).finally(() => clearTimeout(codecTimer)),
    ]);
    if (options.signal.aborted) throw new Error('录音已取消');
  } catch (cause) {
    abandoned = true;
    startupController.abort();
    closeCodec();
    void transportOpen.then((value) => value.close(), () => {});
    throw cause;
  } finally {
    clearTimeout(readyTimer!);
    clearTimeout(codecTimer!);
    if (abandoned) options.signal.removeEventListener('abort', onAbort);
  }
  ready = true;

  const enqueue = (frame: Uint8Array) => {
    if (queue.length >= MAX_QUEUED_FRAMES) {
      // The encoder is several seconds ahead of the socket; surface it rather
      // than drop audio silently.
      failCapture(new Error('设备或网络处理语音过慢，请重新录制'));
      return;
    }
    queue.push(frame);
  };

  const send = (frame: Uint8Array) => {
    transport.push(frame);
    totalFrames++;
  };

  // Encoding is serialized: MediaCodec drains in order and the provider expects
  // ascending packets. A rejection stops the pipeline once.
  const encode = async () => {
    if (pumping) return;
    pumping = true;
    try {
      while (!disposed && (ready || pendingPCM.length)) {
        const frames = ready ? queue.splice(0, queue.length) : [];
        for (const frame of frames) {
          try {
            send(frame);
          } catch (cause) {
            failCapture(cause);
            return;
          }
        }
        const pcm = pendingPCM.shift();
        if (!pcm) break;
        pendingBytes -= pcm.byteLength;
        for (const frame of packets(await codec.encode(options.sessionID, pcm))) enqueue(frame);
        if (disposed) return;
      }
    } catch (cause) {
      failCapture(cause);
    } finally {
      pumping = false;
    }
  };

  const failCapture = (cause: unknown) => {
    if (disposed) return;
    disposed = true;
    failure = cause instanceof Error ? cause : new Error('语音识别失败，请重试');
    options.signal.removeEventListener('abort', onAbort);
    clearTimeout(readyTimer);
    transport.close();
    void codec.close(options.sessionID).catch(() => {});
    if (!(failure instanceof IncompleteAudioError && latestSnapshot)) options.fail(failure);
  };

  /** Waits until the encoder pipeline is drained, then flushes the tail. */
  const settle = async () => {
    while (pumping && !disposed) await new Promise((resolve) => setTimeout(resolve, 10));
    clearTimeout(readyTimer);
    if (disposed) return;
    for (const frame of packets(await codec.finish(options.sessionID))) {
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
      return await transport.finish();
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
      void encode();
    },
    stop() {
      // The composer only stops feeding; recording length stays authoritative.
    },
    async finish() {
      if (!pcmBytes) throw new Error('录音太短，请再说一次');
      try {
        try { await settle(); } catch (cause) {
          if (!(cause instanceof IncompleteAudioError && latestSnapshot)) throw cause;
        }
        if (cancelled || options.signal.aborted) return '';
        if (failure instanceof IncompleteAudioError && latestSnapshot) return `${latestSnapshot}（转写可能不完整）`;
        if (failure) throw failure;
        if (disposed) return '';
        if (!totalFrames) throw new Error('音频编码未产生可转写的录音');
        return await finishOnce();
      } catch (error) {
        if (cancelled || options.signal.aborted) return '';
        if (failure instanceof IncompleteAudioError && latestSnapshot) return `${latestSnapshot}（转写可能不完整）`;
        if (failure) throw failure;
        throw error;
      } finally {
        closed = true;
        disposed = true;
        options.signal.removeEventListener('abort', onAbort);
        transport.close();
        void codec.close(options.sessionID).catch(() => {});
      }
    },
    dispose() {
      cancelled = true;
      if (disposed) return;
      disposed = true;
      options.signal.removeEventListener('abort', onAbort);
      clearTimeout(readyTimer);
      transport.close();
      pendingPCM.length = 0;
      queue.length = 0;
      void codec.close(options.sessionID).catch(() => {});
    },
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

// SecureStore round trips are cheap but repeated per attempt; cache within the
// attempt so the handshake never re-reads the keychain twice.
function withCache(store: ReturnType<typeof createDirectIdentityStore>): DirectIdentityPort {
  let loaded: Promise<DirectIdentity | undefined> | undefined;
  return {
    load: () => loaded ??= store.load(),
    save: async (value) => { loaded = Promise.resolve(value); await store.save(value); },
    reject: async () => { const rejected = await store.reject(); if (rejected) loaded = undefined; return rejected; },
  };
}

function randomBytes(length: number) {
  return getRandomValues(new Uint8Array(length));
}
