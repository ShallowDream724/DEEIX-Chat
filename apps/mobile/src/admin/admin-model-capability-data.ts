import { isRow, parseChoices } from './admin-resource-data';
import type { AdminRow } from './admin-types';

export const contextAliases = ['contextWindow', 'context_window', 'contextWindowTokens', 'context_window_tokens'] as const;
export const outputAliases = ['maxOutputTokens', 'max_output_tokens'] as const;
export const reasoningLevels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
const reasoningLabels = {
  none: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium',
  high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra',
} satisfies Record<typeof reasoningLevels[number], string>;

export function adminReasoningLabel(value: string) {
  return Object.hasOwn(reasoningLabels, value) ? reasoningLabels[value as keyof typeof reasoningLabels] : value;
}
export const reasoningFormats = ['openai', 'anthropic_effort', 'anthropic_budget', 'gemini_level', 'gemini_budget', 'qwen', 'toggle'] as const;

export function parseModelCapabilities(value: string): AdminRow | null {
  if (!value.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRow(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function stringifyModelCapabilities(value: AdminRow): string {
  return Object.keys(value).length ? JSON.stringify(value) : '';
}

export function readLimit(value: AdminRow, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const raw = value[key];
    const limit = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
    if (Number.isSafeInteger(limit) && limit > 0) return limit;
  }
}

export function isContextWindow(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 4_096 && value <= 16_000_000;
}

export function automaticContextWindow(value: AdminRow) {
  return String(value._deeixContextWindowMode ?? '').trim().toLowerCase() === 'auto';
}

export function reasoningLevelsForFormat(format: string) {
  return reasoningLevels.filter((level) => {
    if (level === 'ultra') return format === 'openai';
    if (format === 'anthropic_effort') return level !== 'minimal';
    if (format === 'gemini_level') return level !== 'none' && level !== 'max';
    return true;
  });
}

export function preferredReasoningDefault(levels: readonly string[], current: unknown) {
  return levels.find((level) => level === current)
    ?? ['medium', 'low', 'minimal'].find((level) => levels.includes(level))
    ?? levels.find((level) => level !== 'none') ?? levels[0];
}

export function modelCapabilityProtocols(draft: AdminRow, row: AdminRow, routeProtocols: readonly string[] = []) {
  return [...new Set([
    ...parseChoices(row.protocolsJSON ?? row.protocols),
    ...parseChoices(draft.protocolsJSON ?? draft.protocols),
    ...routeProtocols.map((protocol) => protocol.trim()).filter(Boolean),
  ])];
}
