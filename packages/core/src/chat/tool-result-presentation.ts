import { parseJSON } from "../type-guards.ts";

// URL parsing uses the host's URL constructor without importing DOM types.
declare const URL: new (input: string) => {
  protocol: string;
  hostname: string;
  username: string;
  password: string;
};

export type ToolResultCategory = "web_search" | "web_read" | "code_execution" | "image_generation" | "shell" | "generic";

export type ToolResultDescriptor = {
  name?: string;
  type?: string;
  input?: unknown;
  output?: unknown;
};

export type ToolSearchSource = {
  url: string;
  title: string;
  snippet: string;
  iconURL?: string;
  siteName?: string;
};

export type ToolSearchSite = { hostname: string; label: string; iconURL?: string; sources: ToolSearchSource[] };

export type ToolTraceCall = {
  tool_call_id?: string;
  id?: string;
  call_id?: string;
  detail_run_id?: string;
  name?: string;
  display_name?: string;
  type?: string;
  status?: string;
  latency_ms?: number;
  error?: string;
  input?: string;
  input_preview?: string;
  input_detail?: string;
  output?: string;
  output_text?: string;
  output_preview?: string;
  output_detail?: string;
  output_presentation?: unknown;
  source_icons?: unknown;
  action?: string;
  input_size?: number;
};

const TOOL_PAYLOAD_MAX_DEPTH = 24;
const TOOL_PAYLOAD_MAX_NODES = 2048;
const TOOL_PAYLOAD_MAX_RESULTS = 64;
const TOOL_EMBEDDED_JSON_MAX_CHARS = 64 * 1024;
const SEARCH_QUERY_KEYS = new Set(["q", "query", "queries", "search_query", "search_queries", "search_term", "web_search_queries"]);

const SEARCH_CONTAINER_KEYS = new Set([
  "citations",
  "documents",
  "grounding_chunks",
  "grounding_supports",
  "matches",
  "organic",
  "results",
  "search_results",
  "sources",
]);

const SEARCH_URL_KEYS = ["url", "uri", "link", "href", "retrievedUrl", "retrieved_url", "sourceUrl", "source_url"];
const SEARCH_TITLE_KEYS = ["title", "name", "pageTitle", "page_title"];
const SEARCH_SNIPPET_KEYS = ["snippet", "description", "summary", "excerpt", "content", "text"];
const SEARCH_ICON_KEYS = ["favicon_url", "faviconURL", "faviconUrl", "favicon", "site_icon", "siteIcon", "siteIconURL"];
const SEARCH_ICON_FIELDS = new Set(SEARCH_ICON_KEYS.map(normalizeIdentifier));
const SEARCH_LABELED_SOURCE_PATTERN = /(?:^|\n|["'])\s*(?:title|标题)\s*[:：]\s*([^\r\n]+)\r?\n\s*(?:url|链接)\s*[:：]\s*(https?:\/\/[^\s]+)/gim;
const SEARCH_MARKDOWN_SOURCE_PATTERN = /\[([^\]\r\n]+)\]\((https?:\/\/[^\s)]+)\)/g;

export function isToolPayloadRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function readToolPayloadString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function parseToolTraceCalls(payloadJSON: string | undefined): ToolTraceCall[] {
  if (!payloadJSON) return [];
  const payload = parseJSON(payloadJSON);
  if (!isToolPayloadRecord(payload) || !Array.isArray(payload.tool_calls)) return [];
  return payload.tool_calls.flatMap((item): ToolTraceCall[] => {
    if (!isToolPayloadRecord(item)) return [];
    const raw = (key: string) => typeof item[key] === "string" ? item[key] : undefined;
    return [{
      tool_call_id: raw("tool_call_id"), id: raw("id"), call_id: raw("call_id"), detail_run_id: raw("detail_run_id"),
      name: raw("name"), display_name: raw("display_name") ?? raw("displayName"), type: raw("type"),
      status: raw("status"), latency_ms: readToolPayloadNumber(item.latency_ms) ?? undefined, error: raw("error"),
      input: raw("input"), input_preview: raw("input_preview"), input_detail: raw("input_detail"),
      output: raw("output"), output_text: raw("output_text"), output_preview: raw("output_preview"),
      output_detail: raw("output_detail"), output_presentation: item.output_presentation,
      source_icons: item.source_icons, action: raw("action"),
      input_size: readToolPayloadNumber(item.input_size) ?? undefined,
    }];
  });
}

export function toolTraceCallID(call: ToolTraceCall): string {
  return call.tool_call_id?.trim() || call.id?.trim() || call.call_id?.trim() || "";
}

export function toolTraceInput(call: ToolTraceCall): string {
  return call.input_detail || call.input || call.input_preview || "";
}

export function toolTraceOutput(call: ToolTraceCall): string {
  return call.output_detail || call.output || call.output_text || call.output_preview || "";
}

export function toolTraceCategory(call: ToolTraceCall): ToolResultCategory {
  return resolveToolResultCategory({ name: call.name, type: call.action || call.type, input: parseToolPayload(toolTraceInput(call)), output: call.output_presentation ?? parseToolPayload(toolTraceOutput(call)) });
}

export function toolTraceSearchSites(call: ToolTraceCall, fullOutput?: string): ToolSearchSite[] {
  return groupToolSearchSites(collectToolSearchSources(call.source_icons, call.output_presentation, parseToolPayload(fullOutput || toolTraceOutput(call))));
}

export function toolTraceStatus(status: string | undefined): "active" | "done" | "failed" | "incomplete" | "unknown" {
  switch (status?.trim().toLowerCase()) {
    case "running": case "requested": case "streaming": case "queued": case "in_progress": case "searching": return "active";
    case "success": case "completed": case "reused": return "done";
    case "error": case "failed": return "failed";
    case "incomplete": case "cancelled": case "canceled": case "interrupted": return "incomplete";
    default: return "unknown";
  }
}

export function readToolPayloadNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function readToolPayloadBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function firstToolPayloadString(record: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = readToolPayloadString(record[key]);
    if (value) return value;
  }
  return "";
}

export function formatToolPayload(value: string | undefined): string {
  const text = value?.trim();
  if (!text) return "";
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

export function parseToolPayload(value: string | undefined): unknown {
  const text = value?.trim();
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return text;
  }
}

export function isChat01ToolInput(input: unknown, callID?: string): boolean {
  return (isToolPayloadRecord(input) && input.provider === "chat01") || Boolean(callID?.startsWith("chat01:"));
}

export function toolPresentationInput(input: unknown, callID?: string): unknown {
  if (!isChat01ToolInput(input, callID) || !isToolPayloadRecord(input)) return input;
  const { provider: _provider, record, ...parameters } = input;
  if (record === undefined) return parameters;
  const parsedRecord = typeof record === "string" ? parseToolPayload(record) : record;
  if (isToolPayloadRecord(parsedRecord)) return { ...parsedRecord, ...parameters };
  if (Object.keys(parameters).length === 0) return parsedRecord;
  return { ...parameters, record: parsedRecord };
}

export function prepareToolArguments(input: unknown): {
  raw: string;
  arguments: Array<{ key: string; text: string; compact: boolean }>;
} {
  if (!isToolPayloadRecord(input)) {
    return { raw: readToolPayloadString(input), arguments: [] };
  }
  return {
    raw: "",
    arguments: Object.entries(input).map(([key, value]) => {
      const text = formatArgumentValue(value);
      const compact = (value === null || ["string", "number", "boolean"].includes(typeof value))
        && !text.includes("\n") && text.length <= 48;
      return { key, text, compact };
    }),
  };
}

function formatArgumentValue(value: unknown): string {
  try {
    if (Array.isArray(value)) {
      return value.map((item) => (typeof item === "object" ? JSON.stringify(item) : String(item))).join(", ");
    }
    if (typeof value === "object" && value !== null) {
      return Object.entries(value)
        .map(([key, item]) => `${key}: ${typeof item === "object" ? JSON.stringify(item) : String(item)}`)
        .join(", ");
    }
  } catch {
    return String(value);
  }
  return String(value);
}

function parseEmbeddedJSON(value: string): unknown {
  const text = value.trim();
  if (
    text.length < 2
    || text.length > TOOL_EMBEDDED_JSON_MAX_CHARS
    || !((text.startsWith("{") && text.endsWith("}")) || (text.startsWith("[") && text.endsWith("]")))
  ) {
    return null;
  }
  return parseJSON(text) ?? null;
}

export function walkToolPayload(value: unknown, visit: (item: unknown, key?: string) => void) {
  const pending: Array<{ value: unknown; key?: string; depth: number }> = [{ value, depth: 0 }];
  const visited = new Set<object>();
  let traversed = 0;

  while (pending.length > 0 && traversed < TOOL_PAYLOAD_MAX_NODES) {
    const current = pending.pop();
    if (!current) break;
    traversed += 1;
    visit(current.value, current.key);

    if (current.depth >= TOOL_PAYLOAD_MAX_DEPTH) continue;

    if (typeof current.value === "string") {
      const embedded = parseEmbeddedJSON(current.value);
      if (embedded !== null) {
        pending.push({ value: embedded, key: current.key, depth: current.depth + 1 });
      }
      continue;
    }
    if (current.value === null || typeof current.value !== "object" || visited.has(current.value)) {
      continue;
    }
    visited.add(current.value);

    if (Array.isArray(current.value)) {
      for (let index = current.value.length - 1; index >= 0; index -= 1) {
        if (traversed + pending.length >= TOOL_PAYLOAD_MAX_NODES) break;
        pending.push({ value: current.value[index], depth: current.depth + 1 });
      }
      continue;
    }

    for (const [key, item] of Object.entries(current.value).reverse()) {
      if (traversed + pending.length >= TOOL_PAYLOAD_MAX_NODES) break;
      pending.push({ value: item, key, depth: current.depth + 1 });
    }
  }
}

export function collectToolSearchQueries(...values: unknown[]): string[] {
  const queries = new Set<string>();
  for (const value of values) {
    walkToolPayload(value, (item, key) => {
      if (!key || !SEARCH_QUERY_KEYS.has(normalizeIdentifier(key))) return;
      for (const entry of Array.isArray(item) ? item : [item]) {
        const text = readToolPayloadString(entry);
        if (text && queries.size < TOOL_PAYLOAD_MAX_RESULTS) queries.add(text);
      }
    });
  }
  return [...queries];
}

export function collectToolStrings(value: unknown, keys: string[], preserveWhitespace = false): string[] {
  const acceptedKeys = new Set(keys.map(normalizeIdentifier));
  const result = new Set<string>();
  walkToolPayload(value, (item, key) => {
    if (result.size >= TOOL_PAYLOAD_MAX_RESULTS || !key || !acceptedKeys.has(normalizeIdentifier(key))) return;
    const text = readToolPayloadString(item);
    if (text) result.add(preserveWhitespace && typeof item === "string" ? item : text);
  });
  return Array.from(result);
}

function normalizeImageSource(value: string): string {
  const text = value.trim();
  if (!text) return "";
  if (/^(https?:|blob:)/i.test(text)) return text;
  if (/^\/api\/v1\/(?:files\/[^/]+\/content|temporary-chat\/files\/[^/]+)(?:\?.*)?$/u.test(text)) return text;
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(text)) return text;
  if (/^[A-Za-z0-9+/=\s]+$/.test(text) && text.replace(/\s/g, "").length > 80) {
    return `data:image/png;base64,${text.replace(/\s/g, "")}`;
  }
  return "";
}

export function collectToolImageSources(value: unknown): string[] {
  const result = new Set<string>();
  walkToolPayload(value, (item) => {
    if (result.size >= TOOL_PAYLOAD_MAX_RESULTS) return;
    const source = normalizeImageSource(readToolPayloadString(item));
    if (source) result.add(source);
  });
  return Array.from(result);
}

export function normalizeHTTPLink(value: string): string {
  const text = value.trim();
  try {
    const parsed = new URL(text);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.username && !parsed.password ? text : "";
  } catch {
    return "";
  }
}

export function collectToolSearchSources(...values: unknown[]): ToolSearchSource[] {
  const sources = new Map<string, ToolSearchSource>();
  for (const value of values) {
    walkToolPayload(value, (item, key) => {
      if (key && SEARCH_ICON_FIELDS.has(normalizeIdentifier(key))) return;
      if (typeof item === "string") {
        collectTextSearchSources(item, sources);
        return;
      }
      if (isToolPayloadRecord(item)) {
        addSearchSource(sources, {
          uri: firstToolPayloadString(item, SEARCH_URL_KEYS),
          title: firstToolPayloadString(item, SEARCH_TITLE_KEYS),
          snippet: firstToolPayloadString(item, SEARCH_SNIPPET_KEYS),
          iconURL: searchSiteIcon(item),
          siteName: firstToolPayloadString(item, ["site_name", "siteName", "publisher", "display_domain", "displayDomain"]),
        });
      }
    });
  }
  return Array.from(sources.values());
}

function searchSiteIcon(item: Record<string, unknown>): string {
  for (const key of SEARCH_ICON_KEYS) {
    const value = item[key];
    const url = isToolPayloadRecord(value) ? firstToolPayloadString(value, SEARCH_URL_KEYS) : readToolPayloadString(value);
    const icon = normalizeToolSiteIcon(url);
    if (icon) return icon;
  }
  return "";
}

function addSearchSource(sources: Map<string, ToolSearchSource>, source: Omit<ToolSearchSource, "url"> & { uri: string }) {
  const url = normalizeHTTPLink(source.uri);
  if (!url) return;
  const current = sources.get(url);
  if (!current && sources.size >= TOOL_PAYLOAD_MAX_RESULTS) return;
  sources.set(url, {
    url, title: current?.title || source.title.trim(), snippet: current?.snippet || source.snippet.trim(),
    iconURL: current?.iconURL || source.iconURL || undefined,
    siteName: current?.siteName || source.siteName || undefined,
  });
}

function collectTextSearchSources(value: string, sources: Map<string, ToolSearchSource>) {
  const text = value.replaceAll("\\r\\n", "\n").replaceAll("\\n", "\n");
  for (const match of text.matchAll(SEARCH_LABELED_SOURCE_PATTERN)) {
    addSearchSource(sources, { title: match[1] || "", uri: (match[2] || "").replace(/[.,;:!?，。；：！？\])}'"]+$/u, ""), snippet: "" });
  }
  for (const match of text.matchAll(SEARCH_MARKDOWN_SOURCE_PATTERN)) {
    addSearchSource(sources, { title: match[1] || "", uri: match[2] || "", snippet: "" });
  }
}

function normalizeToolSiteIcon(value: string): string {
  if (/^data:image\/(?:png|jpe?g|webp|gif|x-icon);base64,[a-z0-9+/=]+$/i.test(value) && value.length <= 16 * 1024) return value;
  return normalizeHTTPLink(value);
}

export function groupToolSearchSites(sources: ToolSearchSource[]): ToolSearchSite[] {
  const sites = new Map<string, ToolSearchSite>();
  for (const source of sources) {
    const hostname = new URL(source.url).hostname.toLowerCase().replace(/^www\./, "");
    const current = sites.get(hostname);
    if (current) {
      current.sources.push(source);
      current.iconURL ||= source.iconURL;
    } else {
      sites.set(hostname, { hostname, label: hostname, iconURL: source.iconURL, sources: [source] });
    }
  }
  return [...sites.values()].map((site) => ({
    ...site,
    label: site.sources.find((source) => source.siteName)?.siteName || site.hostname,
  }));
}

export function toolSearchSiteLabel(site: ToolSearchSite): string {
  const title = site.sources.length === 1 ? site.sources[0].title : "";
  return title && !/^https?:\/\//i.test(title) && title.toLowerCase() !== site.hostname ? title : site.label;
}

export function toolSearchIconLimit(width: number): number {
  if (width >= 720) return 8;
  if (width >= 560) return 6;
  if (width >= 420) return 5;
  if (width >= 320) return 4;
  return width >= 240 ? 3 : 2;
}

export function toolSearchSiteRowLimit(width: number): number {
  return width >= 560 ? 6 : 5;
}

export function toolSearchIconSites(...groups: ToolSearchSite[][]): ToolSearchSite[] {
  const icons = new Map<string, ToolSearchSite>();
  for (const sites of groups) {
    for (const site of sites) {
      if (site.iconURL && !icons.has(site.hostname)) icons.set(site.hostname, { ...site, sources: [] });
      if (icons.size >= 8) return [...icons.values()];
    }
  }
  return [...icons.values()];
}

export function defaultToolSoftWrap(value: string, kind?: string): boolean {
  if (kind === "code" || kind === "command") return false;
  const lines = value.slice(0, 8192).split("\n");
  return lines.filter((line) => /\S(?: {2,}|\t)\S/.test(line)).length < 3;
}

export function collectToolNarrativeText(value: unknown): string {
  if (!isToolPayloadRecord(value) || !Array.isArray(value.content)) return "";
  return value.content
    .flatMap((item) => {
      if (!isToolPayloadRecord(item)) return [];
      const text = readToolPayloadString(item.text);
      return text && parseEmbeddedJSON(text) === null ? [text] : [];
    })
    .join("\n\n");
}

export function countToolPayloadItems(value: unknown, keys: string[]): number {
  const acceptedKeys = new Set(keys.map(normalizeIdentifier));
  let count = 0;
  walkToolPayload(value, (item, key) => {
    if (!key || !acceptedKeys.has(normalizeIdentifier(key))) return;
    if (Array.isArray(item)) {
      count = Math.max(count, item.length);
      return;
    }
    const numeric = readToolPayloadNumber(item);
    if (numeric !== null) count = Math.max(count, numeric);
  });
  return count;
}

function normalizeIdentifier(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function identifierTokens(...values: Array<string | undefined>): Set<string> {
  return new Set(
    values
      .flatMap((value) => normalizeIdentifier(value || "").split("_"))
      .filter(Boolean),
  );
}

function includesNormalizedIdentifier(values: Array<string | undefined>, candidates: string[]): boolean {
  const normalized = values.map((value) => normalizeIdentifier(value || ""));
  return candidates.some((candidate) => normalized.some((value) => value.includes(candidate)));
}

function hasSearchSemantics(name: string | undefined, type: string | undefined): boolean {
  const values = [name, type];
  const tokens = identifierTokens(...values);
  const subject = ["web", "internet", "google", "bing", "deepseek", "url"].some((value) => tokens.has(value));
  if (tokens.has("crawler") || tokens.has("crawling")) return true;
  return values.some((value) => normalizeIdentifier(value || "") === "search")
    || (subject && (tokens.has("search") || tokens.has("browse")));
}

function hasSearchPayloadShape(value: unknown): boolean {
  let found = false;
  walkToolPayload(value, (_item, key) => {
    if (key && SEARCH_CONTAINER_KEYS.has(normalizeIdentifier(key))) found = true;
  });
  return found;
}

function hasQueryInput(value: unknown): boolean {
  let found = false;
  walkToolPayload(value, (item, key) => {
    if (!key || !["q", "query", "queries", "search_query", "search_term"].includes(normalizeIdentifier(key))) return;
    found = Boolean(readToolPayloadString(item) || (Array.isArray(item) && item.length > 0));
  });
  return found;
}

export function resolveToolResultCategory(descriptor: ToolResultDescriptor): ToolResultCategory {
  const { name, type, input, output } = descriptor;
  const values = [name, type];
  const actions = collectToolStrings(input, ["action", "kind", "type"]);
  if (includesNormalizedIdentifier([...values, ...actions], ["web_read", "url_context", "web_fetch", "open_page", "read_url", "read_page", "read_link", "find_in_page"])) {
    return "web_read";
  }

  if (
    hasSearchSemantics(name, type)
    || (collectToolSearchSources(output).length > 0 && (hasSearchPayloadShape(output) || hasQueryInput(input)))
  ) {
    return "web_search";
  }
  if (includesNormalizedIdentifier(values, ["code_interpreter", "code_execution", "execute_code", "python_execution"])) {
    return "code_execution";
  }
  if (includesNormalizedIdentifier(values, ["image_generation", "generate_image", "image_generator"])) {
    return "image_generation";
  }
  if (identifierTokens(...values).has("shell") || includesNormalizedIdentifier(values, ["terminal_execution"])) {
    return "shell";
  }
  return "generic";
}
