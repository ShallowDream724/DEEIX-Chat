// AES-CBC with PKCS#7 padding over 128/192/256-bit keys. The WeType transport
// uses the 32-character boot key and the 32-character hex shared secret as
// AES-256 keys, so all three sizes must work.
const BLOCK = 16;
const ROUNDS: Record<number, number> = { 16: 10, 24: 12, 32: 14 };

function expandKey(key: Uint8Array): { schedule: Uint8Array; rounds: number } {
  const rounds = ROUNDS[key.byteLength];
  if (!rounds) throw new RangeError('AES needs a 16, 24 or 32 byte key');
  const words = (rounds + 1) * 4;
  const schedule = new Uint8Array(words * 4);
  schedule.set(key);
  let generated = key.byteLength;
  let rcon = 1;
  const temp = new Uint8Array(4);
  while (generated < schedule.length) {
    temp.set(schedule.subarray(generated - 4, generated));
    if (generated % key.byteLength === 0) {
      const first = temp[0];
      temp[0] = SBOX[temp[1]] ^ rcon;
      temp[1] = SBOX[temp[2]];
      temp[2] = SBOX[temp[3]];
      temp[3] = SBOX[first];
      rcon = XTIME[rcon];
    } else if (key.byteLength === 32 && generated % key.byteLength === 16) {
      for (let index = 0; index < 4; index++) temp[index] = SBOX[temp[index]];
    }
    for (let index = 0; index < 4; index++) {
      schedule[generated] = schedule[generated - key.byteLength] ^ temp[index];
      generated++;
    }
  }
  return { schedule, rounds };
}

function encryptBlock(schedule: Uint8Array, rounds: number, input: Uint8Array, output: Uint8Array) {
  const state = new Uint8Array(16);
  for (let index = 0; index < 16; index++) state[index] = input[index] ^ schedule[index];
  for (let round = 1; round <= rounds; round++) {
    for (let index = 0; index < 16; index++) state[index] = SBOX[state[index]];
    shiftRows(state);
    if (round !== rounds) mixColumns(state);
    const offset = round * 16;
    for (let index = 0; index < 16; index++) state[index] ^= schedule[offset + index];
  }
  output.set(state);
}

function decryptBlock(schedule: Uint8Array, rounds: number, input: Uint8Array, output: Uint8Array) {
  const state = new Uint8Array(16);
  const last = rounds * 16;
  for (let index = 0; index < 16; index++) state[index] = input[index] ^ schedule[last + index];
  for (let round = rounds - 1; round >= 0; round--) {
    invShiftRows(state);
    for (let index = 0; index < 16; index++) state[index] = INV_SBOX[state[index]];
    const offset = round * 16;
    for (let index = 0; index < 16; index++) state[index] ^= schedule[offset + index];
    if (round !== 0) invMixColumns(state);
  }
  output.set(state);
}

const SHIFT = [0, 5, 10, 15, 4, 9, 14, 3, 8, 13, 2, 7, 12, 1, 6, 11];
const INV_SHIFT = [0, 13, 10, 7, 4, 1, 14, 11, 8, 5, 2, 15, 12, 9, 6, 3];

function shiftRows(state: Uint8Array) {
  const copy = state.slice();
  for (let index = 0; index < 16; index++) state[index] = copy[SHIFT[index]];
}

function invShiftRows(state: Uint8Array) {
  const copy = state.slice();
  for (let index = 0; index < 16; index++) state[index] = copy[INV_SHIFT[index]];
}

function mixColumns(state: Uint8Array) {
  for (let column = 0; column < 4; column++) {
    const offset = column * 4;
    const a = state[offset];
    const b = state[offset + 1];
    const c = state[offset + 2];
    const d = state[offset + 3];
    state[offset] = XTIME[a] ^ XTIME[b] ^ b ^ c ^ d;
    state[offset + 1] = a ^ XTIME[b] ^ XTIME[c] ^ c ^ d;
    state[offset + 2] = a ^ b ^ XTIME[c] ^ XTIME[d] ^ d;
    state[offset + 3] = XTIME[a] ^ a ^ b ^ c ^ XTIME[d];
  }
}

function invMixColumns(state: Uint8Array) {
  for (let column = 0; column < 4; column++) {
    const offset = column * 4;
    const a = state[offset];
    const b = state[offset + 1];
    const c = state[offset + 2];
    const d = state[offset + 3];
    state[offset] = MUL14[a] ^ MUL11[b] ^ MUL13[c] ^ MUL9[d];
    state[offset + 1] = MUL9[a] ^ MUL14[b] ^ MUL11[c] ^ MUL13[d];
    state[offset + 2] = MUL13[a] ^ MUL9[b] ^ MUL14[c] ^ MUL11[d];
    state[offset + 3] = MUL11[a] ^ MUL13[b] ^ MUL9[c] ^ MUL14[d];
  }
}

// AES in ECB mode with PKCS#7 padding, which is what the WeType transport uses:
// every 16-byte block is enciphered independently. Exported as encryptCBC /
// decryptCBC would be misleading, so the names carry the mode.
export function encryptECB(key: Uint8Array, plaintext: Uint8Array): Uint8Array {
  const { schedule, rounds } = expandKey(key);
  const padding = BLOCK - (plaintext.byteLength % BLOCK);
  const padded = new Uint8Array(plaintext.byteLength + padding);
  padded.set(plaintext);
  padded.fill(padding, plaintext.byteLength);
  const out = new Uint8Array(padded.byteLength);
  const block = new Uint8Array(BLOCK);
  for (let offset = 0; offset < padded.byteLength; offset += BLOCK) {
    encryptBlock(schedule, rounds, padded.subarray(offset, offset + BLOCK), block);
    out.set(block, offset);
  }
  return out;
}

export function decryptECB(key: Uint8Array, ciphertext: Uint8Array): Uint8Array {
  if (ciphertext.byteLength === 0 || ciphertext.byteLength % BLOCK !== 0) throw new RangeError('invalid ciphertext length');
  const { schedule, rounds } = expandKey(key);
  const out = new Uint8Array(ciphertext.byteLength);
  const block = new Uint8Array(BLOCK);
  for (let offset = 0; offset < ciphertext.byteLength; offset += BLOCK) {
    decryptBlock(schedule, rounds, ciphertext.subarray(offset, offset + BLOCK), block);
    out.set(block, offset);
  }
  const padding = out[out.byteLength - 1];
  if (padding < 1 || padding > BLOCK || padding > out.byteLength) throw new RangeError('invalid padding');
  for (let index = 1; index <= padding; index++) {
    if (out[out.byteLength - index] !== padding) throw new RangeError('invalid padding');
  }
  return out.subarray(0, out.byteLength - padding);
}

// Table generation keeps the field constants in one place. XTIME is the
// standard multiply-by-2 over GF(2^8); everything else derives from it.
const XTIME = new Uint8Array(256);
for (let value = 0; value < 256; value++) XTIME[value] = ((value << 1) ^ (value & 0x80 ? 0x1b : 0)) & 0xff;

function multiplyField(a: number, b: number) {
  let result = 0;
  let left = a;
  let right = b;
  while (right > 0) {
    if (right & 1) result ^= left;
    left = XTIME[left];
    right >>= 1;
  }
  return result & 0xff;
}

const MUL9 = new Uint8Array(256);
const MUL11 = new Uint8Array(256);
const MUL13 = new Uint8Array(256);
const MUL14 = new Uint8Array(256);
const SBOX = new Uint8Array(256);
const INV_SBOX = new Uint8Array(256);

for (let value = 0; value < 256; value++) {
  MUL9[value] = multiplyField(value, 9);
  MUL11[value] = multiplyField(value, 11);
  MUL13[value] = multiplyField(value, 13);
  MUL14[value] = multiplyField(value, 14);
}

{
  const inverse = new Uint8Array(256);
  for (let value = 1; value < 256; value++) {
    for (let candidate = 1; candidate < 256; candidate++) {
      if (multiplyField(value, candidate) === 1) {
        inverse[value] = candidate;
        break;
      }
    }
  }
  for (let value = 0; value < 256; value++) {
    const b = inverse[value];
    const substituted = (b ^ rotl(b, 1) ^ rotl(b, 2) ^ rotl(b, 3) ^ rotl(b, 4) ^ 0x63) & 0xff;
    SBOX[value] = substituted;
    INV_SBOX[substituted] = value;
  }
}

function rotl(value: number, shift: number) {
  return ((value << shift) | (value >> (8 - shift))) & 0xff;
}
