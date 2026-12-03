import { requireOptionalNativeModule } from 'expo';
import type { AudioStreamBuffer } from 'expo-audio';
import { Platform } from 'react-native';
import { createDoubaoTransport } from './doubao';
import { createDirectIdentityStore } from './identity';
import { applyRejection, rejectionMessage } from './rejection';
import type { DirectIdentity, DirectIdentityPort, DirectOptions, DirectTransport } from './transport';
import { createWetypeTransport } from './wetype';

// Adapter between the composer's raw PCM and a provider transport. It owns
// resampling, Opus encoding, backpressure and teardown, so transports stay
// protocol-only and the composer keeps a single capture shape.
const SAMPLE_RATE = 16000;
const FRAME_MS = 20;
const FRAME_BYTES = SAMPLE_RATE / 50 * 2;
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
// A replay re-sends stored packets; beyond this the wait outweighs the benefit.
const MAX_REPLAY_FRAMES = 1500;
const REPLAY_PACE_MS = 5;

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
  const shared: DirectOptions = { sessionID: options.sessionID, signal: options.signal, randomBytes, scope: `${options.provider}|${options.origin}|${options.userID}` };

  let closed = false;
  let ready = false;
  let disposed = false;
  const pendingPCM: Uint8Array[] = [];
  const queue: Uint8Array[] = [];
  // Opus packets already handed to the transport. Kept only so a refused
  // identity can be retried once without re-recording: ~800 B/s against the
  // 32 KB/s the equivalent PCM would cost.
  let sentFrames: Uint8Array[] = [];
  let pendingBytes = 0;
  let pumping = false;
  let pcmBytes = 0;
  // Set only when a refusal is recognised, so the surfaced error is accurate
  // even though the raw upstream text is not user-facing.
  let thrownMessage: string | undefined;

  const maxPCMBytes = Math.floor(options.duration * SAMPLE_RATE / 1000) * 2;
  const pcmToMono16k = resampleToMono16k();

  const open = async (): Promise<DirectTransport> => {
    const transport = options.provider === 'wetype'
      ? await createWetypeTransport({ ...shared, identity })
      : await createDoubaoTransport({ ...shared, identity });
    transport.onSnapshot = (text) => {
      if (!closed && !disposed) options.onSnapshot?.(text);
    };
    return transport;
  };

  let transport: DirectTransport;
  try {
    transport = await open();
  } catch (cause) {
    throw mapHandshakeError(cause, options.signal);
  }

  const readyTimer = setTimeout(() => {
    if (ready || disposed) return;
    disposed = true;
    void codec.close(options.sessionID).catch(() => {});
    options.fail(new Error('连接语音服务超时，请重试'));
  }, READY_TIMEOUT_MS);
  if (!disposed) {
    clearTimeout(readyTimer);
    ready = true;
  }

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
    if (sentFrames.length < MAX_REPLAY_FRAMES) sentFrames.push(frame);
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
    clearTimeout(readyTimer);
    transport.close();
    void codec.close(options.sessionID).catch(() => {});
    options.fail(cause instanceof Error ? cause : new Error('语音识别失败，请重试'));
  };

  /** Waits until the encoder pipeline is drained, then flushes the tail. */
  const settle = async () => {
    while (pumping && !disposed) await new Promise((resolve) => setTimeout(resolve, 10));
    clearTimeout(readyTimer);
    if (disposed) return;
    for (const frame of packets(await codec.finish(options.sessionID))) {
      try {
        send(frame);
      } catch {
        break;
      }
    }
  };

  const finishOnce = async () => {
    const timer = setTimeout(() => failCapture(new Error('等待语音转写超时')), finishTimeoutMs(sentFrames.length));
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
      if (!pcmBytes) throw new Error('录音太短，请按住说话后再松开');
      await settle();
      // Cancelled while draining: nothing left to wait for.
      if (disposed) return '';
      try {
        return await finishOnce();
      } catch (error) {
        // A refused identity is worth one transparent retry: the packets are
        // already encoded, so replaying them costs no re-encode. Only a device
        // refusal qualifies, and `reject` enforces its own throttle.
        //
        // The retry starts a brand-new upstream session, so everything this
        // attempt displayed is discarded first: the preview restarts empty and
        // the replayed packets rebuild the same segment. Only this segment is
        // touched — earlier dictation already lives in the draft.
        const replaced = await retryAfterRejection(error);
        if (!replaced) throw thrownMessage ? new Error(thrownMessage) : error;
        // A cancel during the reconnect wins over the retry.
        if (disposed) return '';
        await replay();
        if (disposed) return '';
        return finishOnce();
      } finally {
        closed = true;
        disposed = true;
        // `transport` may have been replaced by a retry, so close whatever the
        // current one is rather than assuming it is the original.
        transport.close();
        void codec.close(options.sessionID).catch(() => {});
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(readyTimer);
      transport.close();
      pendingPCM.length = 0;
      queue.length = 0;
      // Keep `sentFrames` so a finish already in flight can still decide about
      // a retry; the array is small and the capture is dropped afterwards.
      void codec.close(options.sessionID).catch(() => {});
    },
  };

  /**
   * Decides whether the failure was an identity refusal and renews the stored
   * identity. Returns true only when a retry should actually run.
   */
  async function retryAfterRejection(error: unknown): Promise<boolean> {
    if (!sentFrames.length) return false;
    const reason = classify(error);
    if (!reason) return false;
    const outcome = await applyRejection(identity, { reason, producedText: false });
    if (!outcome.replaced) {
      // Throttled: keep the refusal message accurate instead of the raw one.
      thrownMessage = rejectionMessage(false);
      return false;
    }
    // The refused connection is unusable; release it before opening a new one so
    // its socket cannot linger behind the replacement.
    transport.close();
    try {
      transport = await open();
    } catch {
      return false;
    }
    // A retry starts a fresh upstream session, so the preview restarts too.
    options.onSnapshot?.('');
    return true;
  }

  async function replay() {
    for (const frame of sentFrames) {
      // A cancel mid-replay stops feeding the new session; the caller then sees
      // `disposed` and returns the empty transcript, which is the same outcome
      // as cancelling during normal transcription.
      if (disposed) return;
      try {
        transport.push(frame);
      } catch {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, REPLAY_PACE_MS));
    }
  }
}

// Only provider-side refusals qualify; a timeout or socket drop is transient.
function classify(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (/拒|拒绝/.test(message)) return 'provider-failed' as const;
  return undefined;
}

function finishTimeoutMs(frames: number) {
  // Upstream needs roughly the recording duration again to finalize; the base
  // covers the normal case and the cap bounds a stuck provider.
  return Math.min(FINISH_TIMEOUT_MAX_MS, FINISH_TIMEOUT_BASE_MS + frames * FRAME_MS / 10);
}

function mapHandshakeError(cause: unknown, signal: AbortSignal) {
  if (signal.aborted) return new Error('录音已取消');
  if (!(cause instanceof Error)) return new Error('无法连接语音服务，请重试');
  if (cause.message.includes('中断')) return new Error('语音连接已中断，请重试');
  return cause;
}

// SecureStore round trips are cheap but repeated per attempt; cache within the
// attempt so the handshake never re-reads the keychain twice.
function withCache(store: ReturnType<typeof createDirectIdentityStore>): DirectIdentityPort {
  let loaded: Promise<DirectIdentity | undefined> | undefined;
  return {
    load: () => loaded ??= store.load(),
    save: async (value) => { loaded = Promise.resolve(value); await store.save(value); },
    reject: store.reject,
  };
}

function randomBytes(length: number) {
  const bytes = new Uint8Array(length);
  // expo-crypto is unavailable in this module's tests, and Math.random is not
  // sufficient for the ECDH scalar, so prefer the platform CSPRNG.
  const source = globalThis.crypto;
  if (source?.getRandomValues) return source.getRandomValues(bytes);
  for (let index = 0; index < length; index++) bytes[index] = Math.floor(Math.random() * 256);
  return bytes;
}

function resampleToMono16k() {
  let phase = 0;
  let sum = 0;
  let total = 0;
  return ({ data, channels, sampleRate }: AudioStreamBuffer) => {
    if (sampleRate === SAMPLE_RATE && channels === 1) {
      return new Uint8Array(data).slice(0, Math.floor(data.byteLength / FRAME_BYTES) * FRAME_BYTES || data.byteLength);
    }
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
