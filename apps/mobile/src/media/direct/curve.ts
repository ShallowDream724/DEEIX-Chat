import { bigIntToBytes, bytesToBigInt, concatBytes } from './bytes';

// secp128r1 is not shipped by the platform crypto module nor by common curve
// libraries, so the arithmetic is local. Only the affine operations the WeType
// handshake needs are implemented; there is no general-purpose API here.
export type Point = { x: bigint; y: bigint };

export const P = 0xfffffffdffffffffffffffffffffffffn;
export const A = 0xfffffffdfffffffffffffffffffffffcn;
export const B = 0xe87579c11079f43dd824993c2cee5ed3n;
export const N = 0xfffffffe0000000075a30d1b9038a115n;
const GX = 0x161ff7528b899b2d0c28607ca52c5b86n;
const GY = 0xcf5ac8395bafeb13c02da292dded7a83n;
export const G: Point = { x: GX, y: GY };

const COORD_BYTES = 16;

export function mod(value: bigint, m = P): bigint {
  const result = value % m;
  return result < 0n ? result + m : result;
}

export function invert(value: bigint, m = P): bigint {
  // Extended Euclid, keeping the invariant r_i === s_i * value (mod m).
  let r0 = m;
  let r1 = mod(value, m);
  if (r1 === 0n) throw new RangeError('not invertible');
  let s0 = 0n;
  let s1 = 1n;
  while (r1 !== 0n) {
    const quotient = r0 / r1;
    [r0, r1] = [r1, r0 - quotient * r1];
    [s0, s1] = [s1, s0 - quotient * s1];
  }
  if (r0 !== 1n) throw new RangeError('not invertible');
  return mod(s0, m);
}

export function isOnCurve(point: Point) {
  if (point.x >= P || point.y >= P || point.x < 0n || point.y < 0n) return false;
  const left = mod(point.y * point.y);
  const right = mod(point.x * point.x * point.x + A * point.x + B);
  return left === right;
}

const IDENTITY: Point = { x: 0n, y: 0n };

const isIdentity = (point: Point) => point.x === 0n && point.y === 0n;

export function add(p1: Point, p2: Point): Point {
  // (0,0) is not on the curve, so the affine formulas cannot absorb it.
  if (isIdentity(p1)) return p2;
  if (isIdentity(p2)) return p1;
  if (p1.x === p2.x) {
    if (mod(p1.y + p2.y) === 0n) return IDENTITY;
    const slope = mod((3n * p1.x * p1.x + A) * invert(2n * p1.y));
    const x = mod(slope * slope - 2n * p1.x);
    return { x, y: mod(slope * (p1.x - x) - p1.y) };
  }
  const slope = mod((p2.y - p1.y) * invert(p2.x - p1.x));
  const x = mod(slope * slope - p1.x - p2.x);
  return { x, y: mod(slope * (p1.x - x) - p1.y) };
}

export function multiply(point: Point, scalar: bigint): Point {
  let result: Point = IDENTITY;
  let addend = point;
  let k = mod(scalar, N);
  while (k > 0n) {
    if (k & 1n) result = add(result, addend);
    addend = add(addend, addend);
    k >>= 1n;
  }
  return result;
}

export function randomScalar(randomBytes: (length: number) => Uint8Array): bigint {
  for (;;) {
    const candidate = bytesToBigInt(randomBytes(COORD_BYTES * 2));
    const scalar = candidate % N;
    if (scalar > 1n) return scalar;
  }
}

// Uncompressed SEC1 point, uppercase hex, as the WeType handshake expects.
export function encodePublic(point: Point) {
  return concatBytes(new Uint8Array([0x04]), bigIntToBytes(point.x, COORD_BYTES), bigIntToBytes(point.y, COORD_BYTES));
}

export function decodePublic(bytes: Uint8Array): Point | undefined {
  const expected = 1 + COORD_BYTES * 2;
  if (bytes.byteLength !== expected || bytes[0] !== 0x04) return undefined;
  const point = { x: bytesToBigInt(bytes.subarray(1, 1 + COORD_BYTES)), y: bytesToBigInt(bytes.subarray(1 + COORD_BYTES)) };
  return isOnCurve(point) ? point : undefined;
}

// WeType uses the 16-byte X coordinate, uppercase hex, as the shared secret.
export function deriveSharedX(privateScalar: bigint, peer: Point) {
  const shared = multiply(peer, privateScalar);
  if (shared.x === 0n && shared.y === 0n) throw new RangeError('degenerate shared point');
  return bigIntToBytes(shared.x, COORD_BYTES);
}
