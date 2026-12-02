import type { AdminSection } from '@deeix/core';
import { adminFields } from './admin-fields.generated';
import { isRow, kindsByProtocol, resolvePath } from './admin-resource-data';
import { modelPricePath, toggleModelPrice } from './admin-model-prices';
import type { AdminRow, BatchSpec, Choice, FieldShape, Filter, FormSpec, LocalLabel, Operation, Relation, Resource } from './admin-types';

export const labels = (zh: string, en: string): LocalLabel => [zh, en];
const status: readonly Choice[] = [
  ['active', labels('启用', 'Active')], ['inactive', labels('停用', 'Inactive')],
];
const enabled: readonly Choice[] = [
  ['true', labels('已启用', 'Enabled')], ['false', labels('已停用', 'Disabled')],
];
const billingMode: readonly Choice[] = [
  ['usage', labels('按量计费', 'Usage')], ['period', labels('订阅计费', 'Subscription')],
];
const filter = (key: string, zh: string, en: string, choices?: readonly Choice[], relation?: Relation): Filter =>
  ({ key, label: labels(zh, en), choices, relation });
const statusFilter = filter('status', '状态', 'Status', status);
const enabledFilter = filter('enabled', '启用状态', 'Enabled', enabled);
const dates = [filter('created_from', '起始日期', 'From date'), filter('created_to', '截止日期', 'To date')];
const sortByID = [
  ['id_desc', labels('编号从大到小', 'ID descending')],
  ['id_asc', labels('编号从小到大', 'ID ascending')],
] as const;
const newestUpdate = ['updated_desc', labels('最近更新', 'Recently updated')] as const;

const modelsPath = '/admin/llm/models';
const upstreamsPath = '/admin/llm/upstreams';
const usersPath = '/admin/users';
const groupsPath = '/admin/permission-groups';
const plansPath = '/admin/billing/plans';
const filesPath = '/admin/knowledge-bases/files';
const knowledgePath = '/admin/knowledge-bases';
const pricesPath = modelPricePath;
const mcpPath = '/admin/mcp/servers';
const providersPath = '/admin/auth/providers';
const embeddingPath = '/admin/settings/embedding';
const modelRelation: Relation = { path: modelsPath, key: 'id', title: 'platformModelName', hint: 'vendorName', search: 'q', paged: true };
const modelNameRelation = { ...modelRelation, key: 'platformModelName' };
const usersRelation: Relation = { path: usersPath, key: 'id', title: 'username', hint: 'displayName', search: 'q', paged: true };
const groupsRelation: Relation = { path: groupsPath, key: 'id', title: 'name', hint: 'description' };
const plansRelation: Relation = { path: plansPath, key: 'id', title: 'name' };
const vendorRelation: Relation = { path: '/admin/llm/model-vendors', key: 'key', title: 'name', hint: 'key', paged: true, search: 'q' };
const displayGroupRelation: Relation = { path: '/admin/llm/model-display-groups', key: 'id', title: 'name', paged: true, search: 'q' };
const upstreamRelation: Relation = { path: upstreamsPath, key: 'id', title: 'name', hint: 'compatible', paged: true, search: 'q' };
const sourcesRelation: Relation = {
  path: (draft) => draft.upstreamID ? `${upstreamsPath}/${encodeURIComponent(String(draft.upstreamID))}/models` : undefined,
  key: 'id', title: 'upstreamModelName', hint: 'protocol', paged: true, search: 'q',
};
const accountFilter = filter('user_id', '用户', 'User', undefined, usersRelation);
const modelFilter = filter('platform_model_name', '平台模型', 'Platform model', undefined, modelNameRelation);

type SchemaName = keyof typeof adminFields;
type FormOptions = Omit<FormSpec, 'path' | 'fields' | 'method'> & { choices?: Record<string, readonly string[]> };
const form = (method: FormSpec['method'], path: string, schema: SchemaName, options?: Omit<FormSpec, 'path' | 'fields' | 'method'>): FormSpec =>
  ({ path, method, fields: adminFields[schema], ...options });
function withChoices(method: FormSpec['method'], path: string, schema: SchemaName, { choices, ...options }: FormOptions): FormSpec {
  return { ...form(method, path, schema, options), fields: adminFields[schema].map((field) =>
    choices?.[field.name] ? { ...field, choices: choices[field.name] } : field) };
}
const editForm = (zh: string, en: string, formSpec: FormSpec): Operation => ({ label: labels(zh, en), form: formSpec });
const action = (zh: string, en: string, path: string, method: Operation['method'] = 'POST', confirm = false): Operation =>
  ({ label: labels(zh, en), path, method, confirm });
const activeChoices = ['active', 'inactive'];
const userStatuses = ['pending_activation', 'active', 'locked', 'suspended', 'deactivated'];
const required = (name: string, type: FieldShape['type'] = 'string', choices?: readonly string[]): FieldShape =>
  ({ name, type, choices, required: true });
const targetPath = (template: string, row: AdminRow, parent?: string, key?: string) => {
  const path = resolvePath(template, row, parent, key);
  if (!path) throw new Error('Missing record identifier');
  return path;
};
function each(label: LocalLabel, path: string, method: 'PATCH' | 'DELETE' | 'GET', options: {
  key?: string; fields?: readonly FieldShape[]; relation?: Record<string, Relation>; confirm?: boolean;
  body?: (row: AdminRow, input: AdminRow) => AdminRow; include?: (row: AdminRow) => boolean; output?: BatchSpec['output'];
} = {}): BatchSpec {
  return {
    label, fields: options.fields, relations: options.relation, confirm: options.confirm, destructive: method === 'DELETE', output: options.output,
    requests: (rows, body, parent) => rows.filter((row) => options.include?.(row) ?? true).map((row) => ({
      method, path: targetPath(path, row, parent, options.key), body: method === 'PATCH' ? options.body?.(row, body) ?? body : undefined, row,
    })),
  };
}
function grouped(label: LocalLabel, path: string, idProperty = 'id', bodyProperty = 'ids', constants: AdminRow = {}, method: 'POST' | 'PATCH' = 'POST',
  include?: (row: AdminRow) => boolean, confirm = true): BatchSpec {
  return {
    label, confirm, destructive: path.endsWith('/batch-delete'),
    requests: (rows, _body, parent) => {
      const ids = [...new Set(rows.filter((row) => include?.(row) ?? true).map((row) => row[idProperty]))].filter(Boolean);
      const calls = [];
      for (let offset = 0; offset < ids.length; offset += 50) {
        calls.push({ method, path: targetPath(path, {}, parent), body: { ...constants, [bodyProperty]: ids.slice(offset, offset + 50) } });
      }
      return calls;
    },
  };
}

const userBatches: BatchSpec[] = [
  each(labels('设置角色', 'Set role'), usersPath + '/:id', 'PATCH', { fields: [required('role', 'string', ['user', 'admin', 'superadmin'])], confirm: true }),
  each(labels('设置账户状态', 'Set account status'), usersPath + '/:id/status', 'PATCH', { fields: [required('status', 'string', userStatuses)], confirm: true }),
  each(labels('设置时区', 'Set time zone'), usersPath + '/:id', 'PATCH', { fields: [required('timezone')], confirm: true }),
  each(labels('设置余额', 'Set balance'), '/admin/billing/accounts/:id/balance', 'PATCH', {
    fields: [{ ...required('balanceUSD', 'number'), minimum: 0 }], confirm: true,
  }),
  each(labels('删除账户', 'Delete accounts'), usersPath + '/:id', 'DELETE', { confirm: true }),
];

const userBalance = form('PATCH', '/admin/billing/accounts/:id/balance', 'UpdateBillingAccountBalanceRequest', {
  aliases: { balanceUSD: 'billingBalanceUSD', description: '__empty' }, full: true,
});
const users: Resource = {
  label: labels('用户账户', 'Accounts'), path: usersPath, title: 'username',
  summary: ['displayName', 'role', 'status', 'subscriptionStatus'], paged: true, size: 25, search: 'q',
  searchPlaceholder: labels('搜索用户名、昵称、邮箱、Public ID', 'Search username, display name, email, or public ID'),
  sort: [...sortByID, ['last_login_desc', labels('最近活跃', 'Recently active')], newestUpdate, ['display_name_asc', labels('按昵称排序', 'Display name A–Z')]],
  filters: [
    filter('role', '角色', 'Role', ['user', 'admin', 'superadmin'].map((role) => [role, labels(role, role)])),
    filter('status', '状态', 'Status', [
      ['pending_activation', labels('待激活', 'Pending activation')], ['active', labels('正常', 'Active')],
      ['locked', labels('锁定', 'Locked')], ['suspended', labels('暂停', 'Suspended')], ['deactivated', labels('停用', 'Deactivated')],
    ]),
    filter('subscription_status', '订阅状态', 'Subscription', [
      ['active', labels('已订阅', 'Subscribed')], ['expired', labels('已到期', 'Expired')],
      ['free', labels('免费方案', 'Free plan')],
    ]),
    filter('identity_provider', '登录方式', 'Sign-in method', undefined, { path: providersPath, key: 'slug', title: 'name' }),
  ],
  details: ['displayName', 'email', 'phone', 'role', 'status', 'subscriptionPlanName', 'subscriptionExpiresAt', 'billingBalanceUSD', 'twoFactorEnabled', 'lastLoginAt'],
  create: form('POST', usersPath, 'CreateUserRequest', { omit: ['profilePreferences'] }),
  edit: withChoices('PATCH', usersPath + '/:id', 'PatchUserRequest', {
    choices: { status: ['pending_activation', 'active', 'locked', 'suspended', 'deactivated'] },
  }), remove: usersPath + '/:id',
  canChange: (row, role) => role === 'superadmin' || row.role !== 'superadmin',
  batch: userBatches,
  actions: [
    editForm('调整余额', 'Set balance', userBalance),
    { ...editForm('重设密码', 'Reset password', form('POST', usersPath + '/:id/reset-password', 'ResetUserPasswordRequest', { defaults: { mustResetPassword: true } })), confirm: true },
    action('重置两步验证', 'Reset two-factor authentication', usersPath + '/:id/reset-2fa', 'POST', true),
    action('撤销登录会话', 'Revoke login sessions', usersPath + '/:id/revoke-sessions', 'POST', true),
  ],
  toolbar: [{
    ...editForm('导入 Open WebUI 用户', 'Import Open WebUI users', form('POST', usersPath + '/import/openwebui', 'ImportOpenWebUIUsersRequest', { defaults: { dryRun: true, creditMultiplier: 1 } })),
    confirm: true,
  }],
};

const groups: Resource = {
  label: labels('权限组', 'Permission groups'), path: groupsPath,
  summary: ['description', 'userCount', 'modelCount', 'isDefault'], search: 'q', localPage: true,
  searchPlaceholder: labels('搜索权限组', 'Search permission groups'),
  create: form('POST', groupsPath, 'CreatePermissionGroupRequest', { defaults: { rateMultiplierPercent: 100 } }),
  edit: form('PATCH', groupsPath + '/:id', 'UpdatePermissionGroupRequest', { full: true }),
  remove: groupsPath + '/:id',
  actions: [
    editForm('分配模型与规则', 'Assign models and rules', form('PUT', groupsPath + '/:id/models', 'SetGroupModelsRequest', {
      prefill: groupsPath + '/:id/models', full: true, defaults: { modelIDs: [], rules: [] }, relations: { modelIDs: modelRelation },
    })),
    editForm('分配用户', 'Assign users', form('PUT', groupsPath + '/:id/users', 'SetGroupUsersRequest', {
      prefill: groupsPath + '/:id/users', full: true, defaults: { userIDs: [] }, relations: { userIDs: usersRelation },
    })),
  ],
};

const sourcePath = modelsPath + '/:parent/sources/:id';
const sourceRoutePath = upstreamsPath + '/:upstreamID/models/:id';
const hasUpstream = (row: AdminRow) => typeof row.upstreamID === 'number' && row.upstreamID > 0;
const sources: Resource = {
  label: labels('模型来源', 'Model sources'),
  path: modelsPath + '/:parent/sources', title: 'upstreamModelName',
  summary: ['upstreamModelName', 'protocol', 'status', 'priority', 'weight', 'circuitOpen'], paged: true,
  create: form('POST', modelsPath + '/:parent/sources', 'BindModelUpstreamSourceRequest', {
    defaults: { status: 'active', priority: 1, weight: 1 },
    relations: { upstreamID: upstreamRelation, upstreamModelID: sourcesRelation },
  }),
  edit: form('PATCH', sourcePath, 'UpdateModelUpstreamSourceRequest'),
  remove: sourceRoutePath,
  actions: [
    { ...action('测试来源', 'Test source', sourceRoutePath + '/test'), show: hasUpstream,
      body: () => ({}), result: ['success', 'status', 'latencyMS', 'upstreamName', 'upstreamModelName',
        'platformModelName', 'protocol', 'errorCode', 'errorMessage', 'upstreamStatusCode'] },
    editForm('熔断设置', 'Circuit settings', form('PATCH', sourcePath, 'UpdateModelUpstreamSourceRequest', {
      omit: ['priority', 'protocol', 'status', 'weight'],
    })),
    { ...action('启用来源', 'Enable source', sourcePath, 'PATCH'), show: (row) => row.status !== 'active',
      body: () => ({ status: 'active' }) },
    { ...action('停用来源', 'Disable source', sourcePath, 'PATCH'), show: (row) => row.status === 'active',
      body: () => ({ status: 'inactive' }) },
    { ...action('开启熔断', 'Open circuit', sourceRoutePath + '/circuit/open', 'POST', true),
      show: (row) => hasUpstream(row) && row.circuitOpen !== true },
    { ...action('解除熔断', 'Reset circuit', sourceRoutePath + '/circuit/reset'),
      show: (row) => hasUpstream(row) && row.circuitOpen === true },
  ],
};

const modelGroupsPath = '/admin/models/:id/permission-groups';
const modelBatches: BatchSpec[] = [
  each(labels('设置任务类型', 'Set task types'), modelsPath + '/:id', 'PATCH', { fields: [required('kindsJSON')], confirm: true }),
  each(labels('设置厂商', 'Set vendor'), modelsPath + '/:id', 'PATCH', {
    fields: [required('vendor')], relation: { vendor: vendorRelation }, confirm: true,
  }),
  {
    label: labels('设置展示分组', 'Set display group'), fields: [required('displayGroupID', 'integer')],
    relations: { displayGroupID: displayGroupRelation }, confirm: true,
    requests: (rows, body) => [{ method: 'PATCH', path: modelsPath + '/display-group', body: { ...body, modelIDs: rows.map((row) => row.id) } }],
  },
  each(labels('设置上下文窗口', 'Set context window'), modelsPath + '/:id', 'PATCH', {
    fields: [{ ...required('contextWindow', 'integer'), minimum: 4096, maximum: 16_000_000 }], confirm: true,
    body: (row, body) => {
      const existing: unknown = typeof row.capabilitiesJSON === 'string' && row.capabilitiesJSON.trim() ? JSON.parse(row.capabilitiesJSON) : {};
      if (!isRow(existing)) throw new Error(`${row.platformModelName}: capabilities must be an object`);
      const context = Number(body.contextWindow);
      const output = Number(existing.maxOutputTokens ?? existing.max_output_tokens);
      if (Number.isFinite(output) && output >= context) throw new Error(`${row.platformModelName}: ${output} ≥ ${context}`);
      const { _deeixContextWindowMode, context_window, contextWindowTokens, context_window_tokens, ...rest } = existing;
      return { capabilitiesJSON: JSON.stringify({ ...rest, contextWindow: context }) };
    },
  }),
  each(labels('设置状态', 'Set status'), modelsPath + '/:id', 'PATCH', { fields: [required('status', 'string', activeChoices)], confirm: true }),
  each(labels('设置协议', 'Set protocol'), modelsPath + '/:id/protocols', 'PATCH', {
    fields: [required('protocol')], confirm: true, include: (row) => Number(row.sourceCount) > 0,
    body: (_row, body) => ({ protocols: [body.protocol], kindsJSON: JSON.stringify(kindsByProtocol[String(body.protocol)] ?? ['chat']) }),
  }),
  grouped(labels('删除模型', 'Delete models'), modelsPath + '/batch-delete'),
];
const models: Resource = {
  label: labels('平台模型', 'Platform models'), path: modelsPath, title: 'platformModelName',
  summary: ['vendorName', 'status', 'displayGroupName', 'sourceCount', 'activeSourceCount'], paged: true, size: 25, search: 'q',
  searchPlaceholder: labels('搜索模型、厂商、分组或描述', 'Search models, vendors, groups, or descriptions'),
  filters: [statusFilter, filter('protocol', '协议', 'Protocol', Object.keys(kindsByProtocol).map((item) => [item, labels(item, item)])),
    filter('vendor', '厂商', 'Vendor', undefined, vendorRelation)],
  sort: [['sortOrder_asc', labels('展示顺序', 'Display order')], newestUpdate, sortByID[0],
    ['platformModelName_asc', labels('按模型名称排序', 'Platform model A–Z')], ['sourceCount_desc', labels('来源数从高到低', 'Source count descending')]],
  defaults: { sort: 'sortOrder_asc' },
  create: form('POST', modelsPath, 'CreateModelRequest', {
    defaults: { status: 'active', accessScope: 'public' }, relations: { vendor: vendorRelation, displayGroupID: displayGroupRelation },
  }),
  edit: form('PATCH', modelsPath + '/:id', 'UpdateModelRequest', { relations: { vendor: vendorRelation, displayGroupID: displayGroupRelation } }),
  remove: modelsPath + '/:id', children: [sources],
  batch: modelBatches,
  order: { method: 'POST', path: modelsPath + '/order', key: 'modelIDs' },
  actions: [
    editForm('编辑模型协议', 'Edit model protocols', form('PATCH', modelsPath + '/:id/protocols', 'SetModelProtocolsRequest', {
      aliases: { protocols: 'protocolsJSON' }, defaults: { protocols: [] }, full: true,
    })),
    editForm('分配权限组', 'Assign permission groups', form('PUT', modelGroupsPath, 'SetModelPermissionGroupsRequest', {
      prefill: modelGroupsPath, aliases: { groupIDs: 'manualGroupIDs' }, defaults: { groupIDs: [] },
      relations: { groupIDs: groupsRelation }, full: true,
    })),
    editForm('测试模型', 'Test model', form('POST', modelsPath + '/:id/test', 'ModelProbeRequest', { defaults: { taskType: 'chat' } })),
    editForm('测试全部来源', 'Test all sources', form('POST', modelsPath + '/:id/test-all', 'ModelProbeRequest', { defaults: { taskType: 'chat' } })),
  ],
};

const vendorsPath = '/admin/llm/model-vendors';
const vendors: Resource = {
  label: labels('模型厂商', 'Model vendors'), path: vendorsPath, key: 'key', paged: true, search: 'q',
  summary: ['key', 'builtIn'],
  create: form('POST', vendorsPath, 'CreateModelVendorRequest'),
  edit: form('PATCH', vendorsPath + '/:id', 'UpdateModelVendorRequest'),
  remove: vendorsPath + '/:id',
};
const displayGroupPath = '/admin/llm/model-display-groups';
const displayGroups: Resource = {
  label: labels('展示分组', 'Display groups'), path: displayGroupPath, paged: true, search: 'q', summary: ['sortOrder'],
  create: form('POST', displayGroupPath, 'CreateModelDisplayGroupRequest', { relations: { modelIDs: modelRelation } }),
  edit: form('PATCH', displayGroupPath + '/:id', 'UpdateModelDisplayGroupRequest', { omit: ['modelIDs'] }),
  remove: displayGroupPath + '/:id',
  actions: [editForm('移动模型到此分组', 'Move models to this group', form('PATCH', modelsPath + '/display-group', 'SetModelsDisplayGroupRequest', {
    aliases: { displayGroupID: 'id' }, omit: ['displayGroupID'], defaults: { modelIDs: [] }, relations: { modelIDs: modelRelation }, full: true,
  }))],
};
const iconPath = '/admin/llm/icon-assets';
const modelIcons: Resource = {
  label: labels('模型图标', 'Model icons'), path: iconPath, key: 'publicID', title: 'ref',
  paged: true, upload: iconPath, uploadAccept: 'image/*', remove: iconPath + '/:id',
  summary: ['contentType', 'width', 'height', 'sizeBytes'],
};
const catalogPath = '/admin/llm/model-catalog';
const catalog: Resource = {
  label: labels('外部模型目录', 'External model catalog'), path: catalogPath, singleton: true,
  details: ['origin', 'modelCount', 'fetchedAt', 'refreshing', 'lastError'],
  toolbar: [
    action('刷新目录', 'Refresh catalog', catalogPath + '/refresh'),
    editForm('查询模型元数据', 'Resolve model metadata', form('POST', catalogPath + '/resolve', 'ResolveModelCatalogRequest')),
  ],
};

const routesPath = upstreamsPath + '/:parent/models';
const remoteRoutes: Resource = {
  label: labels('远程模型', 'Remote models'), path: routesPath + '/remote',
  key: 'upstreamModelName', title: 'upstreamModelName', collection: 'items',
  summary: ['suggestedPlatformModelName', 'suggestedProtocol', 'alreadySynced', 'alreadyBound'],
  batch: [{
    label: labels('批量导入模型', 'Import selected models'), confirm: true,
    fields: [{ ...required('permissionGroupIDs', 'array'), itemType: 'integer' }], relations: { permissionGroupIDs: groupsRelation }, defaults: { permissionGroupIDs: [] },
    requests: (rows, body, parent) => {
      const items = rows.filter((row) => row.suggestedPlatformModelName && row.suggestedProtocol).map((row) => ({
        upstreamModelName: row.upstreamModelName, platformModelName: row.suggestedPlatformModelName,
        protocols: row.suggestedProtocols ?? [row.suggestedProtocol], kindsJSON: row.suggestedKindsJSON,
      }));
      return items.length ? [{ method: 'POST', path: targetPath(routesPath + '/import', {}, parent), body: { ...body, items } }] : [];
    },
  }],
  toolbar: [{
    ...action('同步远程模型', 'Synchronize remote models', routesPath + '/sync', 'POST', true),
    query: (row) => ({ expected_snapshot: String(row.snapshotID ?? '') }),
    show: (row) => Boolean(row.snapshotID),
  }],
  actions: [{
    ...action('导入此模型', 'Import this model', routesPath + '/import', 'POST', true),
    show: (row) => Boolean(row.suggestedPlatformModelName && row.suggestedProtocol),
    body: (row) => ({
      items: [{
        upstreamModelName: row.upstreamModelName,
        platformModelName: row.suggestedPlatformModelName,
        protocols: row.suggestedProtocols ?? [row.suggestedProtocol],
        kindsJSON: row.suggestedKindsJSON,
      }],
    }),
  }],
};
const routes: Resource = {
  label: labels('渠道路由', 'Upstream routes'), path: routesPath, key: 'routeID', title: 'upstreamModelName',
  summary: ['platformModelName', 'protocol', 'routeStatus', 'priority', 'weight', 'circuitOpen'], paged: true, search: 'q',
  filters: [filter('route_status', '路由状态', 'Route status', status)],
  create: form('POST', routesPath, 'UpsertUpstreamModelRequest', {
    omit: ['routeIDs'], defaults: { status: 'active', weight: 1, protocols: [] }, relations: { platformModelName: modelNameRelation },
  }),
  edit: form('PATCH', modelsPath + '/:platformModelID/sources/:id', 'UpdateModelUpstreamSourceRequest', {
    aliases: { status: 'routeStatus' },
  }),
  remove: routesPath + '/:id',
  batch: [grouped(labels('删除路由', 'Delete routes'), routesPath + '/batch-delete', 'routeID')],
  actions: [
    { ...action('启用路由', 'Enable route', routesPath + '/:id/enable', 'PATCH'), show: (row) => row.routeStatus !== 'active' },
    { ...action('停用路由', 'Disable route', routesPath + '/:id/disable', 'PATCH', true), show: (row) => row.routeStatus === 'active' },
    action('开启熔断', 'Open circuit', routesPath + '/:id/circuit/open', 'POST', true),
    action('解除熔断', 'Reset circuit', routesPath + '/:id/circuit/reset'),
    editForm('测试路由', 'Test route', form('POST', routesPath + '/:id/test', 'ModelProbeRequest', { defaults: { taskType: 'chat' } })),
  ],
};
const upstreams: Resource = {
  label: labels('上游渠道', 'Upstreams'), path: upstreamsPath, paged: true, size: 25, search: 'q',
  searchPlaceholder: labels('搜索名称、地址', 'Search names or URLs'),
  sort: [...sortByID, ['name_asc', labels('按名称排序', 'Name A–Z')], newestUpdate],
  summary: ['compatible', 'status', 'modelsCount', 'activeModelsCount', 'circuitOpen'],
  filters: [statusFilter, filter('compatible', '兼容', 'Compatibility', [
    ['openai', labels('OpenAI', 'OpenAI')], ['anthropic', labels('Anthropic', 'Anthropic')],
    ['google', labels('Google', 'Google')], ['xai', labels('xAI', 'xAI')],
    ['openrouter', labels('OpenRouter', 'OpenRouter')], ['chat01', labels('Chat01', 'Chat01')],
    ['custom', labels('自定义', 'Custom')],
  ])],
  details: ['baseURL', 'compatible', 'status', 'activeModelsCount', 'modelsCount', 'apiKeysMasked', 'circuitOpen', 'circuitUntil', 'connectTimeoutMS', 'readTimeoutMS'],
  create: form('POST', upstreamsPath, 'CreateUpstreamRequest', { defaults: { compatible: 'openai', status: 'active' } }),
  edit: form('PATCH', upstreamsPath + '/:id', 'UpdateUpstreamRequest', { omit: ['apiKeys'] }),
  remove: upstreamsPath + '/:id', children: [routes, remoteRoutes],
  batch: [
    each(labels('设置状态', 'Set status'), upstreamsPath + '/:id', 'PATCH', { fields: [required('status', 'string', activeChoices)], confirm: true }),
    grouped(labels('删除渠道', 'Delete upstreams'), upstreamsPath + '/batch-delete'),
  ],
  actions: [
    action('开启熔断', 'Open circuit', upstreamsPath + '/:id/circuit/open', 'POST', true),
    action('解除熔断', 'Reset circuit', upstreamsPath + '/:id/circuit/reset'),
  ],
};

const plans: Resource = {
  label: labels('订阅方案', 'Subscription plans'), path: plansPath,
  summary: ['description', 'periodCreditUSD', 'isActive'],
  details: ['code', 'periodCreditUSD', 'isActive', 'prices'],
  edit: form('PATCH', plansPath + '/:id', 'UpdateBillingPlanRequest', {
    full: true, relations: { permissionGroupID: groupsRelation },
    prepare: (row) => {
      const prices = Array.isArray(row.prices) ? row.prices as AdminRow[] : [];
      const price = prices.find((item) => item.isDefault) ?? prices[0];
      return { ...row, description: row.description ?? '', currency: price?.currency ?? 'USD',
        amountUSD: Number(price?.amountCents ?? 0) / 100, billingInterval: price?.billingInterval ?? 'month' };
    },
  }),
};
const prices: Resource = {
  label: labels('模型定价', 'Model pricing'), path: pricesPath, key: 'platformModelName', title: 'platformModelName', localPage: true, search: 'q',
  searchPlaceholder: labels('搜索模型或厂商', 'Search models or vendors'),
  summary: ['modelVendor', 'vendor', 'pricingMode', 'currency'],
  defaults: { availability: 'active' },
  filters: [
    filter('availability', '可用性', 'Availability', [
      ['active', labels('可用', 'Available')], ['inactive', labels('不可用', 'Unavailable')], ['all', labels('全部', 'All')],
    ]),
    filter('priced', '定价状态', 'Pricing status', [['true', labels('已设置', 'Configured')], ['false', labels('未设置', 'Unconfigured')]]),
    filter('vendor', '厂商', 'Vendor', undefined, vendorRelation),
  ],
  create: form('PUT', pricesPath, 'UpsertModelPricingRequest', {
    defaults: { pricingMode: 'token', currency: 'USD', isFree: false, inputUSDPerMTokens: 0, outputUSDPerMTokens: 0, cacheReadUSDPerMTokens: 0, cacheWriteUSDPerMTokens: 0, callUSDPerCall: 0, durationUSDPerSecond: 0 },
    relations: { platformModelName: modelNameRelation },
  }),
  edit: form('PUT', pricesPath, 'UpsertModelPricingRequest', {
    omit: ['platformModelName'], full: true, prepare: (row) => ({ ...row, ...toggleModelPrice(row, row.isFree === true) }),
  }),
};
const officialPricesPath = '/admin/billing/official-pricing/openrouter';
const officialPrices: Resource = {
  label: labels('OpenRouter 官方价格', 'OpenRouter pricing'), path: officialPricesPath, collection: 'items',
  title: 'name', summary: ['canonicalSlug', 'contextLength', 'maxCompletionTokens'], localPage: true, search: 'q',
  toolbar: [action('刷新官方价格', 'Refresh official prices', officialPricesPath + '?refresh=true', 'GET')],
};
const nativePrices: Resource = {
  label: labels('原生工具定价', 'Native tool pricing'), path: '/admin/billing/config',
  singleton: true, collection: 'config', details: ['mode', 'displayCurrency'],
};

const redemptionPath = '/admin/billing/redemption-codes';
const redemption: Resource = {
  label: labels('兑换码', 'Redemption codes'), path: redemptionPath, title: 'codeHint', paged: true, search: 'q',
  summary: ['mode', 'status', 'creditUSD', 'expiresAt', 'remainingRedemptions'],
  filters: [statusFilter, filter('mode', '计费模式', 'Billing mode', billingMode)],
  create: form('POST', redemptionPath, 'CreateRedemptionCodeRequest', { defaults: { mode: 'usage', quantity: 1, perUserLimit: 1 }, relations: { planID: plansRelation } }),
  edit: form('PATCH', redemptionPath + '/:id', 'PatchRedemptionCodeRequestDoc'), remove: redemptionPath + '/:id',
  batch: [
    each(labels('复制选中兑换码', 'Copy selected codes'), redemptionPath + '/:id/code', 'GET', { output: 'copy-codes' }),
    each(labels('导出选中兑换码', 'Export selected codes'), redemptionPath + '/:id/code', 'GET', { output: 'share-codes' }),
    each(labels('设置状态', 'Set status'), redemptionPath + '/:id', 'PATCH', { fields: [required('status', 'string', activeChoices)], confirm: true }),
    grouped(labels('删除兑换码', 'Delete redemption codes'), redemptionPath + '/batch-delete'),
  ],
  actions: [{ ...action('查看完整兑换码', 'Reveal redemption code', redemptionPath + '/:id/code', 'GET'), result: ['code'] }],
};
const redemptions: Resource = {
  label: labels('兑换记录', 'Redemption records'), path: '/admin/redemptions', title: 'codeHint',
  summary: ['userLabel', 'planName', 'creditUSD', 'createdAt'], paged: true, search: 'query', filters: [...dates, accountFilter],
};

const announcementPath = '/admin/announcements';
const announcements: Resource = {
  label: labels('公告', 'Announcements'), path: announcementPath, title: 'title',
  summary: ['status', 'type', 'pinned', 'startsAt', 'expiresAt'], paged: true, search: 'q',
  filters: [statusFilter, filter('pinned', '置顶状态', 'Pinned', enabled)],
  create: form('POST', announcementPath, 'CreateAnnouncementRequest', { defaults: { type: 'info', status: 'inactive', pinned: false } }),
  edit: form('PATCH', announcementPath + '/:id', 'PatchAnnouncementRequestDoc'),
  remove: announcementPath + '/:id',
};

const platformFiles: Resource = {
  label: labels('平台文件', 'Platform files'), path: filesPath, key: 'fileID', title: 'fileName',
  summary: ['sizeBytes', 'extractStatus', 'embedStatus', 'updatedAt'], paged: true, search: 'q', upload: filesPath, remove: filesPath + '/:id',
  batch: [
    each(labels('删除平台文件', 'Delete platform files'), filesPath + '/:id', 'DELETE', { key: 'fileID', confirm: true }),
    grouped(labels('提交向量化', 'Queue embedding'), filesPath + '/embeddings', 'fileID', 'fileIDs', {}, 'POST', (row) => row.canVectorize === true, false),
  ],
  actions: [
    { ...action('下载文件', 'Download file', filesPath + '/:id/content', 'GET'), download: true },
    { ...action('提交向量化', 'Queue embedding', filesPath + '/embeddings'), show: (row) => row.canVectorize === true, body: (row) => ({ fileIDs: [row.fileID] }) },
  ],
};
const boundFilesPath = knowledgePath + '/:parent/files';
const boundFiles: Resource = {
  label: labels('已关联文件', 'Linked files'), path: boundFilesPath, key: 'fileID', title: 'fileName',
  summary: platformFiles.summary, paged: true, remove: boundFilesPath + '/:id',
  batch: [each(labels('解除文件关联', 'Unlink files'), boundFilesPath + '/:id', 'DELETE', { key: 'fileID', confirm: true })],
  actions: [{ ...action('下载文件', 'Download file', boundFilesPath + '/:id/content', 'GET'), download: true }],
};
const availableFiles: Resource = {
  label: labels('可关联文件', 'Available files'), path: knowledgePath + '/:parent/available-files',
  key: 'fileID', title: 'fileName', summary: platformFiles.summary, paged: true, search: 'q',
  batch: [grouped(labels('关联选中文件', 'Link selected files'), boundFilesPath, 'fileID', 'fileIDs', {}, 'POST', undefined, false)],
  actions: [{ ...action('关联到知识库', 'Link to knowledge base', boundFilesPath), body: (row) => ({ fileIDs: [row.fileID] }) }],
};
const knowledge: Resource = {
  label: labels('知识库', 'Knowledge bases'), path: knowledgePath, key: 'publicID', paged: true, search: 'q',
  summary: ['description', 'enabled', 'fileCount', 'readyFileCount'], filters: [enabledFilter],
  create: form('POST', knowledgePath, 'WriteKnowledgeBaseRequest', { defaults: { enabled: true } }),
  edit: form('PATCH', knowledgePath + '/:id', 'PatchKnowledgeBaseRequest'), remove: knowledgePath + '/:id',
  children: [boundFiles, availableFiles],
  actions: [action('删除知识库及文件', 'Delete knowledge base and files', knowledgePath + '/:id?delete_files=true', 'DELETE', true)],
};

const mcpToolsPath = mcpPath + '/:parent/tools';
const mcpTools: Resource = {
  label: labels('MCP 工具', 'MCP tools'), path: mcpToolsPath,
  title: 'displayName', summary: ['name', 'status', 'attachmentInputMode', 'priceNanousd'],
  details: ['name', 'status', 'description', 'attachmentInputMode', 'attachmentArgument', 'attachmentEncoding', 'priceNanousd'],
  edit: form('PATCH', '/admin/mcp/tools/:id', 'UpdateToolRequest'),
  batch: [
    grouped(labels('启用工具', 'Enable tools'), mcpToolsPath + '/status', 'id', 'toolIDs', { status: 'active' }, 'PATCH', undefined, false),
    grouped(labels('停用工具', 'Disable tools'), mcpToolsPath + '/status', 'id', 'toolIDs', { status: 'inactive' }, 'PATCH'),
    each(labels('设置工具价格', 'Set tool price'), '/admin/mcp/tools/:id', 'PATCH', {
      fields: [{ ...required('priceUSDPerCall', 'number'), minimum: 0 }], confirm: true,
      body: (_row, value) => {
        const priceNanousd = Math.round(Number(value.priceUSDPerCall) * 1_000_000_000);
        if (!Number.isSafeInteger(priceNanousd)) throw new Error('Invalid tool price');
        return { priceNanousd };
      },
    }),
  ],
};
const mcpPrices: Resource = {
  ...mcpTools, label: labels('MCP 工具定价', 'MCP tool pricing'), path: mcpPath, layout: 'mcp-pricing',
  title: 'displayName', search: 'q', localPage: true,
  searchPlaceholder: labels('搜索服务或工具', 'Search servers or tools'),
  summary: ['serverName', 'name', 'priceNanousd'],
  batch: mcpTools.batch?.slice(-1),
};
const mcpServers: Resource = {
  label: labels('MCP 服务', 'MCP servers'), path: mcpPath,
  summary: ['status', 'toolCount', 'activeToolCount', 'lastSyncedAt'], children: [mcpTools],
  details: ['baseURL', 'status', 'lastError', 'lastSyncedAt', 'toolCount', 'activeToolCount'],
  create: form('POST', mcpPath, 'CreateServerRequest', { defaults: { status: 'active' } }),
  edit: form('PATCH', mcpPath + '/:id', 'CreateServerRequest', { full: true }),
  remove: mcpPath + '/:id',
  order: { method: 'PATCH', path: mcpPath + '/order', key: 'servers',
    children: { path: mcpToolsPath, title: 'displayName', parentKey: 'serverID', childrenKey: 'toolIDs' } },
  actions: [
    action('同步工具', 'Synchronize tools', mcpPath + '/:id/sync'),
    { ...action('同步并覆盖自定义元数据', 'Synchronize and overwrite tool metadata', mcpPath + '/:id/sync?overwrite_customized_metadata=true', 'POST', true),
      show: (row) => row.requiresToolMetadataSyncConfirmation === true },
  ],
};
const skillsPath = '/admin/skills';
const skills: Resource = {
  label: labels('技能', 'Skills'), path: skillsPath, title: 'title', paged: true, search: 'q',
  summary: ['trigger', 'enabled', 'description'], filters: [enabledFilter],
  create: form('POST', skillsPath, 'WriteSkillRequest', { defaults: { enabled: true } }),
  edit: form('PATCH', skillsPath + '/:id', 'PatchSkillRequest'), remove: skillsPath + '/:id',
};
const presetsPath = '/admin/prompt-presets';
const presets: Resource = {
  label: labels('提示词模板', 'Prompt presets'), path: presetsPath, title: 'title', paged: true, search: 'q',
  summary: ['trigger', 'enabled', 'description'], filters: [enabledFilter],
  create: form('POST', presetsPath, 'WritePromptPresetRequest', { defaults: { enabled: true } }),
  edit: form('PATCH', presetsPath + '/:id', 'PatchPromptPresetRequest'), remove: presetsPath + '/:id',
};
const componentsPath = '/admin/ui-components';
const components: Resource = {
  label: labels('交互组件', 'Interactive components'), path: componentsPath, paged: true, search: 'q',
  summary: ['description', 'enabled', 'version'], filters: [enabledFilter],
  create: form('POST', componentsPath, 'WriteUIComponentRequest', { defaults: { enabled: true, version: 1 } }),
  edit: form('PATCH', componentsPath + '/:id', 'PatchUIComponentRequest'),
  remove: componentsPath + '/:id',
};
const identities: Resource = {
  label: labels('登录方式', 'Identity providers'), path: providersPath, key: 'publicID',
  summary: ['type', 'loginEnabled', 'registrationEnabled', 'defaultRole'],
  create: form('POST', providersPath, 'UpsertIdentityProviderRequest', { defaults: { type: 'oidc', defaultRole: 'user', loginEnabled: false, registrationEnabled: false } }),
  edit: form('PATCH', providersPath + '/:id', 'UpsertIdentityProviderRequest', { full: true }),
  remove: providersPath + '/:id',
  order: { method: 'PATCH', path: '/admin/auth/provider-order', key: 'providerIDs' },
};
const personalPath = '/admin/model-providers';
const personalProviders: Resource = {
  label: labels('用户服务商', 'User providers'), path: personalPath,
  summary: ['ownerLabel', 'host', 'protocol', 'status'], paged: true, search: 'q',
  filters: [filter('host', '主机', 'Host'), filter('owner_user_id', '所有者', 'Owner', undefined, usersRelation)],
  batch: [
    grouped(labels('停用服务商', 'Suspend providers'), personalPath + '/suspend', 'id', 'ids', { suspended: true }),
    grouped(labels('恢复服务商', 'Restore providers'), personalPath + '/suspend', 'id', 'ids', { suspended: false }, 'POST', undefined, false),
    grouped(labels('删除服务商', 'Delete providers'), personalPath + '/batch-delete'),
  ],
  actions: [
    { ...action('停用服务商', 'Suspend provider', personalPath + '/suspend', 'POST', true),
      show: (row) => row.status !== 'suspended', body: (row) => ({ ids: [row.id], suspended: true }) },
    { ...action('恢复服务商', 'Restore provider', personalPath + '/suspend', 'POST'),
      show: (row) => row.status === 'suspended', body: (row) => ({ ids: [row.id], suspended: false }) },
    { ...action('停用此主机', 'Suspend host', personalPath + '/suspend-host', 'POST', true), body: (row) => ({ host: row.host }) },
    { ...action('删除服务商', 'Delete provider', personalPath + '/batch-delete', 'POST', true), body: (row) => ({ ids: [row.id] }) },
  ],
};
const moderationEventsPath = '/admin/content-moderation/events';
const moderationEvents: Resource = {
  label: labels('审核事件', 'Moderation events'), path: moderationEventsPath, collection: 'items', key: 'publicID',
  title: 'contentSummary', summary: ['result', 'direction', 'modality', 'userLabel', 'createdAt'],
  paged: true, search: 'query',
  filters: [accountFilter, filter('category', '分类', 'Category'), filter('from', '起始日期', 'From date'), filter('to', '截止日期', 'To date')],
  actions: [{ ...action('查看审核证据', 'View moderation evidence', moderationEventsPath + '/:id', 'GET'),
    result: ['event', 'decryptedText', 'categoryScores', 'images', 'textAvailable', 'imagesAvailable'] }],
};
const moderationStats: Resource = {
  label: labels('内容审核统计', 'Moderation statistics'), path: '/admin/content-moderation/stats',
  collection: 'items', title: 'statDate', summary: ['category', 'direction', 'modality', 'checkCount', 'hitCount', 'failureCount'],
  filters: [filter('from', '起始日期', 'From date'), filter('to', '截止日期', 'To date')],
};

const taskBuckets: readonly Choice[] = [
  ['stale', labels('需要更新', 'Stale')], ['pending', labels('待处理', 'Pending')],
  ['failed', labels('失败', 'Failed')], ['empty', labels('无文本', 'Empty')],
  ['unsupported', labels('不支持', 'Unsupported')], ['ready', labels('已就绪', 'Ready')],
];
const embeddingTasks: Resource = {
  label: labels('索引任务', 'Index tasks'), path: embeddingPath + '/tasks', title: 'fileName', key: 'fileID',
  summary: ['userLabel', 'embedStatus', 'embedError', 'updatedAt'], paged: true, search: 'query',
  defaults: { bucket: 'failed' }, filters: [filter('bucket', '任务状态', 'Task status', taskBuckets)],
  batch: [grouped(labels('重试索引', 'Retry indexing'), embeddingPath + '/tasks/retry', 'fileID', 'fileIDs', {}, 'POST', (row) => row.retryable === true, false)],
  actions: [{ ...action('重试索引', 'Retry indexing', embeddingPath + '/tasks/retry'),
    show: (row) => row.retryable === true, body: (row) => ({ fileIDs: [row.fileID] }) }],
};
const embeddingStatus: Resource = {
  label: labels('向量索引', 'Vector index'), path: embeddingPath + '/status', singleton: true,
  details: ['readyCount', 'pendingCount', 'activeCount', 'staleCount', 'stalledCount', 'failedCount', 'emptyCount', 'unsupportedCount', 'needsReindex', 'reindexRunning', 'modelSignature'],
  toolbar: [
    action('补建向量索引', 'Rebuild missing indexes', embeddingPath + '/reindex', 'POST', true),
    action('补建索引并重试空文件', 'Rebuild and retry empty files', embeddingPath + '/reindex?include_empty=true', 'POST', true),
  ],
};
const conversationLogsPath = '/admin/conversation-events';
const authEvents: Resource = {
  label: labels('登录事件', 'Authentication events'), path: '/admin/user-auth-events', title: 'eventType',
  summary: ['userLabel', 'result', 'reason', 'occurredAt'], paged: true,
  filters: [accountFilter, filter('event_type', '事件类型', 'Event type'), filter('result', '结果', 'Result')],
};
const logResources: Resource[] = [
  {
    label: labels('用量日志', 'Usage logs'), path: '/admin/call-logs', title: 'platformModelName',
    summary: ['userLabel', 'inputTokens', 'outputTokens', 'billedUSD', 'createdAt'], paged: true, search: 'query',
    filters: [...dates, accountFilter, modelFilter, filter('billing_mode', '计费模式', 'Billing mode', billingMode)],
  }, {
    label: labels('错误日志', 'Error logs'), path: '/admin/error-logs', title: 'errorCode',
    summary: ['method', 'statusCode', 'cause', 'createdAt'], paged: true, search: 'query', filters: [...dates, accountFilter],
  }, {
    label: labels('审计日志', 'Audit logs'), path: '/admin/audit-logs', title: 'action',
    summary: ['actorLabel', 'resource', 'resourceID', 'createdAt'], paged: true, search: 'query',
    filters: [...dates, filter('actor_user_id', '操作人', 'Actor', undefined, usersRelation), filter('resource', '资源', 'Resource')],
  }, {
    label: labels('对话事件', 'Conversation events'), path: conversationLogsPath, title: 'title',
    summary: ['eventType', 'status', 'userLabel', 'createdAt'], paged: true, search: 'query', filters: [...dates, accountFilter],
    actions: [{ ...action('加载事件详情', 'Load full event', conversationLogsPath + '/:id', 'GET'),
      result: ['title', 'summary', 'inputJSON', 'outputJSON', 'errorJSON', 'contentMarkdown', 'payloadJSON'] }],
  }, {
    label: labels('支付订单', 'Payment orders'), path: '/admin/payment-orders', title: 'orderNo',
    summary: ['userLabel', 'provider', 'status', 'payAmountCents', 'payCurrency', 'createdAt'],
    paged: true, search: 'query', filters: [...dates, accountFilter, filter('status', '订单状态', 'Order status')],
  }, authEvents, redemptions, moderationEvents,
];
const logMaintenance: Resource = {
  label: labels('日志维护', 'Log maintenance'), path: '/admin/usage-statistics', singleton: true, toolbarOnly: true,
  toolbar: [
    { ...editForm('清理历史日志', 'Clean up logs', withChoices('POST', '/admin/logs/cleanup', 'CleanupLogsRequest', {
      choices: { type: ['audit', 'auth', 'usage', 'orders', 'conversation', 'moderation', 'errors'] },
    })), confirm: true },
    { ...action('导出对话', 'Export conversations', '/admin/conversations/export', 'GET'), download: true },
  ],
};
export const usageStatisticsFilters: Resource = {
  label: labels('用量统计', 'Usage statistics'), path: '/admin/usage-statistics',
  filters: [
    accountFilter, filter('permission_group_id', '权限组', 'Permission group', undefined, groupsRelation), modelFilter,
    filter('billing_scope', '费用范围', 'Billing scope', [
      ['free', labels('免费', 'Free')], ['billable', labels('计费', 'Billable')],
    ]),
  ],
};
export const adminResources: Partial<Record<AdminSection, readonly Resource[]>> = {
  users: [users], groups: [groups], upstreams: [upstreams],
  models: [models, displayGroups, vendors, modelIcons, catalog],
  tools: [mcpServers, skills], billing: [redemption, plans, prices, officialPrices, nativePrices, mcpPrices],
  announcements: [announcements],
  logs: [logResources[2], logResources[0], authEvents, logResources[4], redemptions, logResources[3], moderationEvents, logResources[1], logMaintenance],
  'content-moderation': [moderationEvents, moderationStats],
  login: [identities, authEvents], conversation: [presets, skills, components],
  files: [embeddingStatus, embeddingTasks], 'knowledge-bases': [knowledge, platformFiles],
  'user-keys': [personalProviders],
};
