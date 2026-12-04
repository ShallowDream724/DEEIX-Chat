import { parseKindsJSON } from '@deeix/core';
import { choiceLabel, fieldLabel, isRow } from './admin-resource-data';
import type { AdminRow, LocalLabel, Resource } from './admin-types';

type Translate = (zh: string, en: string) => string;
type CellValue = string | number | boolean | undefined;
export type AdminTableColumn = {
  key: string;
  title: LocalLabel;
  width: number;
  align?: 'center' | 'right';
  emphasis?: boolean;
  fixed?: boolean;
  kind?: 'badge' | 'date' | 'switch' | 'currency' | 'bytes' | 'avatar';
  text?: (row: AdminRow, t: Translate, locale: string) => CellValue;
  detail?: (row: AdminRow, t: Translate, locale: string) => CellValue;
};

const label = (zh: string, en: string): LocalLabel => [zh, en];
export const modelKindLabels: Record<string, LocalLabel> = {
  chat: label('对话', 'Chat'),
  audio: label('语音', 'Audio'),
  image_gen: label('图像生成', 'Image generation'),
  image_edit: label('图像编辑', 'Image editing'),
  embedding: label('向量', 'Embedding'),
  video_gen: label('视频生成', 'Video generation'),
  video_extension: label('视频扩展', 'Video extension'),
};

export function modelKindsLabel(value: unknown, t: Translate) {
  const raw = typeof value === 'string' ? value.trim() : '';
  const kinds = Array.isArray(value) ? parseKindsJSON(JSON.stringify(value))
    : /^[\w.-]+$/.test(raw) ? [raw.toLowerCase()] : parseKindsJSON(raw);
  if (kinds.length === 1 && kinds[0] === 'chat') return '';
  return kinds.map((kind) => Object.hasOwn(modelKindLabels, kind) ? t(...modelKindLabels[kind]) : kind).join(' · ');
}

const column = (key: string, width = 112, overrides?: Partial<AdminTableColumn>): AdminTableColumn =>
  ({ key, width, title: fieldLabel(key), ...overrides });
const main = (key: string, width = 180, overrides?: Partial<AdminTableColumn>) => column(key, width, { emphasis: true, ...overrides });
const count = (key: string, width = 84, overrides?: Partial<AdminTableColumn>) => column(key, width, { align: 'center', ...overrides });
const status = (key = 'status', width = 86) => count(key, width, { kind: 'badge' });
const time = (key = 'updatedAt', width = 140) => column(key, width, { kind: 'date' });
const price = (key: string, width = 76, title?: LocalLabel) => column(key, width, { align: 'right', kind: 'currency', ...(title && { title }) });
const tokenPrice = (key: string, title: LocalLabel) => ({ ...price(key, 72, title), text: (row: AdminRow) => (
  (row.pricingMode ?? 'token') === 'token' ? asText(row[key]) : undefined
) });
const state = (key: string, width = 76) => count(key, width, { kind: 'switch' });
const id = column('id', 72);
const company = column('vendorName', 120, { text: (r) => asText(r.vendorName || r.vendor) });
const sources = (key: string, width: number, live: string, total: string, title?: LocalLabel) =>
  count(key, width, { text: (r) => `${numberValue(r[live])}/${numberValue(r[total])}`, ...(title && { title }) });
const rowDetails = {
  userLabel: column('userLabel', 150, { title: label('用户', 'User') }),
  actorLabel: column('actorLabel', 144, { title: label('操作人', 'Actor') }),
};

const columns: Record<string, readonly AdminTableColumn[]> = {
  '/admin/users': [
    id, main('username', 194, { kind: 'avatar', title: label('用户信息', 'User'),
      text: (r) => asText(r.displayName || r.username || r.publicID), detail: (r) => r.username ? `@${r.username}` : undefined }),
    status('role', 100), status('status', 106),
    column('subscriptionStatus', 127, { title: label('订阅', 'Subscription'),
      text: (r) => asText(r.subscriptionPlanName || r.subscriptionTier || r.subscriptionStatus) }),
    price('billingBalanceUSD', 108, label('余额', 'Balance')),
    count('twoFactorEnabled', 66, { title: label('2FA', '2FA'), kind: 'switch' }), column('timezone', 124),
    column('lastActiveAt', 140, { kind: 'date', text: (r) => asText(r.lastActiveAt || r.lastLoginAt) }),
  ],
  '/admin/permission-groups': [
    main('name', 180, { detail: (r, t) => r.isDefault === true ? t('默认', 'Default') : undefined }),
    column('description', 280), count('rateMultiplierPercent', 96, { title: label('计费倍率', 'Rate multiplier'), text: (r) => (numberValue(r.rateMultiplierPercent) || 100) / 100 }),
    count('modelCount', 140, { detail: (r, t) => t(`手动 ${numberValue(r.manualModelCount)} · 规则 ${numberValue(r.ruleModelCount)}`, `Manual ${numberValue(r.manualModelCount)} · Rules ${numberValue(r.ruleModelCount)}`) }),
    count('userCount', 160, { title: label('覆盖用户', 'User coverage'), detail: (r, t) => r.isDefault === true
      ? t('默认权限组', 'Default group') : t(`手动 ${numberValue(r.manualUserCount)} · 订阅 ${numberValue(r.subscriptionUserCount)}`, `Manual ${numberValue(r.manualUserCount)} · Subscription ${numberValue(r.subscriptionUserCount)}`) }),
  ],
  '/admin/llm/models': [
    main('platformModelName', 204, { fixed: true }), column('kindsJSON', 156, { title: label('类型', 'Type') }),
    column('protocolsJSON', 196, { title: label('协议', 'Protocols') }),
    company, sources('sourceCount', 96, 'activeSourceCount', 'sourceCount', label('来源', 'Sources')), state('status', 72),
    column('accessScope', 120, { kind: 'badge', title: label('可用范围', 'Access scope') }), time(),
  ],
  '/admin/llm/model-vendors': [main('name'), column('key'), status('builtIn'), time()],
  '/admin/llm/model-display-groups': [main('name'), count('sortOrder'), time()],
  '/admin/llm/icon-assets': [main('ref', 188), column('contentType'), count('width', 64), count('height', 64), column('sizeBytes', 90, { kind: 'bytes' })],
  '/admin/llm/models/:parent/sources': [
    main('upstreamModelName', 184), column('upstreamModelKindsJSON', 156, { title: label('任务类型', 'Task types') }),
    column('protocol'), column('upstreamName', 140), state('status', 72),
    count('priority', 72), count('weight', 72), status('circuitOpen'), time(),
  ],
  '/admin/llm/upstreams': [
    main('name', 176, { fixed: true }), column('baseURL', 216, { title: label('地址', 'URL') }),
    column('compatible', 162, { title: label('兼容 / 协议', 'Compatibility / Protocol') }),
    state('status', 76), column('modelsCount', 134, { title: label('模型数', 'Models'),
      text: (r, t) => t(`活跃 ${numberValue(r.activeModelsCount)} / 总数 ${numberValue(r.modelsCount)}`,
        `Active ${numberValue(r.activeModelsCount)} / Total ${numberValue(r.modelsCount)}`) }),
    column('timeouts', 154, { title: label('超时设置', 'Timeouts'),
      text: (r) => `C ${numberValue(r.connectTimeoutMS) / 1000}s / R ${numberValue(r.readTimeoutMS) / 1000}s / S ${numberValue(r.streamIdleTimeoutMS) / 1000}s` }), time(),
  ],
  '/admin/llm/upstreams/:parent/models': [
    main('upstreamModelName', 180), column('platformModelName', 185), column('protocol'), status('routeStatus'),
    count('priority', 72), count('weight', 72), status('circuitOpen'),
  ],
  '/admin/llm/upstreams/:parent/models/remote': [
    main('upstreamModelName', 180), column('suggestedPlatformModelName', 184), column('suggestedProtocol'), status('alreadySynced'), status('alreadyBound'),
  ],
  '/admin/billing/plans': [
    main('name', 150, { title: label('订阅方案', 'Plan'), detail: (r) => asText(r.code) }), column('description', 230),
    price('prices', 112, label('价格', 'Price')), price('periodCreditUSD', 120, label('周期额度', 'Period credit')),
  ],
  '/admin/billing/model-prices': [
    main('platformModelName', 186, { fixed: true, detail: (row) => asText(row.modelVendor) }), state('isFree', 56),
    column('pricingMode', 128, {
      text: (row, t) => row.pricingConfigured === false ? t('未设置', 'Unconfigured') : asText(row.pricingMode),
      detail: (row, t, locale) => {
        if (row.pricingMode === 'call') return t(`${formatCurrency(numberValue(row.callUSDPerCall), String(row.currency || 'USD'), locale)}/次`,
          `${formatCurrency(numberValue(row.callUSDPerCall), String(row.currency || 'USD'), locale)}/call`);
        if (row.pricingMode === 'duration') return t(`${formatCurrency(numberValue(row.durationUSDPerSecond), String(row.currency || 'USD'), locale)}/秒`,
          `${formatCurrency(numberValue(row.durationUSDPerSecond), String(row.currency || 'USD'), locale)}/second`);
        return row.schedulePricingJSON && row.schedulePricingJSON !== '[]' ? t('分时定价', 'Scheduled') : undefined;
      },
    }),
    tokenPrice('inputUSDPerMTokens', label('输入', 'Input')), tokenPrice('outputUSDPerMTokens', label('输出', 'Output')),
    tokenPrice('cacheReadUSDPerMTokens', label('缓存读', 'Cache read')), tokenPrice('cacheWriteUSDPerMTokens', label('缓存写', 'Cache write')), time(),
  ],
  '/admin/billing/official-pricing/openrouter': [main('name', 200, { detail: (r) => asText(r.canonicalSlug) }), column('canonicalSlug', 180), count('contextLength', 104), count('maxCompletionTokens', 124)],
  '/admin/billing/redemption-codes': [
    main('codeHint', 168), column('mode', 112), price('creditUSD', 112, label('奖励', 'Reward')),
    count('remainingRedemptions', 120, { title: label('剩余次数', 'Remaining') }), status('status', 76), time('expiresAt', 104),
  ],
  '/admin/redemptions': [
    id, rowDetails.userLabel, column('codeHint', 140),
    column('creditUSD', 118, { title: label('奖励', 'Reward'), align: 'right', text: (row, _t, locale) => row.rewardType === 'subscription'
      ? asText(row.planName || row.planID) : formatCurrency(numberValue(row.creditUSD), 'USD', locale) }),
    column('balanceAfterNanousd', 148, { title: label('兑换后余额', 'Balance after'), align: 'right',
      text: (row, _t, locale) => row.balanceAfterNanousd == null ? undefined : formatCurrency(numberValue(row.balanceAfterNanousd) / 1e9, 'USD', locale) }),
    time('createdAt'),
  ],
  '/admin/announcements': [
    main('title', 260, { detail: (r) => asText(r.contentMarkdown) }), status('type', 86), state('pinned', 72), state('status', 86),
    count('priority', 90), column('startsAt', 190, { title: label('生效时间', 'Schedule'), kind: 'date', detail: (r, _t, locale) => formatDate(r.expiresAt, locale) }),
  ],
  '/admin/knowledge-bases': [
    main('name', 260, { detail: (r) => asText(r.description) }), sources('fileCount', 112, 'readyFileCount', 'fileCount', label('来源', 'Sources')),
    status('enabled', 88), time('updatedAt', 160),
  ],
  '/admin/knowledge-bases/files': fileColumns(),
  '/admin/knowledge-bases/:parent/files': fileColumns(),
  '/admin/knowledge-bases/:parent/available-files': fileColumns(),
  '/admin/mcp/servers': [
    main('name', 156), column('baseURL', 360), state('status', 96),
    sources('toolCount', 96, 'activeToolCount', 'toolCount', label('工具', 'Tools')), time('lastSyncedAt', 128),
  ],
  '/admin/mcp/servers/:parent/tools': [
    main('displayName', 160, { detail: (r) => asText(r.name) }), column('description', 320), status('status', 80), price('priceNanousd', 84, label('价格', 'Price')),
  ],
  '/admin/skills': namedFeatureColumns('title'),
  '/admin/prompt-presets': namedFeatureColumns('title'),
  '/admin/ui-components': namedFeatureColumns('name'),
  '/admin/auth/providers': [
    main('name', 220, { detail: (r) => asText(r.slug) }), status('type', 112),
    state('loginEnabled', 98), state('registrationEnabled', 112), column('clientID', 156),
  ],
  '/admin/model-providers': [
    main('ownerLabel', 144, { kind: 'avatar', fixed: true, title: label('所有者', 'Owner'),
      text: (r) => asText(r.ownerDisplayName || r.ownerUsername || r.ownerLabel), detail: (r) => asText(r.ownerUsername || r.ownerEmail) }),
    main('name', 120), column('baseURL', 190), count('modelCount', 64), status('status', 80), time('createdAt', 112),
  ],
  '/admin/content-moderation/events': [
    main('publicID', 140, { title: label('事件编号', 'Event ID') }), rowDetails.userLabel, status('result'), status('direction'), status('modality'),
    count('latencyMS', 84, { title: label('耗时', 'Latency') }), time('createdAt'),
  ],
  '/admin/content-moderation/stats': [
    column('statDate', 122, { kind: 'date' }), column('category', 160), status('direction'), status('modality'),
    count('checkCount'), count('hitCount'), count('failureCount'),
  ],
  '/admin/settings/embedding/tasks': [
    main('fileName', 180), rowDetails.userLabel, status('embedStatus', 100), column('embedError', 232), time(),
  ],
  '/admin/user-auth-events': [
    id, rowDetails.userLabel, column('eventType', 110), status('result'), column('reason', 160), column('clientIP', 120, { title: label('IP', 'IP') }),
    time('occurredAt'), column('requestID', 152),
  ],
  '/admin/call-logs': [
    id, { ...rowDetails.userLabel, title: label('调用者', 'Caller') }, main('platformModelName', 172),
    column('totalTokens', 118, { title: label('用量', 'Usage'), text: (r) => numberValue(r.inputTokens) + numberValue(r.outputTokens),
      detail: (r, t) => t(`入 ${numberValue(r.inputTokens)} · 出 ${numberValue(r.outputTokens)}`, `In ${numberValue(r.inputTokens)} · Out ${numberValue(r.outputTokens)}`) }),
    price('billedUSD', 104, label('计费', 'Billing')), price('balanceAfterUSD', 110, label('剩余余额', 'Balance after')),
    count('latencyMS', 84, { title: label('耗时', 'Latency') }), time('createdAt'),
  ],
  '/admin/error-logs': [
    main('requestID', 140), rowDetails.userLabel, column('route', 166, { text: (r) => [r.method, r.route || r.path].filter(Boolean).join(' ') }),
    status('statusCode'), column('cause', 232), time('createdAt'),
  ],
  '/admin/audit-logs': [
    id, rowDetails.actorLabel, main('action', 136), column('resource', 140, { detail: (r) => asText(r.resourceID) }),
    column('ip', 120, { title: label('IP', 'IP') }), time('createdAt'), column('requestID', 152),
  ],
  '/admin/conversation-events': [
    id, rowDetails.userLabel, column('eventScope', 105, { title: label('作用域', 'Scope') }), main('eventType', 146, { detail: (r) => asText(r.title) }),
    status(), column('upstreamName', 132), column('toolName', 116), column('runID', 122), time('createdAt'),
  ],
  '/admin/payment-orders': [
    id, rowDetails.userLabel, main('orderNo', 160), column('orderType', 112, { title: label('类型', 'Type') }), column('provider'), status(),
    column('payAmountCents', 98, { title: label('金额', 'Amount'), align: 'right',
      text: (r, _t, locale) => formatCurrency(numberValue(r.payAmountCents) / 100, String(r.payCurrency || 'USD'), locale) }), time('createdAt'),
  ],
};

function namedFeatureColumns(name: string) {
  return [main(name, 220), column('description', 320), state('enabled', 96), time('createdAt', 160), time('updatedAt', 160)];
}

function fileColumns() {
  return [
    main('fileName', 196), column('sizeBytes', 85, { kind: 'bytes' }), status('extractStatus', 100), status('embedStatus', 100),
    time('updatedAt', 154),
  ];
}

export function tableColumns(resource: Resource): readonly AdminTableColumn[] {
  if (resource.layout === 'mcp-pricing') return [
    main('serverName', 180, { title: label('MCP 服务', 'MCP server') }),
    main('displayName', 230, { title: label('工具', 'Tool'), text: (row) => asText(row.displayName || row.name), detail: (row) => asText(row.description || row.name) }),
    price('priceNanousd', 102, label('价格', 'Price')),
  ];
  return columns[resource.path] ?? [main(resource.title ?? 'name'), ...(resource.summary ?? []).map((key) => column(key))];
}

function asText(value: unknown): CellValue {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined;
}

function numberValue(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function formatDate(value: unknown, locale: string) {
  if (typeof value !== 'string' || !value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(date);
}

function formatCurrency(value: number, currency: string, locale: string) {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 6 }).format(value);
  } catch {
    return String(value);
  }
}

export function cellText(column: AdminTableColumn, row: AdminRow, t: Translate, locale: string): string {
  let value = column.text ? column.text(row, t, locale) : row[column.key];
  if (column.key === 'prices' && Array.isArray(value)) {
    const item = value.find((item) => isRow(item) && item.isDefault) ?? value[0];
    return isRow(item) ? formatCurrency(numberValue(item.amountCents) / 100, String(item.currency || 'USD'), locale) : '—';
  }
  if (value == null || value === '') return '—';
  if (column.kind === 'date') return formatDate(value, locale);
  if (column.kind === 'currency') {
    const amount = numberValue(value) / (column.key === 'priceNanousd' ? 1e9 : 1);
    return formatCurrency(amount, String(row.currency || 'USD'), locale);
  }
  if (column.kind === 'bytes' && typeof value === 'number') {
    const size = value < 1024 ? value : value < 1024 ** 2 ? value / 1024 : value / (1024 ** 2);
    const unit = value < 1024 ? 'B' : value < 1024 ** 2 ? 'KB' : 'MB';
    return `${size.toLocaleString(locale, { maximumFractionDigits: 1 })} ${unit}`;
  }
  if (typeof value === 'string' && /^\[/.test(value)) {
    try { value = JSON.parse(value) as unknown; } catch { /* Legacy plain text values. */ }
  }
  if (Array.isArray(value)) return value.map((item) => typeof item === 'string' ? t(...choiceLabel(item)) : '').filter(Boolean).join(' · ') || '—';
  if (typeof value === 'boolean') return value ? t('启用', 'Enabled') : t('停用', 'Disabled');
  if (typeof value === 'number') return value.toLocaleString(locale);
  return typeof value === 'string' ? t(...choiceLabel(value)) : '—';
}
