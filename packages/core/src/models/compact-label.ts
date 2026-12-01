/** A UI alias and a catalog title are optional. The ID stays untouched for routing. */
export interface CompactModelInput {
  id: string;
  name?: string | null;
  alias?: string | null;
}

const LIMIT = 22;
const familyPattern = /^(GPT|Claude|Gemini|DeepSeek|Qwen|Llama|Mistral|Grok)(?=[\s_.-]|\d|$)[\s_.-]*/i;
const shortWords: Record<string, string> = {
  contributor: "Contr.", experimental: "Exp", instruct: "Inst", preview: "Prev",
  reasoning: "Rsn", thinking: "Think",
};

function key(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

// Approximate display columns across native/web fonts without requiring Intl.Segmenter.
function width(char: string): number {
  if (/[\p{Mark}\u200d]/u.test(char)) return 0;
  return /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60]/u.test(char) ? 2 : 1;
}

function columns(value: string): number {
  return Array.from(value).reduce((total, char) => total + width(char), 0);
}

function take(chars: string[], limit: number): string[] {
  let used = 0;
  for (let i = 0; i < chars.length; i++) {
    used += width(chars[i]);
    if (used > limit) return chars.slice(0, i);
  }
  return chars;
}

function fit(value: string, limit = LIMIT): string {
  if (columns(value) <= limit) return value;
  const chars = Array.from(value);
  const tail = take([...chars].reverse(), Math.floor((limit - 1) / 2)).reverse().join("").trimStart();
  const head = take(chars, limit - 1 - columns(tail)).join("").trimEnd();
  return `${head}…${tail}`;
}

function humanToken(word: string): string {
  if (/^(vl|oss|mt|ai|rp)$/i.test(word) || /^a?\d+(?:\.\d+)?[btkm]$/i.test(word)) return word.toUpperCase();
  if (/^v\d/i.test(word)) return `V${word.slice(1)}`;
  if (/^[a-z]+$/.test(word)) return word[0].toUpperCase() + word.slice(1);
  return word;
}

function words(value: string): string[] {
  // Treat release dates as one token, including the month-year format used by Cohere.
  return (value.match(/\d{4}-\d{2}-\d{2}|\d{2}-\d{4}|\d{2}-\d{2}|[^\s_()[\]-]+/gu) ?? []).map(humanToken);
}

function fitWords(tokens: string[]): string {
  const title = tokens.join(" ");
  if (columns(title) <= LIMIT) return title;
  let text = title.replace(/\bCustom Tools\b/gi, "Tools").replace(/\b[a-z]+\b/gi, word =>
    Object.hasOwn(shortWords, key(word)) ? shortWords[key(word)] : word);
  if (columns(text) <= LIMIT) return text;
  // Pack a product and its generation together before shortening any names (Nemotron3.5).
  text = text.replace(/^([A-Za-z]+) (?=\d)/, "$1");
  const excess = columns(text) - LIMIT;
  if (excess <= 0) return text;
  // Shorten at most one long word. Leave tiers, flags, dates and parameter sizes legible.
  const longest = (text.match(/[A-Za-z]{5,}/g) ?? [])
    .filter(word => !/^(latest|batch|flash|fable|astra|terra|sonnet|haiku|instruct|preview)$/i.test(word))
    .sort((a, b) => b.length - a.length)[0];
  if (longest && longest.length - excess >= 3) {
    return text.replace(longest, `${longest.slice(0, longest.length - excess - 1)}.`);
  }
  return fit(text);
}

function makeLabel(model: CompactModelInput) {
  const id = model.id.trim();
  const leaf = id.split("/").pop() ?? id;
  const [slug, ...routeVariants] = leaf.split(":");
  const raw = model.name?.trim();
  const catalogName = raw && raw !== id ? raw : slug;
  const title = catalogName.replace(/^.{1,60}?:\s+/u, "").trim();
  // Catalog image entries put the alternate technical name in parentheses after the product name.
  const display = title.replace(/\s+\(Gemini\b([^()]*)\)/i, (_, technicalName: string) =>
    /\bpreview\b/i.test(technicalName) ? " Preview" : "").replace(/\(older (v\d+)\)/i, "$1");
  const matchedFamily = key(display.match(familyPattern)?.[1] ?? "");
  const family = matchedFamily === "gpt" ? "GPT" : matchedFamily === "deepseek" ? "DeepSeek" : humanToken(matchedFamily);
  let body = family ? display.replace(familyPattern, "") || family : display;
  if (family) {
    // 6-2-Sol and Sonnet-4-6 are version notations. A dated snapshot like 06-05 is separate.
    body = body.replace(/^(\D*?)(\d)-(\d{1,2})(?=[\s_-]|$)/i, "$1$2.$3");
    body = body.replace(/^(Opus|Sonnet|Haiku|Fable|Sol|Terra|Luna|Astra|Pro|Flash)[ -]+(\d+(?:\.\d+)*)(?=[\s_-]|$)/i, "$2 $1");
  }
  const tokens = words(body);
  // A bare version has little identity even beside a vendor icon.
  if (family && /^\d+(?:\.\d+)*[a-z]?$/i.test(tokens[0]) &&
      tokens.slice(1).every(token => /^(?:batch|free|\d{4}(?:-\d{2}-\d{2})?)$/i.test(token))) {
    tokens.unshift(family);
  }
  // Some providers publish the channel, context or snapshot only in the route ID.
  const routeDetails = slug.match(/(?:^|-)(\d{4}-\d{2}-\d{2}|\d{8}|\d{2}-\d{4}|\d{4}|\d{2}-\d{2}|\d+[km]|(?:budget|context)-\d+[km]?|preview|thinking|reasoning|latest)(?=-|$)/gi) ?? [];
  const qualifiers = [...routeDetails.map(token => token.replace(/^-/, "")), ...routeVariants];
  for (const qualifier of qualifiers) {
    const fingerprint = key(qualifier).replace(/-/g, "");
    const present = tokens.some(token => {
      const known = key(token).replace(/-/g, "");
      return known === fingerprint || (/^\d{4}$/.test(fingerprint) && /^(v\d{4}|\d{8})$/.test(known) && known.endsWith(fingerprint));
    });
    if (fingerprint && !present) {
      for (const token of words(qualifier)) {
        if (!tokens.some(existing => key(existing) === key(token))) tokens.push(token);
      }
    }
  }
  const alias = model.alias?.trim();
  const provider = id.includes("/") ? id.split("/")[0].replace(/^~/, "") : "";
  return { id, label: alias ? fit(alias) : fitWords(tokens) || "Model", alias: Boolean(alias), family, slug, provider };
}

type Entry = ReturnType<typeof makeLabel>;

function withHint(label: string, hint: string): string {
  const tail = fit(hint, 9);
  return `${fit(label, LIMIT - columns(tail) - 3)} · ${tail}`;
}

/**
 * Derive labels for the complete selector catalog before filtering or sorting.
 * Each distinct ID has a distinct label (case-insensitively); results follow input order.
 */
export function compactModelLabels(models: readonly CompactModelInput[]): string[] {
  const entries = models.map(makeLabel);
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const groupKey = key(entry.label);
    const group = groups.get(groupKey);
    if (group) group.push(entry);
    else groups.set(groupKey, [entry]);
  }
  const used = new Set(groups.keys());
  const labels = new Map<Entry, string>();
  // Reserve every natural label first so a generated label cannot steal another row's name.
  for (const groupKey of [...groups.keys()].sort()) {
    const group = groups.get(groupKey) ?? [];
    if (group.length <= 1) continue;
    group.sort((a, b) => Number(b.alias) - Number(a.alias) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const hints = group.map(entry => [...new Set([entry.family, ...words(entry.slug), entry.provider].filter(Boolean))]);
    const owners = new Map<string, Set<string>>();
    for (let i = 0; i < group.length; i++) {
      for (const hint of hints[i]) {
        const ids = owners.get(key(hint)) ?? new Set<string>();
        ids.add(group[i].id);
        owners.set(key(hint), ids);
      }
    }
    const resolved = new Map<string, string>();
    let ordinal = 2;
    for (let i = 0; i < group.length; i++) {
      const entry = group[i];
      let label = resolved.get(entry.id);
      if (label === undefined) {
        label = entry.label;
        if (resolved.size > 0) {
          for (const hint of hints[i]) {
            if (owners.get(key(hint))?.size !== 1 || key(entry.label).includes(key(hint))) continue;
            const candidate = hint === entry.family ? fitWords([hint, ...entry.label.split(" ")]) : withHint(entry.label, hint);
            if (!used.has(key(candidate))) {
              label = candidate;
              break;
            }
          }
          while (used.has(key(label))) label = withHint(entry.label, `#${ordinal++}`);
          used.add(key(label));
        }
        resolved.set(entry.id, label);
      }
      labels.set(entry, label);
    }
  }
  return entries.map(entry => labels.get(entry) ?? entry.label);
}
