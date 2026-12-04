import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

type OpusModule = {
  open(id: string): Promise<void>;
  encode(id: string, pcm: Uint8Array): Promise<ArrayBuffer | null>;
  finish(id: string): Promise<ArrayBuffer | null>;
  close(id: string): Promise<void>;
};

let nextID = 0;
let owner: string | undefined;
let opening = Promise.resolve();

export function createOpusSession() {
  const codec = Platform.OS === 'android' ? requireOptionalNativeModule<OpusModule>('DeeixOpus') : null;
  if (!codec) return;

  const id = `speech-${++nextID}`;
  let ready: Promise<void> | undefined;
  let opened = false;
  let disposed = false;
  const release = () => { if (owner === id) owner = undefined; };
  const close = async () => {
    opened = false;
    try {
      await codec.close(id);
    } catch {
      // The Android module may already have shut down.
    }
  };

  return {
    open(unavailableMessage: string) {
      if (ready) return ready;
      if (disposed) return Promise.reject(new Error('录音已取消'));
      if (owner) return Promise.reject(new Error('已有录音正在进行，请先结束录音'));
      owner = id;
      // Android replaces its one encoder on open. Keep prior bridge opens in
      // order across both transports. Close checks the session ID in Kotlin.
      ready = opening.then(async () => {
        if (disposed) return;
        try {
          await codec.open(id);
        } catch {
          release();
          throw new Error(unavailableMessage);
        }
        opened = true;
        if (disposed) void close();
      });
      opening = ready.catch(() => {});
      return ready;
    },
    encode(pcm: Uint8Array) {
      return opened && !disposed ? codec.encode(id, pcm) : Promise.resolve(null);
    },
    async finish() {
      if (!opened || disposed) return null;
      try {
        return await codec.finish(id);
      } finally {
        // The Kotlin finish call also closes this encoder, including on error.
        opened = false;
        release();
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      release();
      if (opened) void close();
    },
  };
}
