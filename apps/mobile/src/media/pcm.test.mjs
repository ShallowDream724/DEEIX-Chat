import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('./pcm.ts', import.meta.url))],
  format: 'esm', platform: 'node', write: false,
});
const { resampleToMono16k } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

test('16 kHz mono preserves all 512 samples in an owned buffer', () => {
  const samples = Int16Array.from({ length: 512 }, (_, index) => index * 113 - 30000);
  const expected = new Uint8Array(samples.buffer).slice();
  const toMono = resampleToMono16k();
  const pcm = toMono({ data: samples.buffer, sampleRate: 16000, channels: 1, timestamp: 0 });

  samples.fill(0);
  assert.equal(pcm.byteLength, 1024);
  assert.deepEqual(pcm, expected);
});

test('16 kHz mono preserves sample order across uneven native callbacks', () => {
  const samples = Int16Array.from({ length: 1536 }, (_, index) => index * 27 - 20000);
  const toMono = resampleToMono16k();
  let offset = 0;
  const chunks = [512, 17, 301, 183, 523].map((length) => {
    const data = samples.slice(offset, offset + length).buffer;
    offset += length;
    return toMono({ data, sampleRate: 16000, channels: 1, timestamp: 0 });
  });

  assert.deepEqual(Buffer.concat(chunks), Buffer.from(samples.buffer));
});

test('44.1 kHz stereo downmix retains unfinished sample groups between callbacks', () => {
  const mono = Int16Array.from({ length: 441 }, (_, index) => index * 89 - 19500);
  const stereo = Int16Array.from({ length: mono.length * 2 }, (_, index) =>
    mono[Math.floor(index / 2)] + (index % 2 === 0 ? -13000 : 13000));
  const toMono = resampleToMono16k();
  let offset = 0;
  const chunks = [1, 17, 88, 2, 191, 142].map((length) => {
    const data = stereo.slice(offset * 2, (offset + length) * 2).buffer;
    offset += length;
    return toMono({ data, sampleRate: 44100, channels: 2, timestamp: 0 });
  });
  const expected = Int16Array.from({ length: 160 }, (_, index) => {
    const first = Math.ceil(index * 44100 / 16000);
    const last = Math.ceil((index + 1) * 44100 / 16000) - 1;
    return (mono[first] + mono[last]) / 2;
  });

  assert.equal(chunks[0].byteLength, 0);
  assert.deepEqual(Buffer.concat(chunks), Buffer.from(expected.buffer));
});
