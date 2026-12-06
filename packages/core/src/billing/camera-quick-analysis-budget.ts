import { formatFixedDecimal, parseFixedDecimal } from "../fixed-decimal.ts";

export const CAMERA_QUICK_ANALYSIS_BUDGET_KEY = "camera_quick_analysis_daily_budget_nanousd";
const USD_DECIMAL_PLACES = 9;
const MAX_BUDGET = "9223372036854775807";

export function parseCameraQuickAnalysisBudget(raw: string): string | null {
  const value = raw.trim();
  if (!value) return "0";
  const decimal = value.replace(/^\.(?=\d)/, "0.").replace(/(\d)\.$/, "$1");
  const budget = parseFixedDecimal(decimal, USD_DECIMAL_PLACES);
  if (budget === null || budget.length > MAX_BUDGET.length || (budget.length === MAX_BUDGET.length && budget > MAX_BUDGET)) return null;
  return budget;
}

export function formatCameraQuickAnalysisBudget(raw: string): string {
  const amount = formatFixedDecimal(raw, USD_DECIMAL_PLACES);
  return amount === "0" ? "" : amount;
}
