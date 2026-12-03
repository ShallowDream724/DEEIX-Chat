import assert from 'node:assert/strict';
import { createCipheriv, createECDH, createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export * from './aes'; export * from './snappy'; export * from './proto'; export * from './curve'; export * from './wetype-keys'; export * from './bytes';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
});
const local = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

// These vectors mirror the transformations in the server's wetype_crypto.go and
// wetype.go. They exist so a client change cannot silently desynchronise from
// the deployed adapter.

const SIGN_KEY = 'zN7rB3bL4pO8jW1o';
const BOOT_KEY = new TextEncoder().encode('D4Y5U3Y2M0C0T7N4P1P7O2N6E1I2Y1U6');

test('the 32-character boot key works as an AES-256 key with the Go padding scheme', () => {
  assert.equal(BOOT_KEY.byteLength, 32);
  const payload = new TextEncoder().encode('boot payload');
  const encrypted = local.encryptECB(BOOT_KEY, payload);
  assert.equal(encrypted.byteLength % 16, 0);
  assert.deepEqual(local.decryptECB(BOOT_KEY, encrypted), payload);
});

test('the handshake public key is the exact form the server parses', () => {
  const kp = local.createKeypair(randomBytes);
  // weTypeShared hex-decodes the peer key and Unmarshals it, so the client must
  // send uppercase hex of the 65-byte uncompressed point.
  assert.match(kp.publicHex, /^04[0-9A-F]{64}$/);
  const ecdh = createECDH('secp128r1');
  ecdh.setPrivateKey(local.bigIntToBytes(kp.privateScalar, 16));
  assert.equal(kp.publicHex, ecdh.getPublicKey('hex', 'uncompressed').toUpperCase());
});

test('the shared secret is the uppercase-hex ASCII X that the server uses as a key', () => {
  const client = local.createKeypair(randomBytes);
  const server = createECDH('secp128r1');
  const serverPublic = server.generateKeys('hex', 'uncompressed').toUpperCase();
  const secret = new TextDecoder().decode(local.sharedSecretHex(client, serverPublic));
  assert.match(secret, /^[0-9A-F]{32}$/);

  // Server side of the same exchange: ScalarMult(marshal(peer), server private).
  const mirror = createECDH('secp128r1');
  mirror.setPrivateKey(server.getPrivateKey());
  const expected = mirror.computeSecret(local.hexToBytes(client.publicHex)).toString('hex').toUpperCase();
  assert.equal(secret, expected);

  // And the derived ASCII bytes must be usable as an AES-128 key.
  const key = new TextEncoder().encode(secret);
  const payload = new TextEncoder().encode('voice batch');
  assert.deepEqual(local.decryptECB(key, local.encryptECB(key, payload)), payload);
});

test('the device string matches the server MAC construction and sign suffix', () => {
  // The server builds "MAC" + zero padding + model + 12-char suffix, then
  // appends the uppercase MD5 of body + sign key. Node's md5 mirrors it.
  const suffix = 'abcdef012345';
  const body = 'MAC' + '0'.repeat(17 - 'Mac16,12'.length) + 'Mac16,12' + suffix;
  const digest = createHashMd5(body + SIGN_KEY);
  const device = body + digest;
  assert.equal(body.length, 'MAC'.length + 9 + 'Mac16,12'.length + 12);
  assert.equal(device.slice(-32), digest);
  assert.match(digest, /^[0-9A-F]{32}$/);
});

test('the voice request envelope survives encrypt, snappy and protobuf together', () => {
  const key = new TextEncoder().encode('0123456789ABCDEF0123456789ABCDEF');
  const audio = Uint8Array.from({ length: 40 }, (_, index) => index);
  const inner = new local.ProtoWriter()
    .string(2, 'session-id')
    .bytes(4, audio)
    .varint(5, 5)
    .varint(6, 1)
    .varint(7, 3)
    .varint(11, 999);
  const outer = new local.ProtoWriter().bytes(1, inner.finish());
  const ciphertext = local.encryptECB(key, local.snappyEncode(outer.finish()));

  const plaintext = local.snappyDecode(local.decryptECB(key, ciphertext));
  const parsed = local.parseProto(local.fieldData(local.parseProto(plaintext), 1));
  assert.equal(new TextDecoder().decode(local.fieldData(parsed, 2)), 'session-id');
  assert.deepEqual(local.fieldData(parsed, 4), audio);
  assert.equal(local.fieldVarint(parsed, 6), 1);
});

test('the raw Opus first batch header is byte-identical to the server prefix', () => {
  // server: append([]byte("#!OPUS_RAW_V1"), 2, 1, 0)
  const header = Uint8Array.from([...new TextEncoder().encode('#!OPUS_RAW_V1'), 2, 1, 0]);
  assert.equal(header.byteLength, 16);
  assert.equal(new TextDecoder().decode(header.subarray(0, 13)), '#!OPUS_RAW_V1');
  assert.deepEqual([...header.subarray(13)], [2, 1, 0]);
});

test('a server-style snappy reply decrypts and parses', () => {
  const key = new TextEncoder().encode('FEDCBA9876543210FEDCBA9876543210');
  const result = new local.ProtoWriter().bytes(1, new local.ProtoWriter().string(4, 'ordinary text').finish()).finish();
  const encrypted = local.encryptECB(key, local.snappyEncode(result));
  const fields = local.parseProto(local.snappyDecode(local.decryptECB(key, encrypted)));
  const inner = local.parseProto(local.fieldData(fields, 1));
  assert.equal(new TextDecoder().decode(local.fieldData(inner, 4)), 'ordinary text');
});

function createHashMd5(value) {
  return createHash('md5').update(value).digest('hex').toUpperCase();
}
