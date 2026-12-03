import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: "export { encryptECB, decryptECB } from './aes';",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
});
const { encryptECB, decryptECB } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

const block = Uint8Array.from({ length: 16 }, (_, index) => index * 7 + 1);
const keys = {
  128: Uint8Array.from({ length: 16 }, (_, index) => index),
  192: Uint8Array.from({ length: 24 }, (_, index) => index * 3 + 1),
  256: Uint8Array.from({ length: 32 }, (_, index) => index * 5 + 2),
};
const key = keys[128];

test('AES-ECB matches Node for single and multi block inputs at every key size', () => {
  for (const [bits, material] of Object.entries(keys)) {
    for (const length of [1, 15, 16, 17, 64, 200]) {
      const plaintext = Uint8Array.from({ length }, (_, index) => (index * 31 + 5) & 0xff);
      const cipher = createCipheriv(`aes-${bits}-ecb`, material, null);
      const expected = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      assert.deepEqual(encryptECB(material, plaintext), new Uint8Array(expected), `aes-${bits} length ${length}`);
    }
  }
});

test('AES-ECB round trips through PKCS#7 padding at every key size', () => {
  for (const material of Object.values(keys)) {
    for (const length of [1, 15, 16, 17, 200]) {
      const plaintext = Uint8Array.from({ length }, (_, index) => (index * 13 + 3) & 0xff);
      assert.deepEqual(decryptECB(material, encryptECB(material, plaintext)), plaintext, `length ${length}`);
    }
  }
});

test('AES-ECB decrypts exactly one block plus padding to empty', () => {
  const ciphertext = encryptECB(key, new Uint8Array(0));
  assert.equal(ciphertext.byteLength, 16);
  assert.deepEqual(decryptECB(key, ciphertext), new Uint8Array(0));
});

test('AES-ECB rejects an unsupported key, a torn block and broken padding', () => {
  for (const bad of [0, 15, 17, 20, 31, 33]) {
    assert.throws(() => encryptECB(new Uint8Array(bad), block), /16, 24 or 32 byte key/, `${bad} bytes`);
  }
  assert.throws(() => decryptECB(key, new Uint8Array(17)), /invalid ciphertext length/);
  assert.throws(() => decryptECB(key, new Uint8Array(16)), /invalid padding/);
});
