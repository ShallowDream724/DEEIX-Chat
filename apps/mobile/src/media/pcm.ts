import type { AudioStreamBuffer } from 'expo-audio';

const SAMPLE_RATE = 16000;

export function pcmSpeechLevel({ data, channels, sampleRate }: AudioStreamBuffer) {
  const samples = new Int16Array(data);
  const windowCount = Math.max(1, Math.round(samples.length / (sampleRate * channels * 0.025)));
  let loudest = 0;
  // A short syllable should stay visible even inside a longer native buffer.
  for (let window = 0, start = 0; window < windowCount; window++) {
    const end = Math.round((window + 1) * samples.length / windowCount);
    const count = end - start;
    let sum = 0;
    let energy = 0;
    for (let index = start; index < end; index++) {
      const sample = samples[index];
      sum += sample;
      energy += sample * sample;
    }
    if (count) loudest = Math.max(loudest, energy / count - (sum / count) ** 2);
    start = end;
  }
  // Leave little movement near the noise floor and compress the loud end.
  const db = 10 * Math.log10(loudest / 32768 ** 2);
  if (db <= -58) return 0;
  if (db < -50) return (db + 58) * (0.06 / 8);
  if (db < -20) return 0.06 + (db + 50) * 0.024;
  return 0.78 + (db + 20) * (0.17 / 20);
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
