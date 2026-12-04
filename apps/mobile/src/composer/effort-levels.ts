import type { PublicModelReasoningResponse } from "@deeix/api-contract";

const levels = {
  auto: { label: "自动", strength: 0 },
  none: { label: "关闭", strength: 0 },
  off: { label: "关闭", strength: 0 },
  minimal: { label: "最小", strength: 0.08 },
  low: { label: "低", strength: 0.2 },
  medium: { label: "中", strength: 0.48 },
  high: { label: "高", strength: 0.72 },
  xhigh: { label: "极高", strength: 0.86 },
  max: { label: "Max", strength: 0.95 },
  ultra: { label: "Ultra", strength: 1 },
} satisfies Record<PublicModelReasoningResponse["default"] | "auto" | "off", { label: string; strength: number }>;

const ranks = new Map(Object.keys(levels).map((value, rank) => [value, rank]));

function knownLevel(value: string) {
  const key = value.toLowerCase();
  return Object.hasOwn(levels, key) ? levels[key as keyof typeof levels] : undefined;
}

export function effortLabel(value: string, configured?: string) {
  return knownLevel(value)?.label || configured?.trim() || value;
}

/** The slider orders familiar levels without assigning a rank to provider-specific values. */
export function orderEffortOptions<T extends { value: string }>(options: readonly T[]): T[] {
  const rank = (option: T) => ranks.get(option.value.toLowerCase());
  const known = options.flatMap((option) => {
    const position = rank(option);
    return position === undefined ? [] : [{ option, rank: position }];
  });
  known.sort((a, b) => a.rank - b.rank);
  let next = 0;
  return options.map((option) => rank(option) === undefined ? option : known[next++].option);
}

export function effortStrength(options: readonly { value: string }[], index: number): number {
  const option = options[index];
  if (!option) return 0;
  const level = knownLevel(option.value);
  if (level) return level.strength;

  // A custom value keeps its configured slot and uses the scale between its nearest known levels.
  const lower = options.findLastIndex(({ value }, position) => position < index && knownLevel(value));
  const upper = options.findIndex(({ value }, position) => position > index && knownLevel(value));
  const start = knownLevel(options[lower]?.value ?? "")?.strength ?? 0;
  const end = knownLevel(options[upper]?.value ?? "")?.strength ?? 1;
  const span = (upper < 0 ? options.length : upper) - lower;
  return start + (end - start) * (index - lower) / span;
}
