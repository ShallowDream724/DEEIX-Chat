// Minimal protocol buffer wire format, matching the field numbering used by the
// input-method transports. Only varint and length-delimited fields occur.
const WIRE_VARINT = 0;
const WIRE_BYTES = 2;
const MAX_FIELDS = 10_000;
const MAX_MESSAGE_BYTES = 4 << 20;

export type Field = { number: number; value?: number; data?: Uint8Array };

export class ProtoWriter {
  private readonly out: number[] = [];

  varint(field: number, value: number): this {
    this.tag(field, WIRE_VARINT);
    appendVarint(this.out, value);
    return this;
  }

  bytes(field: number, data: Uint8Array): this {
    this.tag(field, WIRE_BYTES);
    appendVarint(this.out, data.byteLength);
    for (const byte of data) this.out.push(byte);
    return this;
  }

  string(field: number, value: string): this {
    return this.bytes(field, encodeUtf8(value));
  }

  message(field: number, nested: ProtoWriter): this {
    return this.bytes(field, nested.finish());
  }

  private tag(field: number, wire: number) {
    appendVarint(this.out, (field << 3) | wire);
  }

  finish(): Uint8Array {
    return Uint8Array.from(this.out);
  }
}

function appendVarint(out: number[], value: number) {
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80);
    // The low seven bits fit a bitwise operation, but a saved UIN can exceed 32 bits.
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
}

export function encodeUtf8(value: string): Uint8Array {
  const out: number[] = [];
  for (const byte of new TextEncoder().encode(value)) out.push(byte);
  return Uint8Array.from(out);
}

export function decodeUtf8(bytes: Uint8Array | undefined): string {
  return bytes ? new TextDecoder().decode(bytes) : '';
}

export function parseProto(input: Uint8Array): Field[] {
  if (input.byteLength > MAX_MESSAGE_BYTES) throw new RangeError('protobuf message too large');
  const fields: Field[] = [];
  let index = 0;
  while (index < input.byteLength) {
    const tag = readVarint(input, index);
    index = tag.next;
    const number = Math.floor(tag.value / 8);
    const wire = tag.value & 7;
    if (number === 0) throw new RangeError('protobuf field number 0');
    if (wire === WIRE_VARINT) {
      const value = readVarint(input, index);
      index = value.next;
      fields.push({ number, value: value.value });
    } else if (wire === WIRE_BYTES) {
      const length = readVarint(input, index);
      index = length.next;
      if (index + length.value > input.byteLength) throw new RangeError('truncated protobuf field');
      fields.push({ number, data: input.subarray(index, index + length.value) });
      index += length.value;
    } else if (wire === 1) {
      index += 8;
    } else if (wire === 5) {
      index += 4;
    } else {
      throw new RangeError(`unsupported protobuf wire type ${wire}`);
    }
    if (fields.length > MAX_FIELDS) throw new RangeError('too many protobuf fields');
  }
  return fields;
}

function readVarint(input: Uint8Array, start: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let index = start;
  for (;;) {
    if (index >= input.byteLength) throw new RangeError('truncated varint');
    const byte = input[index++];
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, next: index };
    shift += 7;
    if (shift > 49) throw new RangeError('varint overflow');
  }
}

export function fieldData(fields: Field[], number: number): Uint8Array | undefined {
  for (const field of fields) if (field.number === number) return field.data;
  return undefined;
}

export function fieldVarint(fields: Field[], number: number): number {
  for (const field of fields) if (field.number === number) return field.value ?? 0;
  return 0;
}
