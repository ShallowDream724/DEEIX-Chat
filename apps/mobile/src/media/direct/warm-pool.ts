// One authenticated WeType connection kept between recordings so the next one
// skips the ~400 ms key exchange. The pool is deliberately dumb: it stores an
// opaque value with the scope it belongs to and closes it when the idle window
// ends. Only the transport knows what a connection is.
//
// Scope is provider plus account: the shared secret and issued UIN belong to one
// user, so borrowing across accounts would mix credentials.
//
// There is exactly one slot per process. Keeping more would need liveness
// probing to pick between them, and recordings are long enough apart that the
// extra win is not worth the bookkeeping.
import type { Connection } from './socket';

const TTL_MS = 60_000;

/** What a warmed WeType connection has to carry to be worth keeping. */
export type WetypeSession = {
  socket: Connection;
  shared: Uint8Array;
  /** Carried over so task ids keep ascending across sessions. */
  counter: { next: (command: number) => number };
};

type Slot = { value: unknown; close: () => void; at: number; scope: string };

let slot: Slot | undefined;
let expiry: ReturnType<typeof setTimeout> | undefined;

function drop() {
  clearTimeout(expiry);
  expiry = undefined;
  const held = slot;
  slot = undefined;
  safeClose(held);
}

function safeClose(held: Slot | undefined) {
  try {
    held?.close();
  } catch {
    // The peer may already be gone; closing is best effort.
  }
}

function armed() {
  clearTimeout(expiry);
  expiry = setTimeout(drop, TTL_MS);
}

/**
 * Removes and returns the warmed value. A value from another scope is closed on
 * the spot, so a stale one can never be borrowed by the wrong account.
 *
 * Liveness is the caller's business: the pool only knows about scopes and time,
 * so a transport decides what "still usable" means for its own connection.
 */
export function takeWarmed<T>(scope: string): T | undefined {
  const held = slot;
  if (!held) return undefined;
  slot = undefined;
  clearTimeout(expiry);
  expiry = undefined;
  if (held.scope !== scope || Date.now() - held.at > TTL_MS) {
    safeClose(held);
    return undefined;
  }
  return held.value as T;
}

/** Stores a connection for the next recording, closing whatever was there. */
export function keepWarmed(value: unknown, scope: string, close: () => void) {
  drop();
  slot = { value, close, at: Date.now(), scope };
  armed();
}

/** Drops anything warmed and closes it. Used on background and on sign-out. */
export function clearWarmed() {
  drop();
}
