import { bytesToHex } from './bytes';
import type { Connection } from './socket';

export const REJECTED = '语音服务拒识了本机设备';

export class IncompleteAudioError extends Error {
  constructor() { super('这段录音未能完整转写，请重新录制'); }
}

/** HTTP-style failures describe the request, not the identity of the microphone or device. */
export function providerStatusError(status: number, fallback: string): Error {
  if (status === 401 || status === 403) return new Error('语音服务未授权本次请求');
  if (status === 429) return new Error('语音请求过于频繁，请稍后重试');
  if (status >= 500 && status < 600) return new Error('语音服务暂不可用，请稍后重试');
  return new Error(fallback);
}

// Shared surface for both direct channels. A transport resolves once the
// provider can accept audio, reports cumulative snapshots for the draft, and
// yields exactly one final string. Everything else (buffering, limits, error
// mapping) lives in the capture adapter so transports stay protocol-only.
export type DirectTransport = {
  /** Resolves once the provider accepts audio; rejects on handshake failure. */
  ready: Promise<void>;
  /** Queues one 20 ms Opus packet. */
  push: (packet: Uint8Array) => void;
  /** Flushes the tail and resolves with the final whole-utterance text. */
  finish: () => Promise<string>;
  /** Releases the connection; safe to call repeatedly. */
  close: () => void;
  /** Latest cumulative snapshot for the in-progress draft. */
  onSnapshot: (text: string) => void;
};

export type DirectOptions = {
  /** Per-attempt identifier; providers scope results by it. */
  sessionID: string;
  signal: AbortSignal;
  randomBytes: (length: number) => Uint8Array;
  /** Reports an established session's failure once with its latest cumulative transcript. */
  onInterrupted?: (error: Error, partial: string) => void;
  /**
   * Provider plus account. Only identifies which warmed connection may be
   * borrowed, so it must not contain anything that varies per attempt.
   */
  scope: string;
};

/** Long-lived device identity that upstream issues once per account. */
export type DirectIdentity = { deviceID: string; uin?: string };

export type DirectIdentityPort = {
  load: () => Promise<DirectIdentity | undefined>;
  save: (identity: DirectIdentity) => Promise<void>;
  reject: () => Promise<boolean>;
};

/** Sends one protobuf frame. Synchronous wrappers are lifted so callers can await. */
export function send(socket: Connection, bytes: Uint8Array) {
  return Promise.resolve().then(() => socket.send(bytes));
}

export function hex(bytes: Uint8Array) {
  return bytesToHex(bytes);
}

