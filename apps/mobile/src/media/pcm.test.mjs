import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('./pcm.ts', import.meta.url))],
  format: 'esm', platform: 'node', write: false,
});
const { pcmVoiceFrames, resampleToMono16k } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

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

function tone(db, { duration = 100, activeDuration = duration, frequency = 200, sampleRate = 16000 } = {}) {
  const amplitude = Math.SQRT2 * 32768 * 10 ** (db / 20);
  const samples = Int16Array.from({ length: duration * sampleRate / 1000 }, (_, index) =>
    index < activeDuration * sampleRate / 1000 ? Math.round(amplitude * Math.sin(2 * Math.PI * frequency * index / sampleRate)) : 0);
  return pcmVoiceFrames({ data: samples.buffer, channels: 1, sampleRate, timestamp: 0 });
}

const speechLevel = (db, duration, activeDuration) =>
  Math.max(...tone(db, { duration, activeDuration }).frames.flatMap((frame) => Array.from(frame)));

test('the PCM meter separates the noise floor and soft speech while leaving room above loud speech', () => {
  assert.equal(speechLevel(-Infinity), 0);
  assert.equal(speechLevel(-65), 0);
  assert.ok(speechLevel(-52) < 0.1);
  assert.ok(speechLevel(-42) > 0.24);
  assert.ok(speechLevel(-34) - speechLevel(-42) > 0.17);
  assert.ok(speechLevel(-12) - speechLevel(-34) > 0.2);
  assert.ok(speechLevel(-12) < 0.9);
});

test('a short syllable remains visible when the rest of the microphone buffer is quiet', () => {
  const sustained = speechLevel(-35);
  assert.ok(sustained - speechLevel(-35, 100, 20) < 0.05);
  assert.ok(Math.abs(sustained - speechLevel(-35, 20)) < 0.01);
});

test('a buffer becomes 25 ms frames whose loudest band follows pitch', () => {
  const low = tone(-30);
  assert.equal(low.frames.length, 4);
  assert.equal(low.frameMs, 25);
  const peak = (frame) => frame.indexOf(Math.max(...frame));
  assert.equal(peak(low.frames[1]), 1);
  assert.equal(peak(tone(-30, { frequency: 1300 }).frames[1]), 4);
  const stereo = tone(-30, { frequency: 700, sampleRate: 48000 });
  assert.equal(stereo.frames.length, 4);
  assert.equal(peak(stereo.frames[2]), 3);
});
