import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  stdin: { contents: "export { md5ForTest, sha256ForTest } from './wetype';", resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts' },
  format: 'esm', platform: 'node', bundle: true, write: false,
});
const { md5ForTest, sha256ForTest } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

test('MD5 matches Node across block boundaries', () => {
  for (const length of [0, 1, 55, 56, 63, 64, 65, 200, 1000]) {
    const input = Uint8Array.from({ length }, (_, index) => (index * 29 + 7) & 0xff);
    assert.equal(md5ForTest(input), createHash('md5').update(input).digest('hex').toUpperCase(), `length ${length}`);
  }
});

test('SHA-256 matches Node across block boundaries', () => {
  for (const length of [0, 1, 3, 55, 56, 63, 64, 65, 200, 1000]) {
    const input = Uint8Array.from({ length }, (_, index) => (index * 47 + 11) & 0xff);
    assert.equal(sha256ForTest(input), createHash('sha256').update(input).digest('hex').toUpperCase(), `length ${length}`);
  }
});

test('both digests match published vectors', () => {
  assert.equal(md5ForTest(new Uint8Array(0)), 'D41D8CD98F00B204E9800998ECF8427E');
  assert.equal(md5ForTest(new TextEncoder().encode('abc')), '900150983CD24FB0D6963F7D28E17F72');
  assert.equal(sha256ForTest(new Uint8Array(0)), 'E3B0C44298FC1C149AFBF4C8996FB92427AE41E4649B934CA495991B7852B855');
  assert.equal(sha256ForTest(new TextEncoder().encode('abc')), 'BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD');
});
