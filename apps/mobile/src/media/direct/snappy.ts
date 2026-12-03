// Snappy block format. The WeType uplink only needs literal-only encoding; the
// downlink is produced by the server and can use any copy tag, so decoding
// handles all four tag types and validates the declared bound before allocating.

const MAX_DECODED_BYTES = 4 << 20;

function appendUvarint(out: number[], value: number) {
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  out.push(rest);
}

export function snappyEncode(input: Uint8Array): Uint8Array {
  const out: number[] = [];
  appendUvarint(out, input.byteLength);
  for (let offset = 0; offset < input.byteLength;) {
    const length = Math.min(60, input.byteLength - offset);
    out.push((length - 1) << 2);
    for (let index = 0; index < length; index++) out.push(input[offset + index]);
    offset += length;
  }
  return Uint8Array.from(out);
}

function readUvarint(input: Uint8Array, start: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let index = start;
  for (;;) {
    if (index >= input.byteLength) throw new RangeError('truncated snappy length');
    const byte = input[index++];
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: value >>> 0, next: index };
    shift += 7;
    if (shift > 28) throw new RangeError('snappy length overflow');
  }
}

export function snappyDecode(input: Uint8Array): Uint8Array {
  const { value: size, next } = readUvarint(input, 0);
  if (size > MAX_DECODED_BYTES) throw new RangeError('snappy output too large');
  const out = new Uint8Array(size);
  let written = 0;
  let index = next;
  while (index < input.byteLength) {
    const tag = input[index++];
    const kind = tag & 3;
    if (kind === 0) {
      let length = tag >> 2;
      if (length >= 60) {
        const width = length - 59;
        if (index + width > input.byteLength) throw new RangeError('truncated snappy literal length');
        length = 0;
        for (let byte = 0; byte < width; byte++) length |= input[index + byte] << (8 * byte);
        index += width;
      }
      length += 1;
      if (index + length > input.byteLength || written + length > size) throw new RangeError('snappy literal overrun');
      out.set(input.subarray(index, index + length), written);
      index += length;
      written += length;
      continue;
    }
    let length: number;
    let offset: number;
    if (kind === 1) {
      if (index >= input.byteLength) throw new RangeError('truncated snappy copy');
      length = ((tag >> 2) & 0x7) + 4;
      offset = ((tag >> 5) << 8) | input[index];
      index += 1;
    } else if (kind === 2) {
      if (index + 2 > input.byteLength) throw new RangeError('truncated snappy copy');
      length = (tag >> 2) + 1;
      offset = input[index] | (input[index + 1] << 8);
      index += 2;
    } else {
      if (index + 4 > input.byteLength) throw new RangeError('truncated snappy copy');
      length = (tag >> 2) + 1;
      offset = (input[index] | (input[index + 1] << 8) | (input[index + 2] << 16) | (input[index + 3] << 24)) >>> 0;
      index += 4;
    }
    if (offset === 0 || offset > written || written + length > size) throw new RangeError('snappy copy overrun');
    // Copies may overlap their own output, so this must be byte-by-byte.
    for (let count = 0; count < length; count++) {
      out[written] = out[written - offset];
      written++;
    }
  }
  if (written !== size) throw new RangeError('snappy size mismatch');
  return out;
}
