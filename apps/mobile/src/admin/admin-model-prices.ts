import type { SessionHost } from '../session/host';
import { settingRequest } from '../settings/api';
import { isRow, parseChoices, responseRows, withQuery } from './admin-resource-data';
import type { AdminRow } from './admin-types';

export const modelPricePath = '/admin/billing/model-prices';
export const priceNumericFields = {
  inputUSDPerMTokens: 'token', outputUSDPerMTokens: 'token', cacheReadUSDPerMTokens: 'token', cacheWriteUSDPerMTokens: 'token',
  callUSDPerCall: 'call', durationUSDPerSecond: 'duration',
} as const;
const modes = new Set(['token', 'call', 'duration', 'tiered']);

async function listRows(session: SessionHost, path: string, signal: AbortSignal, query = {}) {
  const result: AdminRow[] = [];
  for (let page = 1; ; page++) {
    const response = await settingRequest<unknown>(session, withQuery(path, { ...query, page: String(page), page_size: '200' }),
      'GET', undefined, signal);
    const items = responseRows(response);
    result.push(...items);
    if (!items.length || result.length >= Number(isRow(response) ? response.total ?? result.length : result.length)) return result;
  }
}

export async function loadAdminModelPrices(session: SessionHost, signal: AbortSignal) {
  const [models, prices] = await Promise.all([
    listRows(session, '/admin/llm/models', signal, { sort: 'sortOrder_asc' }),
    listRows(session, modelPricePath, signal),
  ]);
  const pricesByName = new Map(prices.map((price) => [price.platformModelName, price]));
  const rows = new Map<string, AdminRow>();
  for (const model of models) {
    const name = String(model.platformModelName ?? '').trim();
    if (!name || rows.has(name)) continue;
    const price = pricesByName.get(name);
    if (!price && (model.status !== 'active' || Number(model.activeSourceCount) <= 0)) continue;
    const kinds = parseChoices(model.kindsJSON);
    rows.set(name, {
      ...price, platformModelName: name, modelVendor: price?.modelVendor || model.vendorName || model.vendor,
      vendor: model.vendor, modelIcon: price?.modelIcon || model.icon, isFree: price?.isFree === true, pricingConfigured: Boolean(price),
      modelAvailable: model.status === 'active' && Number(model.activeSourceCount) > 0,
      supportsVideoGeneration: kinds.includes('video_gen') || kinds.includes('video_extension'),
    });
  }
  for (const price of prices) {
    const name = String(price.platformModelName ?? '').trim();
    if (name && !rows.has(name)) rows.set(name, { ...price, pricingConfigured: true, modelAvailable: false });
  }
  return [...rows.values()].sort((a, b) => Number(Boolean(b.modelAvailable)) - Number(Boolean(a.modelAvailable))
    || Number(Boolean(a.pricingConfigured)) - Number(Boolean(b.pricingConfigured)));
}

export function toggleModelPrice(row: AdminRow, isFree: boolean) {
  const mode = String(row.pricingMode ?? '');
  const pricingMode = modes.has(mode) ? mode : 'token';
  const pricing: AdminRow = {
    platformModelName: row.platformModelName, currency: row.currency || 'USD', pricingMode, isFree,
  };
  for (const [field, mode] of Object.entries(priceNumericFields)) pricing[field] = mode === pricingMode ? Number(row[field] || 0) : 0;
  for (const field of ['cacheWritePriceBasis', 'imagePricingJSON', 'tieredPricingJSON', 'schedulePricingJSON']) {
    if (typeof row[field] === 'string') pricing[field] = row[field];
  }
  return pricing;
}
