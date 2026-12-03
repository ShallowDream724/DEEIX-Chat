import { fileURLToPath } from 'node:url';
import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeFileSync } from "node:fs";
const wsPath = "C:/Users/dell/Documents/DEEIX/node_modules/.pnpm/ws@8.23.1/node_modules/ws/index.js";
const here = fileURLToPath(new URL("../", import.meta.url));
const out = new URL("probe-bundle.mjs", import.meta.url);
const { outputFiles: [b] } = await build({ stdin: { contents: `export { setSocketFactory, connect } from ${JSON.stringify(target("socket.ts"))}; export { nodeSocketFactoryWith } from ${JSON.stringify(target("socket-node.ts"))};`, resolveDir: fileURLToPath(new URL(".", import.meta.url)), loader: "ts" }, format: "esm", platform: "node", bundle: true, write: false, external: ["ws"] });
writeFileSync(out, b.contents);
const m = await import(out.href);
const NodeWS = (await import(pathToFileURL(wsPath).href)).default;
m.setSocketFactory(m.nodeSocketFactoryWith(NodeWS));
const dev = process.argv[2];
const c = await m.connect({ url: "wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws?aid=401734&device_id=" + dev, headers: { "Proto-Version": "v2" }, signal: new AbortController().signal, openTimeout: 8000 });
const send = (o) => c.send(new TextEncoder().encode(JSON.stringify(o)));
send({ namespace: "ASR", event: "StartTask", token: "OrnqKvSSrs", task_id: "11111111-2222-3333-4444-555555555555" });
for (let i = 0; i < 3; i++) {
  const r = await c.receive(5000).catch((e) => "ERR " + e.message);
  if (typeof r === "string") { console.log(r); break; }
  console.log(r.binary ? "BIN " + Buffer.from(r.bytes).toString("hex") : "JSON " + JSON.stringify(r.event));
}
c.close(); setTimeout(() => process.exit(0), 200);

