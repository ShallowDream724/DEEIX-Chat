import { hexToBytes } from './bytes';
import { decodePublic, deriveSharedX, encodePublic, multiply, randomScalar, G, type Point } from './curve';

// Upper bound for the point multiplication during the handshake. A valid
// secp128r1 scalar is 128 bits, so anything longer is a malformed peer.
const MAX_PEER_HEX = 128 * 2 + 2;

export type Keypair = { privateScalar: bigint; publicHex: string };

export function createKeypair(randomBytes: (length: number) => Uint8Array): Keypair {
  const privateScalar = randomScalar(randomBytes);
  return { privateScalar, publicHex: encodeHex(encodePublic(multiply(G, privateScalar))) };
}

function encodeHex(bytes: Uint8Array) {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out.toUpperCase();
}

export function sharedSecretHex(kp: Keypair, peerPublicHex: string): Uint8Array {
  if (peerPublicHex.length < 2 || peerPublicHex.length > MAX_PEER_HEX) throw new RangeError('invalid peer public key length');
  const peer: Point | undefined = decodePublic(hexToBytes(peerPublicHex));
  if (!peer) throw new RangeError('invalid peer public key');
  return encodeUtf8Hex(deriveSharedX(kp.privateScalar, peer));
}

// The Go implementation upper-cases the shared X and uses those ASCII bytes as
// the AES key. Preserving that exact transform is required for interoperability.
function encodeUtf8Hex(bytes: Uint8Array) {
  return new Uint8Array(encodeHex(bytes).split('').map((character) => character.charCodeAt(0)));
}
