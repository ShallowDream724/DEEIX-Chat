import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export * from './snappy'; export * from './proto';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
});
const { snappyEncode, snappyDecode, ProtoWriter, parseProto, fieldData, fieldVarint } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

test('snappy literals round trip across the 60-byte literal boundary', () => {
  for (const length of [0, 1, 59, 60, 61, 120, 121, 1000]) {
    const input = Uint8Array.from({ length }, (_, index) => (index * 17 + 3) & 0xff);
    assert.deepEqual(snappyDecode(snappyEncode(input)), input, `length ${length}`);
  }
});

test('snappy decodes overlapping copy tags', () => {
  // size=12, literal "abc", then a kind-1 copy of 9 bytes at offset 3:
  // tag = ((9-4) << 2) | 1 = 0x15, low offset byte = 3.
  const encoded = Uint8Array.from([12, 0x08, 97, 98, 99, 0x15, 3]);
  assert.equal(new TextDecoder().decode(snappyDecode(encoded)), 'abcabcabcabc');
});

test('snappy rejects a truncated length, a bad copy and a short stream', () => {
  assert.throws(() => snappyDecode(Uint8Array.from([0x80])), /truncated snappy length/);
  assert.throws(() => snappyDecode(Uint8Array.from([3, 0x05, 9])), /copy overrun/);
  assert.throws(() => snappyDecode(Uint8Array.from([5, 0x00])), /literal overrun/);
  assert.throws(() => snappyDecode(Uint8Array.from([2])), /size mismatch/);
});

test('protobuf round trips varint, string and nested messages', () => {
  const nested = new ProtoWriter().string(2, 'inner').varint(3, 7);
  const message = new ProtoWriter().string(1, '张').varint(4, 300).message(5, nested).finish();
  const fields = parseProto(message);
  assert.equal(new TextDecoder().decode(fieldData(fields, 1)), '张');
  assert.equal(fieldVarint(fields, 4), 300);
  const inner = parseProto(fieldData(fields, 5));
  assert.equal(new TextDecoder().decode(fieldData(inner, 2)), 'inner');
  assert.equal(fieldVarint(inner, 3), 7);
});

test('protobuf keeps insertion order and large varints survive', () => {
  const message = new ProtoWriter().varint(1, 0).varint(2, 2 ** 32 - 1).finish();
  const fields = parseProto(message);
  assert.deepEqual(fields.map((field) => field.number), [1, 2]);
  assert.equal(fields[1].value, 2 ** 32 - 1);
});

test('protobuf rejects truncated input and field number zero', () => {
  assert.throws(() => parseProto(Uint8Array.from([0x0a, 5, 1])), /truncated protobuf field/);
  assert.throws(() => parseProto(Uint8Array.from([0x08])), /truncated varint/);
  assert.throws(() => parseProto(Uint8Array.from([0x00, 0x01])), /field number 0/);
});

test('protobuf skips fixed32 and fixed64 fields', () => {
  const message = Uint8Array.from([0x0d, 1, 2, 3, 4, 0x11, 1, 2, 3, 4, 5, 6, 7, 8, 0x18, 9]);
  const fields = parseProto(message);
  assert.deepEqual(fields.map((field) => field.number), [3]);
  assert.equal(fieldVarint(fields, 3), 9);
});
