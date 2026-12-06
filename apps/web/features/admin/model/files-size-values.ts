import { formatFixedDecimal, parseFixedDecimal } from "@deeix/core/fixed-decimal";

export function normalizeMBValue(raw: string): string {
  return formatFixedDecimal(raw, 6);
}

export function denormalizeMBValue(raw: string): string {
  return parseFixedDecimal(raw, 6) ?? raw.trim();
}
