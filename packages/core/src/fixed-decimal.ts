export function parseFixedDecimal(raw: string, places: number): string | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if (!match) return null;
  const [, whole, fraction = ""] = match;
  if (fraction.length > places) return null;
  return `${whole}${fraction.padEnd(places, "0")}`.replace(/^0+(?=\d)/, "");
}

export function formatFixedDecimal(raw: string, places: number): string {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return trimmed;
  const digits = trimmed.replace(/^0+(?=\d)/, "").padStart(places + 1, "0");
  const whole = digits.slice(0, digits.length - places);
  const fraction = digits.slice(whole.length).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}
