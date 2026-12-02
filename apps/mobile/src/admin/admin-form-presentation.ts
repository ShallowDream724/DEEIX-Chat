import type { FieldShape, LocalLabel } from './admin-types';

type Rows = readonly (string | readonly string[])[];
type FormSection = { label: LocalLabel; rows: Rows };
type FormPresentation = { rows?: Rows; sections?: readonly FormSection[]; sheet?: number; dialog?: number };

const users: Rows = [
  ['username', 'displayName'], 'password', 'email', 'phone', ['role', 'status'],
  ['locale', 'timezone'], ['subscriptionTier', 'subscriptionExpiresAt'], 'avatarURL', 'reason', 'profilePreferences',
];
const upstreams: FormPresentation = {
  sheet: 460,
  rows: ['name', 'baseURL', 'apiKeys', 'addAPIKeys', 'deleteAPIKeyIDs', 'compatible', 'status'],
  sections: [
    { label: ['协议默认参数', 'Protocol defaults'], rows: ['protocolDefaultsJSON'] },
    { label: ['超时设置', 'Timeouts'], rows: ['connectTimeoutMS', 'readTimeoutMS', 'streamIdleTimeoutMS'] },
    { label: ['熔断设置', 'Circuit breaker'], rows: ['cbFailureThreshold', 'cbModelThreshold', 'cbThresholdLogic', 'cbDurationMin', 'cbWindowMin'] },
    { label: ['请求头', 'Headers'], rows: ['headersJSON'] },
  ],
};
export const modelEditorWidth = 460;
export const isModelEditorPath = (path: string) => path === '/admin/llm/models' || path === '/admin/llm/models/:id';

const models: FormPresentation = {
  sheet: modelEditorWidth,
  rows: ['platformModelName', 'vendor', 'displayGroupID', 'status', 'kindsJSON', 'icon'],
  sections: [
    { label: ['模型能力', 'Model capabilities'], rows: ['capabilitiesJSON'] },
    { label: ['模型熔断机制', 'Model circuit breaker'], rows: ['cbPolicyMode', 'cbFailureThreshold', 'cbDurationMin', 'cbWindowMin'] },
    { label: ['其他信息', 'Other information'], rows: ['accessScope', 'description', 'systemPrompt'] },
  ],
};
const announcement: Rows = [
  'title', ['type', 'status'], ['startsAt', 'expiresAt'], ['pinned', 'priority'], 'contentMarkdown',
];
const identity: Rows = [
  ['name', 'type'], 'slug', 'logoURL', 'clientID', 'clientSecret', 'scopes', ['loginEnabled', 'registrationEnabled'], 'defaultRole',
  'discoveryURL', 'issuerURL', 'authURL', 'tokenURL', 'userinfoURL', 'jwksURL',
  ['subjectField', 'emailField'], ['emailVerifiedField', 'nameField'], 'avatarField',
];

const presentations: Record<string, FormPresentation> = {
  '/admin/users': { rows: users, dialog: 560 },
  '/admin/users/:id': { rows: users, sheet: 520 },
  '/admin/permission-groups': { rows: ['name', 'description', 'rateMultiplierPercent'], dialog: 560 },
  '/admin/permission-groups/:id': { rows: ['name', 'description', 'rateMultiplierPercent'], sheet: 384 },
  '/admin/llm/upstreams': upstreams,
  '/admin/llm/upstreams/:id': upstreams,
  '/admin/llm/models': models,
  '/admin/llm/models/:id': models,
  '/admin/announcements': { rows: announcement, dialog: 640 },
  '/admin/announcements/:id': { rows: announcement, dialog: 640 },
  '/admin/auth/providers': { rows: identity, dialog: 640 },
  '/admin/auth/providers/:id': { rows: identity, dialog: 640 },
  '/admin/mcp/servers': { rows: [['name', 'status'], 'baseURL', 'authToken', 'headersJSON'], dialog: 560 },
  '/admin/mcp/servers/:id': { rows: [['name', 'status'], 'baseURL', 'authToken', 'headersJSON'], dialog: 560 },
  '/admin/prompt-presets': { rows: ['title', 'description', ['trigger', 'enabled'], 'prompt'], dialog: 560 },
  '/admin/prompt-presets/:id': { rows: ['title', 'description', ['trigger', 'enabled'], 'prompt'], dialog: 560 },
  '/admin/ui-components': { rows: ['name', 'description', ['version', 'enabled'], 'propsSchema', 'source'], dialog: 640 },
  '/admin/ui-components/:id': { rows: ['name', 'description', ['version', 'enabled'], 'propsSchema', 'source'], dialog: 640 },
  '/admin/knowledge-bases': { rows: ['name', 'description', 'enabled'], dialog: 480 },
  '/admin/knowledge-bases/:id': { rows: ['name', 'description', 'enabled'], sheet: 520 },
  '/admin/billing/model-prices': { rows: ['platformModelName', ['pricingMode', 'currency'], 'isFree',
    ['inputUSDPerMTokens', 'outputUSDPerMTokens'], ['cacheReadUSDPerMTokens', 'cacheWriteUSDPerMTokens'],
    ['callUSDPerCall', 'durationUSDPerSecond'], 'imagePricingJSON', 'tieredPricingJSON', 'schedulePricingJSON'], dialog: 560 },
  '/admin/billing/plans/:id': { rows: ['name', 'description', ['amountUSD', 'currency'], ['billingInterval', 'periodCreditUSD'],
    'permissionGroupID', 'isActive'], dialog: 520 },
  '/admin/billing/redemption-codes': { rows: ['mode', 'code', ['quantity', 'perUserLimit'], ['creditUSD', 'maxRedemptions'],
    ['planID', 'durationDays'], 'expiresAt', 'description'], dialog: 520 },
};

export function formPresentation(path: string, fields: readonly FieldShape[]) {
  const presentation = presentations[path];
  const remaining = new Map(fields.map((field) => [field.name, field]));
  const collect = (rows: Rows) => rows.flatMap((row) => {
    const names = typeof row === 'string' ? [row] : row;
    const fields: FieldShape[] = [];
    for (const name of names) {
      const field = remaining.get(name);
      if (!field) continue;
      fields.push(field);
      remaining.delete(name);
    }
    return fields.length ? [fields] : [];
  });
  const rows = collect(presentation?.rows ?? []);
  const sections = presentation?.sections?.map(({ label, rows }) => ({ label, rows: collect(rows) })).filter(({ rows }) => rows.length);
  return { sheetWidth: presentation?.sheet, dialogWidth: presentation?.dialog, sections,
    rows: [...rows, ...Array.from(remaining.values(), (field) => [field])] };
}
