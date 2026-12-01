import { parseBillingSnapshot, type BillingSnapshot } from "./billing-snapshot.ts";
import type { ImageBillingBreakdown, ImageBillingLabels } from "./image-billing-snapshot.ts";
import { buildBillingServiceItemEntries, type BillingServiceItemEntry } from "./service-billing-snapshot.ts";
import {
  billingRateMultiplierNote, billingScheduleNote, cacheWriteBillingLabel, cacheWriteBillingNote,
  formatBillingDisplayCompactAmountFromUSD, formatBillingDisplayPreciseAmountFromUSD, formatBillingDisplayUnitPriceFromUSD,
  type BillingDisplayLabels, type BillingDisplayOptions,
} from "./billing-display.ts";

export interface BillingMessage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  billingCost?: { billedNanousd: number; pricingSnapshotJSON?: string } | null;
}

function readBillingNumber(snapshot: BillingSnapshot, key: keyof BillingSnapshot): number {
  const value = snapshot[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function nanousdToUSD(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value / 1_000_000_000;
}

export function formatBillingCost(value: number, billingDisplay: BillingDisplayOptions): string {
  return formatBillingDisplayCompactAmountFromUSD(value, billingDisplay);
}

function formatTooltipBillingCost(value: number, billingDisplay: BillingDisplayOptions): string {
  return formatBillingDisplayPreciseAmountFromUSD(value, billingDisplay);
}

function formatTooltipUnitPrice(value: number, billingDisplay: BillingDisplayOptions): string {
  return formatBillingDisplayUnitPriceFromUSD(value, billingDisplay);
}

function calcTokenBilledNanousd(tokens: number, rateNanousd: number): number {
  if (!Number.isFinite(tokens) || !Number.isFinite(rateNanousd) || tokens <= 0 || rateNanousd <= 0) {
    return 0;
  }
  return Math.round((tokens * rateNanousd) / 1_000_000);
}

export type BillingTooltipLine =
  | { type: "row"; left: string; right: string }
  | { type: "divider" }
  | { type: "table"; rangeLabel?: string; rows: BillingTableRow[]; subtotalAmount?: string };

type BillingTableRow = {
  item: string;
  tokens: string;
  unitPrice: string;
  amount: string;
};

export type BillingMetaLabels = {
  image: ImageBillingLabels;
  display: BillingDisplayLabels;
  input: string;
  output: string;
  cacheRead: string;
  rateNote: string;
  cacheNote: string;
  total: string;
  freeModelNoBilling: string;
  perCall: string;
  perSecond: string;
  callUnit: string;
  secondUnit: string;
  tieredRange: (from: string, upTo: string | null) => string;
};

function formatTokenQuantity(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0";
  return value.toLocaleString("en-US");
}

function formatTieredRangeLabel(fromTokens: number | null | undefined, upToTokens: number | null | undefined, labels: BillingMetaLabels): string {
  const from = Number.isFinite(fromTokens ?? NaN) && (fromTokens ?? 0) > 0 ? fromTokens ?? 0 : 0;
  const upTo = Number.isFinite(upToTokens ?? NaN) && (upToTokens ?? 0) > 0 ? upToTokens ?? 0 : null;
  return labels.tieredRange(formatTokenQuantity(from), upTo ? formatTokenQuantity(upTo) : null);
}

function formatTableRow(item: string, tokens: number, rateNanousd: number, billedNanousd: number, billingDisplay: BillingDisplayOptions): BillingTableRow {
  const safeTokens = Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
  const safeBilled = Number.isFinite(billedNanousd) && billedNanousd > 0 ? billedNanousd : 0;
  return {
    item,
    tokens: formatTokenQuantity(safeTokens),
    unitPrice: `${formatTooltipUnitPrice(nanousdToUSD(rateNanousd), billingDisplay)} / 1M`,
    amount: formatTooltipBillingCost(nanousdToUSD(safeBilled), billingDisplay),
  };
}

function formatCountRow(label: string, count: number, unit: string, rateNanousd: number, billedNanousd: number, billingDisplay: BillingDisplayOptions): BillingTableRow {
  const safeCount = Number.isFinite(count) && count > 0 ? count : 0;
  return {
    item: label,
    tokens: `${safeCount.toLocaleString("en-US")} ${unit}`,
    unitPrice: `${formatTooltipUnitPrice(nanousdToUSD(rateNanousd), billingDisplay)} / ${unit}`,
    amount: formatTooltipBillingCost(nanousdToUSD(billedNanousd), billingDisplay),
  };
}

function formatTotalLine(amount: string, labels: BillingMetaLabels): BillingTooltipLine {
  return { type: "row", left: labels.total, right: amount };
}

function billingServiceItemTableRows(entries: BillingServiceItemEntry[], labels: BillingMetaLabels, billingDisplay: BillingDisplayOptions): BillingTableRow[] {
  return entries.map((entry) => ({
    item: entry.label,
    tokens: entry.tokenPriced ? "—" : `${entry.callCount.toLocaleString("en-US")} ${labels.callUnit}`,
    unitPrice: entry.tokenPriced ? "—" : `${formatTooltipUnitPrice(nanousdToUSD(entry.rateNanousd), billingDisplay)} / ${labels.callUnit}`,
    amount: formatTooltipBillingCost(nanousdToUSD(entry.billedNanousd), billingDisplay),
  }));
}

function imageBillingTable(breakdown: ImageBillingBreakdown, title: string | undefined, labels: BillingMetaLabels, display: BillingDisplayOptions, showSubtotal = false): BillingTooltipLine {
  return {
    type: "table", rangeLabel: title,
    rows: breakdown.rows.map((row) => ({
      item: labels.image[row.label], tokens: row.tokens === undefined ? "—" : formatTokenQuantity(row.tokens),
      unitPrice: row.unitUSDPerM === undefined ? "—" : `${formatTooltipUnitPrice(row.unitUSDPerM, display)} / 1M`,
      amount: row.billedNanousd === undefined ? "—" : formatTooltipBillingCost(nanousdToUSD(row.billedNanousd), display),
    })),
    subtotalAmount: showSubtotal ? (breakdown.billedNanousd === undefined ? "—" : formatTooltipBillingCost(nanousdToUSD(breakdown.billedNanousd), display)) : undefined,
  };
}

export function billingTooltipLines(item: BillingMessage, labels: BillingMetaLabels, billingDisplay: BillingDisplayOptions): BillingTooltipLine[] {
  const cost = item.billingCost;
  if (!cost) {
    return [];
  }
  const snapshot = parseBillingSnapshot(cost.pricingSnapshotJSON);
  const pricingMode = snapshot.pricing_mode === "call" || snapshot.pricing_mode === "duration" || snapshot.pricing_mode === "tiered" ? snapshot.pricing_mode : "token";
  const serviceEntries = buildBillingServiceItemEntries(snapshot.service_items, Boolean(snapshot.imageBilling?.tool));
  const serviceRows = billingServiceItemTableRows(serviceEntries, labels, billingDisplay);
  // Free models can still incur charges from service items like MCP; only show as free when the whole bill is 0.
  const freeOfCharge = snapshot.is_free_model === true && !(cost.billedNanousd > 0);
  const totalLine = freeOfCharge
    ? formatTotalLine(`${formatTooltipBillingCost(0, billingDisplay)} (${labels.freeModelNoBilling})`, labels)
    : formatTotalLine(formatTooltipBillingCost(nanousdToUSD(cost.billedNanousd), billingDisplay), labels);
  const imageModel = snapshot.imageBilling?.model;
  const imageTool = snapshot.imageBilling?.tool;
  const finish = (lines: BillingTooltipLine[]): BillingTooltipLine[] => [
    ...lines,
    ...(imageTool ? [imageBillingTable(imageTool, labels.image.tool, labels, billingDisplay, true)] : []),
    { type: "divider" }, totalLine,
  ];
  if (imageModel) {
    const mixed = serviceRows.length > 0 || Boolean(imageTool);
    return finish([
      imageBillingTable(imageModel, mixed ? labels.image.model : undefined, labels, billingDisplay, mixed),
      ...(serviceRows.length > 0 ? [{ type: "table" as const, rows: serviceRows }] : []),
    ]);
  }

  if (pricingMode === "call") {
    const rate = readBillingNumber(snapshot, "call_nanousd_per_call");
    const billed = readBillingNumber(snapshot, "call_billed_nanousd") || rate;
    return finish([{ type: "table", rows: [formatCountRow(labels.perCall, 1, labels.callUnit, rate, billed, billingDisplay), ...serviceRows] }]);
  }

  if (pricingMode === "duration") {
    const rate = readBillingNumber(snapshot, "duration_nanousd_per_second");
    const billed = readBillingNumber(snapshot, "duration_billed_nanousd");
    return finish([{ type: "table", rows: [formatCountRow(labels.perSecond, 1, labels.secondUnit, rate, billed, billingDisplay), ...serviceRows] }]);
  }

  const inputRate = readBillingNumber(snapshot, "input_nanousd_per_m_tokens");
  const outputRate = readBillingNumber(snapshot, "output_nanousd_per_m_tokens");
  const cacheReadRate = readBillingNumber(snapshot, "cache_read_nanousd_per_m_tokens");
  const cacheWriteRate = readBillingNumber(snapshot, "cache_write_nanousd_per_m_tokens");
  const inputTokens = item.inputTokens ?? 0;
  const cacheReadTokens = item.cacheReadTokens ?? 0;
  const cacheWriteTokens = item.cacheWriteTokens ?? 0;
  const outputTokens = item.outputTokens ?? 0;
  const reasoningTokens = item.reasoningTokens ?? 0;
  const billedOutputTokens = outputTokens + reasoningTokens;
  const cacheWriteLabel = cacheWriteBillingLabel(snapshot, labels.display);
  const cacheWriteNote = cacheWriteBillingNote(snapshot, labels.display);
  const rateMultiplierNote = billingRateMultiplierNote(snapshot, labels.display);
  const scheduleNote = billingScheduleNote(snapshot, labels.display);

  // Preserve the historical snapshot fallback; the layout never changes ledger amounts.
  const billed = (key: keyof BillingSnapshot, tokens: number, rate: number) => pricingMode === "tiered"
    ? readBillingNumber(snapshot, key)
    : readBillingNumber(snapshot, key) || calcTokenBilledNanousd(tokens, rate);
  const lines: BillingTooltipLine[] = [
    { type: "table",
      rangeLabel: pricingMode === "tiered" ? formatTieredRangeLabel(snapshot.tiered_from_tokens, snapshot.tiered_up_to_tokens, labels) : undefined,
      rows: [
        formatTableRow(labels.input, inputTokens, inputRate, billed("input_billed_nanousd", inputTokens, inputRate), billingDisplay),
        formatTableRow(labels.output, billedOutputTokens, outputRate, billed("output_billed_nanousd", billedOutputTokens, outputRate), billingDisplay),
        formatTableRow(labels.cacheRead, cacheReadTokens, cacheReadRate, billed("cache_read_billed_nanousd", cacheReadTokens, cacheReadRate), billingDisplay),
        formatTableRow(cacheWriteLabel, cacheWriteTokens, cacheWriteRate, billed("cache_write_billed_nanousd", cacheWriteTokens, cacheWriteRate), billingDisplay),
        ...serviceRows,
      ],
    },
  ];
  const noteLines: BillingTooltipLine[] = [];
  if (rateMultiplierNote) {
    noteLines.push({ type: "row", left: labels.rateNote, right: rateMultiplierNote });
  }
  if (scheduleNote) {
    noteLines.push({ type: "row", left: labels.rateNote, right: scheduleNote });
  }
  if (cacheWriteNote) {
    noteLines.push({ type: "row", left: labels.cacheNote, right: cacheWriteNote });
  }
  if (noteLines.length > 0) {
    lines.push(...noteLines);
  }
  return finish(lines);
}

