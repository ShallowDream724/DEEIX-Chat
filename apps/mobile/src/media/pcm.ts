import type { AudioStreamBuffer } from 'expo-audio';

const SAMPLE_RATE = 16000;

export const VOICE_BANDS = 8;
// Log-spaced from low voice fundamentals to sibilants, so pitch and timbre move different bands.
const bandEdges = [80, 160, 300, 550, 1000, 1800, 3200, 5200, 8000];
const bandShapeRange = 30;
const frameSeconds = 0.025;

export type VoiceFrames = { frames: Float32Array[]; frameMs: number };

// Each ~25 ms window becomes one frame of band levels; a frame's peak band carries the window's loudness.
export function pcmVoiceFrames({ data, channels, sampleRate }: AudioStreamBuffer): VoiceFrames {
  const samples = new Int16Array(data);
  const length = Math.floor(samples.length / channels);
  const windowCount = Math.max(1, Math.round(length / (sampleRate * frameSeconds)));
  const frames: Float32Array[] = [];
  for (let window = 0, start = 0; window < windowCount; window++) {
    const end = Math.round((window + 1) * length / windowCount);
    if (end > start) frames.push(voiceFrame(samples, channels, sampleRate, start, end));
    start = end;
  }
  return { frames, frameMs: length * 1000 / sampleRate / Math.max(1, frames.length) };
}

function voiceFrame(samples: Int16Array, channels: number, sampleRate: number, start: number, end: number) {
  const count = end - start;
  const plan = fftPlan(count);
  const { re, im, size } = plan;
  let sum = 0;
  for (let index = 0; index < count; index++) {
    let value = 0;
    for (let channel = 0; channel < channels; channel++) value += samples[(start + index) * channels + channel];
    re[index] = value / channels;
    sum += re[index];
  }
  const mean = sum / count;
  const taper = hann(count);
  let energy = 0;
  for (let index = 0; index < count; index++) {
    const value = re[index] - mean;
    energy += value * value;
    re[index] = value * taper[index];
  }
  const bands = new Float32Array(VOICE_BANDS);
  const level = speechLevel(energy / count);
  if (!level) return bands;
  re.fill(0, count);
  im.fill(0);
  fft(plan);

  let loudest = -Infinity;
  for (let band = 0; band < VOICE_BANDS; band++) {
    const low = Math.ceil(bandEdges[band] * size / sampleRate);
    const high = Math.min(size / 2, Math.max(low + 1, Math.ceil(bandEdges[band + 1] * size / sampleRate)));
    if (low >= high) {
      bands[band] = -Infinity;
      continue;
    }
    let power = 0;
    for (let bin = low; bin < high; bin++) power += re[bin] * re[bin] + im[bin] * im[bin];
    // Speech loses about 6 dB per octave; give half of it back so upper bands stay visible.
    const center = Math.sqrt(bandEdges[band] * bandEdges[band + 1]);
    bands[band] = 10 * Math.log10(power / (high - low) + 1e-9) + 3 * Math.log2(center / 300);
    loudest = Math.max(loudest, bands[band]);
  }
  for (let band = 0; band < VOICE_BANDS; band++) {
    const shape = Math.max(0, Math.min(1, (bands[band] - loudest + bandShapeRange) / bandShapeRange));
    bands[band] = level * (0.2 + 0.8 * shape);
  }
  return bands;
}

// Leave little movement near the noise floor and compress the loud end.
function speechLevel(power: number) {
  const db = 10 * Math.log10(power / 32768 ** 2);
  if (db <= -58) return 0;
  if (db < -50) return (db + 58) * (0.06 / 8);
  if (db < -20) return 0.06 + (db + 50) * 0.024;
  return Math.min(1, 0.78 + (db + 20) * (0.17 / 20));
}

type FFTPlan = { size: number; re: Float32Array; im: Float32Array; cos: Float32Array; sin: Float32Array; order: Uint16Array };
const plans = new Map<number, FFTPlan>();
const tapers = new Map<number, Float32Array>();

function fftPlan(count: number) {
  let size = 2;
  while (size < count) size *= 2;
  let plan = plans.get(size);
  if (!plan) {
    const bits = Math.log2(size);
    plan = {
      size, re: new Float32Array(size), im: new Float32Array(size),
      cos: Float32Array.from({ length: size / 2 }, (_, index) => Math.cos(2 * Math.PI * index / size)),
      sin: Float32Array.from({ length: size / 2 }, (_, index) => Math.sin(2 * Math.PI * index / size)),
      order: Uint16Array.from({ length: size }, (_, index) => {
        let reversed = 0;
        for (let bit = 0; bit < bits; bit++) reversed = (reversed << 1) | ((index >> bit) & 1);
        return reversed;
      }),
    };
    plans.set(size, plan);
  }
  return plan;
}

function hann(count: number) {
  let taper = tapers.get(count);
  if (!taper) {
    taper = Float32Array.from({ length: count }, (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / Math.max(1, count - 1)));
    tapers.set(count, taper);
  }
  return taper;
}

function fft({ size, re, im, cos, sin, order }: FFTPlan) {
  for (let index = 0; index < size; index++) {
    const swap = order[index];
    if (swap <= index) continue;
    const real = re[index];
    const imaginary = im[index];
    re[index] = re[swap];
    im[index] = im[swap];
    re[swap] = real;
    im[swap] = imaginary;
  }
  for (let span = 2; span <= size; span *= 2) {
    const half = span / 2;
    const stride = size / span;
    for (let start = 0; start < size; start += span) {
      for (let offset = 0; offset < half; offset++) {
        const c = cos[offset * stride];
        const s = sin[offset * stride];
        const a = start + offset;
        const b = a + half;
        const real = re[b] * c + im[b] * s;
        const imaginary = im[b] * c - re[b] * s;
        re[b] = re[a] - real;
        im[b] = im[a] - imaginary;
        re[a] += real;
        im[a] += imaginary;
      }
    }
  }
}

export function resampleToMono16k() {
  let phase = 0;
  let sum = 0;
  let total = 0;
  return ({ data, channels, sampleRate }: AudioStreamBuffer) => {
    // Captures can queue this PCM beyond the native callback. Keep every sample in an owned buffer.
    if (sampleRate === SAMPLE_RATE && channels === 1) return new Uint8Array(data).slice();

    const input = new Int16Array(data);
    const output = new Int16Array(Math.floor((input.length / channels * SAMPLE_RATE + phase) / sampleRate));
    let count = 0;
    for (let index = 0; index < input.length; index += channels) {
      const sample = channels === 1 ? input[index] : (input[index] + input[index + 1]) / 2;
      sum += sample;
      total++;
      phase += SAMPLE_RATE;
      while (phase >= sampleRate) {
        output[count++] = total ? sum / total : sample;
        phase -= sampleRate;
        sum = 0;
        total = 0;
      }
    }
    return new Uint8Array(output.buffer);
  };
}
