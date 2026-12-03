import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
const target = (name) => fileURLToPath(new URL('../' + name, import.meta.url));

// End-to-end probe: real upstream, synthetic speech, no DEEIX involvement.
// Opus framing mirrors the Android MediaCodec encoder at 16 kHz mono, 20 ms.
//
// Two recordings run back to back on one identity and one scope, which exercises
// the connection pool: the second attempt must skip the handshake and still get
// the right text.
const output = new URL('probe-bundle.mjs', import.meta.url);
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `export { createWetypeTransport } from ${JSON.stringify(target('wetype.ts'))}; export { encodeOpus } from ${JSON.stringify(fileURLToPath(new URL('probe-opus.ts', import.meta.url)))};`,
    resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts',
  },
  nodePaths: [fileURLToPath(new URL('../../../../../web/node_modules', import.meta.url))],
  format: 'esm', platform: 'node', bundle: true, write: false,
});
// libopus-wasm locates its .wasm relative to import.meta.url, so the bundle has
// to exist on disk rather than in a data URL.
writeFileSync(output, bundle.contents);
const { createWetypeTransport, encodeOpus } = await import(output.href);

const pcm = new Uint8Array(readFileSync(fileURLToPath(new URL('../../../../../../Temp/probe16k.pcm', import.meta.url))));
const packets = await encodeOpus(pcm);
const signal = new AbortController().signal;
let stored;

async function record(label) {
  const started = Date.now();
  const snapshots = [];
  try {
    const transport = await createWetypeTransport({
      sessionID: crypto.randomUUID(),
      signal,
      randomBytes,
      scope: 'probe|wetype',
      identity: { load: async () => stored, save: async (next) => { stored = next; }, reject: async () => { stored = undefined; return true; } },
    });
    const readyAt = Date.now();
    transport.onSnapshot = (text) => snapshots.push(text);
    for (const packet of packets) transport.push(packet);
    const text = await transport.finish();
    console.log(`${label}: ready ${readyAt - started} ms, final ${Date.now() - readyAt} ms`);
    console.log(`${label} TEXT:`, JSON.stringify(text));
    transport.close();
  } catch (error) {
    console.log(`${label} FAILED after ${Date.now() - started} ms:`, error?.message ?? error);
  }
}

await record('cold');
await record('warm');
setTimeout(() => process.exit(0), 250);
