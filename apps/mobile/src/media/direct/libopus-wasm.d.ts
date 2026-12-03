// The probe encoder runs under Node with the web workspace's libopus-wasm.
// The mobile bundle uses the DeeixOpus native module instead, so the mobile
// workspace does not depend on this package.
declare module 'libopus-wasm' {
  export function createEncoder(options: { sampleRate: number; channels: number; bitrate: number; frameSize: number }): Promise<{
    encode: (pcm: Uint8Array) => Promise<ArrayBuffer | null>;
    free: () => Promise<ArrayBuffer | null>;
  }>;
}
