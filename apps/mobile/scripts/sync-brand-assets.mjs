import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Regenerate the checked-in native assets from the Web brand when it changes.
const mobile = fileURLToPath(new URL("../", import.meta.url));
const web = fileURLToPath(new URL("../../web/", import.meta.url));
const requireWeb = createRequire(join(web, "package.json"));
const sharp = createRequire(requireWeb.resolve("next/package.json"))("sharp");
const lobehub = join(dirname(requireWeb.resolve("@lobehub/icons-static-svg/package.json")), "icons");
const assets = join(mobile, "assets");
const providers = join(assets, "identity-providers");
mkdirSync(providers, { recursive: true });

await sharp(join(web, "public/logo.svg"))
  .resize({ width: 640 }).png().toFile(join(assets, "login-logo.png"));

// 46dp of ink on the 108dp foreground sits inside Android's 66dp safe circle.
const mark = await sharp(join(web, "public/pwa/icon.svg"), { density: 1200 }).trim().png().toBuffer();
const foreground = await sharp(mark).resize(460, 460, { fit: "inside" }).png().toBuffer();
await sharp({ create: { width: 1080, height: 1080, channels: 4, background: "#00000000" } })
  .composite([{ input: foreground, gravity: "centre" }]).png().toFile(join(assets, "launcher-foreground.png"));

const local = { discord: "discord", facebook: "facebook", linuxdo: "linux-do", x: "x" };
const library = ["apple", "github", "google", "huggingface", "microsoft", "vercel"];
const sources = [...Object.entries(local).map(([key, name]) => [key, join(web, "public/identity-providers", name + ".svg")]),
  ...library.map(key => [key, join(lobehub, key + ".svg")])];
for (const [name, source] of sources) {
  await sharp(source, { density: 300 }).resize(96, 96, { fit: "contain", background: "#00000000" })
    .png().toFile(join(providers, name + ".png"));
}
