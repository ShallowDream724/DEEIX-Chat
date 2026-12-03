import { fileURLToPath } from 'node:url';
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeFileSync } from "node:fs";
const wsPath = "C:/Users/dell/Documents/DEEIX/node_modules/.pnpm/ws@8.23.1/node_modules/ws/index.js";
const here = fileURLToPath(new URL("../", import.meta.url));
const out = new URL("probe-bundle.mjs", import.meta.url);
const { outputFiles: [b] } = await build({ stdin: { contents: `export * from ${JSON.stringify(target("doubao.ts"))}; export { setSocketFactory } from ${JSON.stringify(target("socket.ts"))}; export { nodeSocketFactoryWith } from ${JSON.stringify(target("socket-node.ts"))}; export { ProtoWriter } from ${JSON.stringify(target("proto.ts"))};`, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts" }, format: "esm", platform: "node", bundle: true, write: false, external: ["ws"] });
writeFileSync(out, b.contents);
const m = await import(out.href);
const NodeWS = (await import(pathToFileURL(wsPath).href)).default;
m.setSocketFactory(m.nodeSocketFactoryWith(NodeWS));
let saved;
const prior = console.log;
try {
  const t = await m.createDoubaoTransport({ sessionID: crypto.randomUUID(), signal: new AbortController().signal, randomBytes: (await import("node:crypto")).randomBytes, identity: { load: async () => saved, save: async (next) => { saved = next; }, reject: async () => { saved = undefined; return true; } }, saveIdentity: async (n) => { saved = n; } });
  prior("OK");
  t.close();
} catch (e) { prior("FAIL", e.message); }
// 打印 transport 内部错误：捕获时把它带出来
setTimeout(() => process.exit(0), 300);
