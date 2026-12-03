import type { AudioStreamBuffer } from 'expo-audio';
import { createDirectCapture, type DirectProvider } from './direct/capture';
import { clearWarmed } from './direct/warm-pool';
import type { VoiceCapture } from './speech-capture';

// The composer resolves a provider factory before opening any DEEIX session:
// a direct attempt must never fall back to the relay after audio has started.
export type DirectCaptureFactory = (options: {
  sessionID: string;
  duration: number;
  signal: AbortSignal;
  origin: string;
  userID: string;
  fail: (error: Error) => void;
  onSnapshot: (text: string) => void;
}) => Promise<VoiceCapture & { push: (buffer: AudioStreamBuffer) => void }>;

const captures: Record<DirectProvider, DirectCaptureFactory> = {
  wetype: (options) => createDirectCapture({ ...options, provider: 'wetype' }),
  'doubao-ime': (options) => createDirectCapture({ ...options, provider: 'doubao-ime' }),
};

export function androidDirectCaptureFor(provider: string): DirectCaptureFactory | undefined {
  return provider === 'wetype' || provider === 'doubao-ime' ? captures[provider] : undefined;
}

/**
 * Releases the connection held between recordings. Android drops or freezes
 * sockets in the background, so holding one across a long pause is not worth
 * the risk of handing out a dead socket on return.
 */
export function releaseWarmedDirect() {
  clearWarmed();
}
