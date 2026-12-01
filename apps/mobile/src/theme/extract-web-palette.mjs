import { readFileSync, writeFileSync } from "node:fs";

const web = readFileSync(new URL("../../../web/app/globals.css", import.meta.url), "utf8");
const target = new URL("./web-palette.ts", import.meta.url);
const presets = ["default", ...Array.from(web.matchAll(/^:root\[data-theme="([^"]+)"\] \{/gm), ([, name]) => name)];
const tokens = {
  background: "background",
  surface: "popover",
  foreground: "foreground",
  muted: "muted-foreground",
  border: "border",
  input: "input",
  bubble: "secondary",
  accent: "primary",
  danger: "destructive",
};

function toHex(lightness, chroma, hue) {
  const light = lightness.endsWith("%") ? Number.parseFloat(lightness) / 100 : Number(lightness);
  const radians = Number(hue) * Math.PI / 180;
  const a = Number(chroma) * Math.cos(radians);
  const b = Number(chroma) * Math.sin(radians);
  const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (light - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
  return "#" + linear.map((channel) => {
    const clamped = Math.max(0, Math.min(1, channel));
    const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055;
    return Math.round(255 * encoded).toString(16).padStart(2, "0");
  }).join("");
}

function colorsFor(selector) {
  const start = web.indexOf(`\n${selector} {`);
  if (start < 0) throw new Error(`Missing Web selector ${selector}`);
  const block = web.slice(start, web.indexOf("\n}", start));
  return Object.entries(tokens).map(([name, token]) => {
    const match = new RegExp(`--${token}: oklch\\(([-\\d.%]+) ([-\\d.]+) ([-\\d.]+)\\);`).exec(block);
    if (!match) throw new Error(`Missing Web colour ${token} in ${selector}`);
    return `${name}: "${toHex(match[1], match[2], match[3])}"`;
  }).join(", ");
}

const entries = presets.map((preset) => {
  const attribute = preset === "default" ? "" : `[data-theme="${preset}"]`;
  return `  ${preset}: {\n    light: { ${colorsFor(`:root${attribute}`)} },\n    dark: { ${colorsFor(`.dark${attribute}`)} },\n  },`;
});
const generated = `// Generated from apps/web/app/globals.css by extract-web-palette.mjs.\nexport const webPalette = {\n${entries.join("\n")}\n} as const;\n`;
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8").replaceAll("\r\n", "\n") !== generated) throw new Error("Mobile theme colors differ from the Web presets. Rerun extract-web-palette.mjs.");
} else {
  writeFileSync(target, generated);
}
