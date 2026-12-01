export interface CompactModelInput {
  id: string;
  name?: string | null;
}

const routePattern = /^(?:~?([a-z0-9][a-z0-9._-]*)\/)?([a-z0-9][a-z0-9._-]*)((?::[a-z0-9][a-z0-9._-]*)*)$/i;
const familyPattern = /^(GPT|Claude|Gemini|DeepSeek|Qwen|Llama|Mistral|Grok)(?=[\s_.-]|\d|$)[\s_.-]*/i;
const modelVersion = /^(?:v?\d+(?:[.-]\d+)*[a-z]?|r\d+[a-z\d]*)$/i;
const modelDescriptors = /^(?:opus|sonnet|haiku|fable|sol|terra|luna|astra|pro|flash|lite|mini|nano|medium|small|large|turbo|max|plus|prime|omni|codex|audio|image|vision|chat|coder|next|preview|experimental|exp|instruct|batch|free|latest|reasoning|thinking|instant|oss|vl|a?\d+(?:\.\d+)?[btkm]|\d{4}(?:-\d{2}-\d{2})?|\d{2}-\d{2})$/i;
const catalogVendorNames = new Map([
  ["cognitivecomputations", "venice"], ["ibm-granite", "ibm"], ["liquid", "liquidai"], ["meta-llama", "meta"],
  ["mistralai", "mistral"], ["nousresearch", "nous"], ["ricursiveai", "ricursive"], ["tngtech", "tng"], ["x-ai", "spacexsi"],
]);
const shortWords: Record<string, string> = {
  contributor: "Contrib", experimental: "Exp", instruct: "Inst", preview: "Prev",
  reasoning: "Rsn", thinking: "Think",
};

function key(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
}

function catalogKey(value: string): string {
  return key(value).replace(/[^a-z0-9]/g, "");
}

function humanToken(word: string): string {
  if (/^(vl|oss|mt|ai|rp)$/i.test(word) || /^a?\d+(?:\.\d+)?[btkm]$/i.test(word)) return word.toUpperCase();
  if (/^v\d/i.test(word)) return `V${word.slice(1)}`;
  if (/^[a-z]+$/.test(word)) return word[0].toUpperCase() + word.slice(1);
  return word;
}

function words(value: string): string[] {
  // Keep release dates and their month-year or month-day forms together.
  return (value.match(/\d{4}-\d{2}-\d{2}|\d{2}-\d{4}|\d{2}-\d{2}|[^\s_()[\]-]+/gu) ?? []).map(humanToken);
}

function wrappedCatalogTitle(name: string, provider: string, slug: string): string | undefined {
  if (!provider) return;
  const [wrapper, title] = name.match(/^([^:]+):\s+([a-z\d_.:+() /-]+)$/i)?.slice(1) ?? [];
  const vendor = catalogKey(wrapper ?? "");
  const route = catalogKey(slug);
  if (title && (vendor === catalogKey(provider) || vendor === catalogVendorNames.get(provider))) {
    const product = catalogKey(words(title)[0] ?? "");
    if (product && route.startsWith(product)) return title;
    // Some catalog titles use a product name that is different from the route's product.
    if ((provider === "google" && /^gemini-/.test(slug) && /^Nano Banana\b/.test(title)) ||
        (provider === "cognitivecomputations" && slug.endsWith("-venice-edition") && title === "Uncensored") ||
        (provider === "deepseek" && route.startsWith(`deepseek${product}`) && /^R\d/.test(title)) ||
        (provider === "mistralai" && slug === "mistral-saba" && title === "Saba") ||
        (provider === "sao10k" && slug.startsWith("l3-") && /^Llama 3\b/.test(title))) return title;
  }
}

function isKnownModelName(name: string): boolean {
  const family = name.match(familyPattern)?.[0];
  if (!family || !/^[a-z\d_.+() -]+$/i.test(name)) return false;
  const tokens = words(name.slice(family.length));
  return tokens.some(token => modelVersion.test(token) || /^latest$/i.test(token)) &&
    tokens.every(token => modelVersion.test(token) || modelDescriptors.test(token));
}

function catalogLabel(title: string, slug: string, variants: string): { label: string; family: string } {
  const display = title.replace(/\s+\(Gemini\b([^()]*)\)/i, (_, technicalName: string) =>
    /\bpreview\b/i.test(technicalName) ? " Preview" : "").replace(/\(older (v\d+)\)/i, "$1");
  const matchedFamily = display.match(familyPattern)?.[1]?.toLowerCase() ?? "";
  const family = matchedFamily === "gpt" ? "GPT" : matchedFamily === "deepseek" ? "DeepSeek" : humanToken(matchedFamily);
  let body = family ? display.replace(familyPattern, "") || family : display;
  if (family) {
    // 6-2-Sol and Sonnet-4-6 are versions. A dated snapshot such as 06-05 is separate.
    body = body.replace(/^(\D*?)(\d)-(\d{1,2})(?=[\s_-]|$)/i, "$1$2.$3");
    body = body.replace(/^(Opus|Sonnet|Haiku|Fable|Sol|Terra|Luna|Astra|Pro|Flash)[ -]+(\d+(?:\.\d+)*)(?=[\s_-]|$)/i, "$2 $1");
  }
  const tokens = words(body);
  // A bare version has little identity even beside a vendor icon.
  if (family && /^\d+(?:\.\d+)*[a-z]?$/i.test(tokens[0]) &&
      tokens.slice(1).every(token => /^(?:batch|free|\d{4}(?:-\d{2}-\d{2})?)$/i.test(token))) {
    tokens.unshift(family);
  }
  // Some catalog titles omit the channel, context window or snapshot carried by the route.
  const routeDetails = slug.match(/(?:^|-)(?:\d{4}-\d{2}-\d{2}|\d{8}|\d{2}-\d{4}|\d{4}|\d{2}-\d{2}|\d+[km]|(?:budget|context)-\d+[km]?|preview|thinking|reasoning|latest)(?=-|$)/gi) ?? [];
  for (const qualifier of [...routeDetails.map(token => token.replace(/^-/, "")), ...variants.split(":").slice(1)]) {
    const fingerprint = catalogKey(qualifier);
    const present = tokens.some(token => {
      const known = catalogKey(token);
      return known === fingerprint || (/^\d{4}$/.test(fingerprint) && /^(v\d{4}|\d{8})$/.test(known) && known.endsWith(fingerprint));
    });
    if (present) continue;
    for (const token of words(qualifier)) {
      if (!tokens.some(existing => key(existing) === key(token))) tokens.push(token);
    }
  }
  const label = tokens.map(token => Object.hasOwn(shortWords, key(token)) ? shortWords[key(token)] : token)
    .join(" ").replace(/\bCustom Tools\b/gi, "Tools");
  return { label, family };
}

function makeLabel({ id, name }: CompactModelInput) {
  const raw = name?.trim();
  const trimmedId = id.trim();
  const [, namespace = "", slug = "", variants = ""] = trimmedId.match(routePattern) ?? [];
  const provider = namespace.toLowerCase();
  const display = raw || trimmedId;
  const hasDisplayName = display !== trimmedId;
  const wrapped = wrappedCatalogTitle(display, provider, slug);
  const standalone = isKnownModelName(display);
  const routeMatchesDisplay = Boolean(slug) &&
    (catalogKey(display) === catalogKey(slug) || catalogKey(display) === catalogKey(slug + variants));
  const routeIsName = !hasDisplayName && (Boolean(provider) || isKnownModelName(slug));
  const title = wrapped || (standalone ? display : routeIsName ? slug : "");
  if (!title) return { id, provider, custom: hasDisplayName, family: "", label: display };
  const useRouteDetails = Boolean(wrapped) || routeIsName || routeMatchesDisplay;
  const normalized = catalogLabel(title, useRouteDetails ? slug : "", useRouteDetails ? variants : "");
  return { id, provider, custom: false, ...normalized, label: normalized.label || display };
}

type Entry = ReturnType<typeof makeLabel>;

function distinctLabel(entry: Entry, used: Set<string>): string {
  const { label, family, provider, id } = entry;
  const hints = [
    family && !key(label).startsWith(`${key(family)} `) ? `${family} ${label}` : "",
    provider ? `${label} ${provider}` : "",
    `${label} ${id}`,
  ];
  const hint = hints.find(candidate => candidate && !used.has(key(candidate)));
  if (hint) return hint;

  // Every route hint can already be a title, including IDs that differ only by case.
  let suffix = 2;
  while (used.has(key(`${label} ${id} ${suffix}`))) suffix++;
  return `${label} ${id} ${suffix}`;
}

/** Derive labels for the complete selector catalog before filtering or sorting. Results follow input order. */
export function compactModelLabels(models: readonly CompactModelInput[]): string[] {
  const entries = models.map(makeLabel);
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    const groupKey = key(entry.label);
    const group = groups.get(groupKey);
    if (group) group.push(entry);
    else groups.set(groupKey, [entry]);
  }
  // Reserve natural titles before generating hints for collisions.
  const used = new Set(groups.keys());
  const labels = new Map<Entry, string>();
  for (const groupKey of [...groups.keys()].sort()) {
    const group = groups.get(groupKey);
    if (!group || group.length < 2) continue;
    group.sort((a, b) => Number(b.custom) - Number(a.custom) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const resolved = new Map<string, string>();
    for (const entry of group) {
      let label = resolved.get(entry.id);
      if (label === undefined) {
        label = resolved.size === 0 ? entry.label : distinctLabel(entry, used);
        used.add(key(label));
        resolved.set(entry.id, label);
      }
      labels.set(entry, label);
    }
  }
  return entries.map(entry => labels.get(entry) ?? entry.label);
}
