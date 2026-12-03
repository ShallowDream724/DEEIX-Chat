import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { build } from 'esbuild';
const target = (name) => fileURLToPath(new URL('../' + name, import.meta.url));

// Wrap the global WebSocket so the raw frames are visible without touching the
// adapter. The probe only needs to learn the real frame shape.
const Native = globalThis.WebSocket;
let socket;
let inbound = 0;
globalThis.WebSocket = class extends Native {
  constructor(...args) {
    super(...args);
    socket = this;
    this.binaryType = 'arraybuffer';
    this.addEventListener('message', (event) => {
      inbound++;
      const data = event.data;
      const size = data instanceof ArrayBuffer ? data.byteLength : data?.size ?? -1;
      console.log(`recv#${inbound} ${kind(data)} bytes=${size}`);
      if (data instanceof ArrayBuffer) console.log('  ' + Buffer.from(data).toString('hex'));
      if (data instanceof Blob) data.arrayBuffer().then((b) => console.log('  blob ' + Buffer.from(b).toString('hex')));
    });
    this.addEventListener('close', (event) => console.log('closed', event.code, event.reason));
  }
};
function kind(value) {
  return value instanceof ArrayBuffer ? 'ArrayBuffer' : value instanceof Blob ? 'Blob' : typeof value;
}

const { outputFiles: [bundle] } = await build({
  stdin: { contents: "export { createWetypeTransport } from './apps/mobile/src/media/direct/wetype.ts';", resolveDir: process.cwd(), loader: 'ts' },
  format: 'esm', platform: 'node', bundle: true, write: false,
});
const { createWetypeTransport } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

const signal = new AbortController().signal;
let stored;
try {
  const transport = await createWetypeTransport({
    sessionID: crypto.randomUUID(),
    signal,
    randomBytes,
    identity: { load: async () => stored, save: async (next) => { stored = next; console.log('  saved identity uin=' + next.uin); }, reject: async () => { stored = undefined; return true; } },
  });
  console.log('HANDSHAKE OK');
  transport.close();
} catch (error) {
  console.log('FAILED:', error?.message ?? error);
}
// The RN WebSocket polyfill has no unref(); exit explicitly once settled.
setTimeout(() => process.exit(0), 250);
