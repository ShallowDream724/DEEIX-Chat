import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const { outputFiles: [bundle] } = await build({
  stdin: { contents: "export { connect, setSocketFactory } from './socket';", resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts' },
  format: 'esm', platform: 'node', bundle: true, write: false,
});
const { connect, setSocketFactory } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

test('opening cancellation closes the underlying socket', async () => {
  const controller = new AbortController();
  const socket = { readyState: 0, close() { if (this.readyState === 1) this.readyState = 3; } };
  setSocketFactory(() => socket);
  try {
    const opening = connect({ url: 'wss://test.invalid', signal: controller.signal, openTimeout: 1000 });
    controller.abort();
    await assert.rejects(opening, /录音已取消/);
    socket.readyState = 1;
    socket.onopen();
    assert.equal(socket.readyState, 3);
  } finally { setSocketFactory(); }
});
