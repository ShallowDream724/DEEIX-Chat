import { createAudioPlaylist } from 'expo-audio';
import type { File } from 'expo-file-system';
import { clearCacheFile } from './cache-file';

export function createReplyPlaylist() {
  const playlist = createAudioPlaylist({ updateInterval: 150 });
  const tracks = new Map<number, { file: File; finish: () => void }>();
  let drained = true;
  let rejectPlayback!: (error: Error) => void;
  const failure = new Promise<never>((_, reject) => { rejectPlayback = reject; });
  const finish = (index: number) => {
    const track = tracks.get(index);
    if (!track) return;
    clearCacheFile(track.file);
    track.finish();
    tracks.delete(index);
  };
  const changed = playlist.addListener('trackChanged', ({ previousIndex, currentIndex }) => {
    if (currentIndex > previousIndex) finish(previousIndex);
  });
  const status = playlist.addListener('playlistStatusUpdate', (state) => {
    if ('error' in state) rejectPlayback(new Error('无法播放语音'));
    if (state.didJustFinish) {
      drained = true;
      finish(state.currentIndex);
    }
  });
  return {
    failure,
    add(file: File, startImmediately = true) {
      const index = playlist.trackCount;
      const played = new Promise<void>((resolve) => tracks.set(index, { file, finish: resolve }));
      // The native playlist takes only a source object; unlike AudioPlayer.replace it does not wrap a URI string.
      playlist.add({ uri: file.uri });
      const start = () => {
        if (!drained || !tracks.has(index)) return;
        drained = false;
        if (index) playlist.skipTo(index);
        playlist.play();
      };
      if (startImmediately) start();
      return { played, start };
    },
    dispose() {
      changed.remove();
      status.remove();
      playlist.release();
      for (const index of tracks.keys()) finish(index);
    },
  };
}
