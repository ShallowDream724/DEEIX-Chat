import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const native = { playlists: [], cleared: [] };
// Like the Android module: a playlist source must be a map, and a bare URI string throws.
class NativePlaylist {
  constructor() { Object.assign(this, { sources: [], listeners: new Map(), playing: false, current: 0 }); native.playlists.push(this); }
  get trackCount() { return this.sources.length; }
  add(source) {
    if (typeof source !== 'object' || source === null) throw new Error(`Cannot convert '${source}' to a Kotlin type. expected Map, got a string`);
    this.sources.push(source);
  }
  addListener(name, listener) { this.listeners.set(name, listener); return { remove: () => this.listeners.delete(name) }; }
  emit(name, value) { this.listeners.get(name)?.(value); }
  skipTo(index) { const previousIndex = this.current; this.current = index; this.emit('trackChanged', { previousIndex, currentIndex: index }); }
  play() { this.playing = true; }
  release() {}
}
const mocks = {
  'expo-audio': { createAudioPlaylist: () => new NativePlaylist() },
  './cache-file': { clearCacheFile: (file) => native.cleared.push(file.uri) },
};

globalThis.__deeixReplyPlaylistMocks = mocks;
const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('./reply-playlist.ts', import.meta.url))],
  platform: 'node', format: 'esm', bundle: true, write: false,
  plugins: [{ name: 'reply-playlist-host', setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(mocks, path) ? { path, namespace: 'mock' } : undefined);
    builder.onLoad({ filter: /.*/, namespace: 'mock' }, ({ path }) => ({
      contents: Object.keys(mocks[path]).map((name) => `export const ${name} = globalThis.__deeixReplyPlaylistMocks[${JSON.stringify(path)}].${name};`).join('\n'),
    }));
  } }],
});
const { createReplyPlaylist } = await import(`data:text/javascript;base64,${Buffer.from(bundle.text).toString('base64')}`);
delete globalThis.__deeixReplyPlaylistMocks;

test('queued reply segments reach the native playlist as source maps and play in order', async () => {
  const playlist = createReplyPlaylist();
  const [nativeList] = native.playlists;
  const first = playlist.add({ uri: 'file:///cache/deeix-1.wav' });
  const second = playlist.add({ uri: 'file:///cache/deeix-2.wav' }, false);
  assert.deepEqual(nativeList.sources, [{ uri: 'file:///cache/deeix-1.wav' }, { uri: 'file:///cache/deeix-2.wav' }]);
  assert.equal(nativeList.playing, true);

  nativeList.emit('playlistStatusUpdate', { currentIndex: 0, didJustFinish: true });
  await first.played;
  second.start();
  assert.equal(nativeList.current, 1);
  nativeList.emit('playlistStatusUpdate', { currentIndex: 1, didJustFinish: true });
  await second.played;
  assert.deepEqual(native.cleared, ['file:///cache/deeix-1.wav', 'file:///cache/deeix-2.wav']);
  playlist.dispose();
});
