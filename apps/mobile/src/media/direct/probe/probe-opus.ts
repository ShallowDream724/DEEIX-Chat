import { createEncoder } from 'libopus-wasm';

// Probe-only Opus encoder. On device this is the DeeixOpus native module; the
// framing here matches it exactly (20 ms packets, 16 kHz mono, trailing zeros
// to complete the final frame).
const FRAME_BYTES = 640;

export async function encodeOpus(pcm: Uint8Array): Promise<Uint8Array[]> {
  const encoder = await createEncoder({ sampleRate: 16000, channels: 1, bitrate: 24000, frameSize: 320 });
  const packets: Uint8Array[] = [];
  for (let offset = 0; offset < pcm.byteLength; offset += FRAME_BYTES) {
    const slice = pcm.subarray(offset, Math.min(offset + FRAME_BYTES, pcm.byteLength));
    const frame = new Uint8Array(FRAME_BYTES);
    frame.set(slice);
    const out = await encoder.encode(frame);
    if (out?.byteLength) packets.push(new Uint8Array(out));
  }
  const tail = await encoder.free();
  if (tail?.byteLength) packets.push(new Uint8Array(tail));
  return packets;
}
