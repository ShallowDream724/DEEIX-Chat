import type { FieldShape } from './admin-types';

type Rows = readonly (string | readonly string[])[];
type FormPresentation = { rows?: Rows; sheet?: number; dialog?: number };

const users: Rows = [
  ['username', 'displayName'], 'password', 'email', 'phone', ['role', 'status'],
  ['locale', 'timezone'], ['subscriptionTier', 'subscriptionExpiresAt'], 'avatarURL', 'reason', 'profilePreferences',
];
const upstreams: Rows = [
  'name', 'baseURL', ['compatible', 'status'], 'apiKeys', 'deleteAPIKeyIDs', 'addAPIKeys',
  ['connectTimeoutMS', 'readTimeoutMS', 'streamIdleTimeoutMS'], 'headersJSON', 'protocolDefaultsJSON',
  ['cbFailureThreshold', 'cbWindowMin'], ['cbDurationMin', 'cbModelThreshold'], 'cbThresholdLogic',
];
const models: Rows = [
  'platformModelName', 'vendor', ['displayGroupID', 'icon'], ['status', 'accessScope'], 'kindsJSON', 'description', 'systemPrompt',
  'capabilitiesJSON', 'cbPolicyMode', ['cbFailureThreshold', 'cbWindowMin'], 'cbDurationMin',
];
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
  '/admin/llm/upstreams': { rows: upstreams, sheet: 460 },
  '/admin/llm/upstreams/:id': { rows: upstreams, sheet: 460 },
  '/admin/llm/models': { rows: models, sheet: 460 },
  '/admin/llm/models/:id': { rows: models, sheet: 460 },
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
  const rows = (presentation?.rows ?? []).flatMap((row) => {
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
  return { sheetWidth: presentation?.sheet, dialogWidth: presentation?.dialog, rows: [...rows, ...Array.from(remaining.values(), (field) => [field])] };
}
