import type { AudioStreamBuffer } from 'expo-audio';

const SAMPLE_RATE = 16000;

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
