import { VOICE_BANDS, type VoiceFrames } from './pcm';

const staleMs = 120;
const maxBacklog = 8;
// System recognition reports only loudness; spread it over a speech-like spectrum.
const speechProfile = [0.7, 1, 0.95, 0.85, 0.7, 0.55, 0.42, 0.32];
const silence = new Float32Array(VOICE_BANDS);

export type VoiceMeter = ReturnType<typeof createVoiceMeter>;

// Native buffers arrive in bursts; replay their 25 ms frames at speaking pace so the wave keeps the voice's rhythm.
export function createVoiceMeter() {
  let queue: Float32Array[] = [];
  let frameMs = 25;
  let current: Float32Array = silence;
  let due = 0;

  function push(input: VoiceFrames) {
    frameMs = input.frameMs;
    queue.push(...input.frames);
    if (queue.length > maxBacklog) queue = queue.slice(-3);
  }

  return {
    push,
    pushLevel(level: number) {
      queue = [];
      push({ frames: [Float32Array.from(speechProfile, (weight) => level * weight * (0.75 + 0.25 * Math.random()))], frameMs: 60 });
    },
    reset() {
      queue = [];
      current = silence;
      due = 0;
    },
    read(now: number) {
      if (now >= due) {
        const next = queue.shift();
        if (next) {
          current = next;
          due = (now - due < frameMs ? due : now) + frameMs;
        } else if (now - due > staleMs) current = silence;
      }
      return current;
    },
  };
}

// Low bands sit in the middle and higher bands spread outward, so pitch and timbre change the shape
// while loudness sets its height. Silence and reduced motion keep a short resting wave.
export function voiceBarHeights(bands: ArrayLike<number> | null, count: number, span: readonly [number, number] = [0, 1]) {
  return Array.from({ length: count }, (_, index) => {
    const position = span[0] + (span[1] - span[0]) * (index + 0.5) / count;
    const offset = Math.abs(2 * position - 1);
    const envelope = Math.cos(offset * Math.PI / 2) ** 0.8;
    const grain = 0.68 + 0.32 * fraction(Math.sin(position * 913.7) * 43758.5);
    const rest = 0.08 + 0.14 * envelope * grain;
    if (!bands?.length) return rest;
    const band = offset * (bands.length - 1);
    const low = Math.floor(band);
    const value = bands[low] + (bands[Math.min(low + 1, bands.length - 1)] - bands[low]) * (band - low);
    return rest + (1 - rest) * Math.min(1, value * (0.5 + 0.5 * envelope) * grain * 1.2);
  });
}

function fraction(value: number) {
  return value - Math.floor(value);
}
