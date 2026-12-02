import { readFileSync, writeFileSync } from "node:fs";

const web = readFileSync(new URL("../../../web/app/globals.css", import.meta.url), "utf8");
const appearances = readFileSync(new URL("../../../web/features/settings/components/sections/general/general-appearance.tsx", import.meta.url), "utf8");
const target = new URL("./web-palette.ts", import.meta.url);
const previewTarget = new URL("./web-preview-palette.ts", import.meta.url);
const presets = ["default", ...Array.from(web.matchAll(/^:root\[data-theme="([^"]+)"\] \{/gm), ([, name]) => name)];
const tokens = {
  background: "background",
  surface: "popover",
  pure: "pure",
  pureForeground: "pure-foreground",
  foreground: "foreground",
  muted: "muted-foreground",
  border: "border",
  input: "input",
  bubble: "secondary",
  secondaryForeground: "secondary-foreground",
  accent: "primary",
  primaryForeground: "primary-foreground",
  danger: "destructive",
  dangerForeground: "destructive-foreground",
  controlAccent: "accent",
  focusRing: "ring",
  chart1: "chart-1",
  chart2: "chart-2",
  mutedSurface: "muted",
  sidebarForeground: "sidebar-foreground",
  sidebarAccent: "sidebar-accent",
  sidebarAccentForeground: "sidebar-accent-foreground",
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
const basicPreviews = appearances.slice(appearances.indexOf("const THEME_PREVIEW_PALETTES"), appearances.indexOf("const THEME_PRESET_PREVIEWS"));
const additionalPreviews = appearances.slice(appearances.indexOf("const THEME_PRESET_PREVIEWS"), appearances.indexOf("const FONT_SIZE_OPTIONS"));
const previewTokens = ["background", "sidebar", "surface", "surfaceBorder", "textStrong", "accent"];
const previewEntries = presets.map((preset) => {
  const start = additionalPreviews.indexOf(`value: "${preset}"`);
  if (start < 0) throw new Error(`Missing Web preview ${preset}`);
  const definition = preset === "default" ? basicPreviews : additionalPreviews.slice(start, additionalPreviews.indexOf("\n  },", start));
  const modes = ["light", "dark"].map((mode) => {
    const block = new RegExp(`\\b${mode}: \\{([^}]+)\\}`).exec(definition)?.[1] ?? "";
    const tokens = previewTokens.map((token) => {
      const match = new RegExp(`\\b${token}: "oklch\\(([-\\d.%]+) ([-\\d.]+) ([-\\d.]+)\\)"`).exec(block);
      if (!match) throw new Error(`Missing Web preview colour ${token} for ${preset} ${mode}`);
      return `${token}: "${toHex(match[1], match[2], match[3])}"`;
    }).join(", ");
    return `    ${mode}: { ${tokens} },`;
  });
  return `  ${preset}: {\n${modes.join("\n")}\n  },`;
});
const generatedPreviews = `// Generated from the Web settings appearance previews by extract-web-palette.mjs.\nexport const webPreviewPalette = {\n${previewEntries.join("\n")}\n} as const;\n`;
if (process.argv.includes("--check")) {
  if (readFileSync(target, "utf8").replaceAll("\r\n", "\n") !== generated) throw new Error("Mobile theme colors differ from the Web presets. Rerun extract-web-palette.mjs.");
  if (readFileSync(previewTarget, "utf8").replaceAll("\r\n", "\n") !== generatedPreviews) throw new Error("Mobile theme preview colors differ from the Web presets. Rerun extract-web-palette.mjs.");
} else {
  writeFileSync(target, generated);
  writeFileSync(previewTarget, generatedPreviews);
}
