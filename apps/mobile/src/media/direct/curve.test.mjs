import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export * from './curve'; export * from './wetype-keys'; export { hexToBytes, bigIntToBytes } from './bytes';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
});
const curve = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

const nodeEcdh = () => createECDH('secp128r1');

test('public keys are valid uncompressed points on secp128r1', () => {
  for (let attempt = 0; attempt < 20; attempt++) {
    const kp = curve.createKeypair(randomBytes);
    assert.equal(kp.publicHex.length, 66);
    assert.ok(kp.publicHex.startsWith('04'));
    const point = curve.decodePublic(curve.hexToBytes(kp.publicHex));
    assert.ok(point, 'public key decodes');
    assert.ok(curve.isOnCurve(point), 'public key lies on the curve');
  }
});

test('a keypair public key equals Node ECDH for the same scalar', () => {
  for (let attempt = 0; attempt < 10; attempt++) {
    const kp = curve.createKeypair(randomBytes);
    const ecdh = nodeEcdh();
    ecdh.setPrivateKey(curve.bigIntToBytes(kp.privateScalar, 16));
    assert.equal(kp.publicHex, ecdh.getPublicKey('hex', 'uncompressed').toUpperCase());
  }
});

test('the shared secret matches Node ECDH in both directions', () => {
  for (let attempt = 0; attempt < 10; attempt++) {
    const local = curve.createKeypair(randomBytes);
    const ecdh = nodeEcdh();
    const remotePublic = ecdh.generateKeys('hex', 'uncompressed').toUpperCase();
    const shared = curve.sharedSecretHex(local, remotePublic);

    const mirror = nodeEcdh();
    mirror.setPrivateKey(curve.bigIntToBytes(local.privateScalar, 16));
    const expected = mirror.computeSecret(curve.hexToBytes(remotePublic)).toString('hex').toUpperCase();
    assert.equal(new TextDecoder().decode(shared), expected);

    // The mirror side derives the same X from our public key.
    assert.equal(ecdh.computeSecret(curve.hexToBytes(local.publicHex)).toString('hex').toUpperCase(), expected);
  }
});

test('the shared secret is exactly 32 ASCII characters of uppercase hex', () => {
  const local = curve.createKeypair(randomBytes);
  const remote = curve.createKeypair(randomBytes);
  const shared = curve.sharedSecretHex(local, remote.publicHex);
  assert.equal(shared.byteLength, 32);
  assert.match(new TextDecoder().decode(shared), /^[0-9A-F]{32}$/);
});

test('decodePublic rejects wrong prefixes, wrong lengths and off-curve points', () => {
  assert.equal(curve.decodePublic(new Uint8Array(33)), undefined);
  assert.equal(curve.decodePublic(new Uint8Array(65)), undefined);
  const kp = curve.createKeypair(randomBytes);
  const point = curve.decodePublic(curve.hexToBytes(kp.publicHex));
  const offCurve = curve.encodePublic({ x: point.x, y: (point.y + 1n) % curve.P });
  assert.equal(curve.decodePublic(offCurve), undefined);
  const prefix = curve.hexToBytes(kp.publicHex);
  prefix[0] = 0x02;
  assert.equal(curve.decodePublic(prefix), undefined);
});

test('point addition agrees with scalar addition', () => {
  const kp = curve.createKeypair(randomBytes);
  const other = curve.createKeypair(randomBytes);
  const sum = curve.add(curve.multiply(curve.G, kp.privateScalar), curve.multiply(curve.G, other.privateScalar));
  const direct = curve.multiply(curve.G, (kp.privateScalar + other.privateScalar) % curve.N);
  assert.deepEqual(sum, direct);
});

test('a doubled point differs from its negation and the identity behaves', () => {
  const kp = curve.createKeypair(randomBytes);
  const point = curve.multiply(curve.G, kp.privateScalar);
  assert.deepEqual(curve.add(point, { x: point.x, y: curve.P - point.y }), { x: 0n, y: 0n });
  assert.deepEqual(curve.add(point, { x: 0n, y: 0n }), point);
  assert.deepEqual(curve.multiply(point, curve.N), { x: 0n, y: 0n });
});
