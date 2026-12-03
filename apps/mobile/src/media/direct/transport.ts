import { bytesToHex } from './bytes';
import type { Connection } from './socket';

/**
 * Message of the error thrown when the provider refused the device itself. The
 * capture adapter matches on it to decide whether a retry is worth it, so both
 * transports must use this exact string.
 */
export const REJECTED = '语音服务拒识了本机设备';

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
  /**
   * Provider plus account. Only identifies which warmed connection may be
   * borrowed, so it must not contain anything that varies per attempt.
   */
  scope: string;
};

/** Long-lived device identity that upstream issues once per account. */
export type DirectIdentity = { deviceID: string; uin?: string };

/**
 * Identity persistence handed to a transport. `reject` is called only when the
 * provider refuses the identity itself (not on network trouble) and resolves
 * false when the replacement throttle had not elapsed.
 */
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

