import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('./voice-meter.ts', import.meta.url))],
  format: 'esm', platform: 'node', bundle: true, write: false, external: ['expo-audio'],
});
const { createVoiceMeter, voiceBarHeights } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

const frame = (value) => Float32Array.from({ length: 8 }, () => value);

test('buffered frames replay at speaking pace and fall silent when the microphone stalls', () => {
  const meter = createVoiceMeter();
  meter.push({ frames: [frame(0.25), frame(0.75), frame(0.5)], frameMs: 25 });
  assert.equal(meter.read(1000)[0], 0.25);
  assert.equal(meter.read(1010)[0], 0.25);
  assert.equal(meter.read(1025)[0], 0.75);
  assert.equal(meter.read(1050)[0], 0.5);
  assert.equal(meter.read(1100)[0], 0.5);
  assert.equal(meter.read(1300)[0], 0);
});

test('a long backlog skips ahead instead of lagging behind the voice', () => {
  const meter = createVoiceMeter();
  meter.push({ frames: Array.from({ length: 12 }, (_, index) => frame(index / 16)), frameMs: 25 });
  assert.equal(meter.read(0)[0], 9 / 16);
});

test('system recognition loudness replaces any backlog', () => {
  const meter = createVoiceMeter();
  meter.push({ frames: [frame(0.1), frame(0.1)], frameMs: 25 });
  meter.pushLevel(0.8);
  assert.ok(Math.max(...meter.read(0)) > 0.55);
  meter.reset();
  assert.equal(Math.max(...meter.read(500)), 0);
});

test('loudness raises the wave from a short resting shape', () => {
  const peak = (bands) => Math.max(...voiceBarHeights(bands, 42));
  const rest = peak(null);
  assert.ok(rest > 0.15 && rest < 0.25);
  assert.equal(peak(frame(0)), rest);
  assert.ok(peak(frame(0.45)) - rest > 0.3);
  assert.ok(peak(frame(0.85)) > peak(frame(0.45)));
  assert.ok(peak(frame(1)) <= 1);
});

test('low voice bands lift the middle bars and high bands lift the outer bars', () => {
  const low = Float32Array.from([0.8, 0.8, 0.3, 0.1, 0, 0, 0, 0]);
  const high = Float32Array.from([0, 0, 0, 0.1, 0.3, 0.8, 0.8, 0.8]);
  const middle = (heights) => heights[20] + heights[21];
  const outer = (heights) => heights[6] + heights[35];
  assert.ok(middle(voiceBarHeights(low, 42)) > middle(voiceBarHeights(high, 42)));
  assert.ok(outer(voiceBarHeights(high, 42)) > outer(voiceBarHeights(low, 42)));
});

test('split waves draw the matching slices of the full wave', () => {
  const bands = frame(0.5);
  const left = voiceBarHeights(bands, 10, [0, 0.32]);
  const right = voiceBarHeights(bands, 10, [0.68, 1]);
  assert.ok(left[9] > left[0]);
  assert.ok(right[0] > right[9]);
});
