import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// End-to-end Doubao probe: real upstream, synthetic speech, no DEEIX involvement.
const target = (name) => fileURLToPath(new URL('../' + name, import.meta.url));
const local = (name) => fileURLToPath(new URL(name, import.meta.url));
// `ws` sends the handshake headers that the gateway requires; Node's built-in
// WebSocket drops them.
const wsPath = 'C:/Users/dell/Documents/DEEIX/node_modules/.pnpm/ws@8.23.1/node_modules/ws/index.js';
const output = new URL('probe-bundle.mjs', import.meta.url);
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: [
      `export { createDoubaoTransport } from ${JSON.stringify(target('doubao.ts'))};`,
      `export { setSocketFactory } from ${JSON.stringify(target('socket.ts'))};`,
      `export { nodeSocketFactoryWith } from ${JSON.stringify(target('socket-node.ts'))};`,
      `export { encodeOpus } from ${JSON.stringify(local('probe-opus.ts'))};`,
    ].join(' '),
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'ts',
  },
  format: 'esm', platform: 'node', bundle: true, write: false,
  external: ['ws'],
  nodePaths: [fileURLToPath(new URL('../../../../../web/node_modules', import.meta.url))],
});
writeFileSync(output, bundle.contents);
const api = await import(output.href);
const NodeWS = (await import(pathToFileURL(wsPath).href)).default;
api.setSocketFactory(api.nodeSocketFactoryWith(NodeWS));

const pcm = new Uint8Array(readFileSync(fileURLToPath(new URL('../../../../../../Temp/probe16k.pcm', import.meta.url))));
let identity;
const started = Date.now();
const snapshots = [];
try {
  const transport = await api.createDoubaoTransport({
    sessionID: crypto.randomUUID(),
    signal: new AbortController().signal,
    randomBytes,
    scope: 'probe|doubao-ime',
    identity: { load: async () => identity, save: async (next) => { identity = next; }, reject: async () => { identity = undefined; return true; } },
  });
  const readyAt = Date.now();
  transport.onSnapshot = (text) => snapshots.push(text);
  for (const packet of await api.encodeOpus(pcm)) transport.push(packet);
  const text = await transport.finish();
  console.log('ready in', readyAt - started, 'ms; final in', Date.now() - readyAt, 'ms');
  console.log('snapshots:', snapshots.length, JSON.stringify(snapshots.slice(-2)));
  console.log('TEXT:', JSON.stringify(text));
  transport.close();
} catch (error) {
  console.log('FAILED after', Date.now() - started, 'ms:', error?.message ?? error);
}
setTimeout(() => process.exit(0), 250);
