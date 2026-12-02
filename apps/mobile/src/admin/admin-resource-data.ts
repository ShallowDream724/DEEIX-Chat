import type { AdminRow, Choice, FieldShape, FormSpec, LocalLabel } from './admin-types';

export const isRow = (value: unknown): value is AdminRow => Boolean(value && typeof value === 'object' && !Array.isArray(value));

export function asRows(value: unknown): AdminRow[] {
  return Array.isArray(value) ? value.filter(isRow) : [];
}

export function responseRows(value: unknown, collection?: string): AdminRow[] {
  if (Array.isArray(value)) return asRows(value);
  return isRow(value) ? asRows(collection ? value[collection] : value.results ?? value.items) : [];
}

export function withQuery(path: string, filters: Record<string, string>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value.trim()) query.set(key, value.trim());
  const encoded = query.toString();
  return encoded ? `${path}${path.includes('?') ? '&' : '?'}${encoded}` : path;
}

export function resolvePath(template: string, row: AdminRow, parent?: string, key = 'id') {
  let missing = false;
  const path = template.replace(/:([a-zA-Z][a-zA-Z0-9]*)/g, (_placeholder, name: string) => {
    const value = name === 'parent' ? parent : row[name === 'id' ? key : name];
    if ((typeof value !== 'string' && typeof value !== 'number') || value === '' || value === 0) {
      missing = true;
      return '';
    }
    return encodeURIComponent(String(value));
  });
  return missing ? undefined : path;
}

const localLabels: Record<string, LocalLabel> = {
  id: ['编号', 'ID'], publicID: ['公开编号', 'Public ID'], title: ['标题', 'Title'], name: ['名称', 'Name'],
  key: ['标识', 'Identifier'], displayName: ['显示名称', 'Display name'], description: ['说明', 'Description'],
  slug: ['短名', 'Slug'], status: ['状态', 'Status'], enabled: ['启用', 'Enabled'], type: ['类型', 'Type'],
  role: ['角色', 'Role'], defaultRole: ['默认角色', 'Default role'], reason: ['操作原因', 'Reason'],
  username: ['用户名', 'Username'], password: ['密码', 'Password'], newPassword: ['新密码', 'New password'],
  mustResetPassword: ['下次登录必须修改密码', 'Require password change on next login'],
  phone: ['手机号', 'Phone'], email: ['电子邮箱', 'Email'], avatarURL: ['头像链接', 'Avatar URL'],
  locale: ['语言', 'Locale'], timezone: ['时区', 'Time zone'], profilePreferences: ['资料偏好', 'Profile preferences'],
  subscriptionStatus: ['订阅状态', 'Subscription status'], subscriptionTier: ['订阅等级', 'Subscription tier'],
  subscriptionPlanName: ['订阅方案', 'Subscription plan'], subscriptionExpiresAt: ['订阅到期时间', 'Subscription expiration'],
  billingBalanceUSD: ['账户余额（美元）', 'Balance (USD)'], balanceUSD: ['账户余额（美元）', 'Balance (USD)'],
  twoFactorEnabled: ['两步验证', 'Two-factor authentication'], lastLoginAt: ['最近登录', 'Last login'],
  lastActiveAt: ['最近活动', 'Last active'], createdAt: ['创建时间', 'Created'], updatedAt: ['更新时间', 'Updated'],
  userCount: ['用户数', 'Users'], modelCount: ['模型数', 'Models'], modelsCount: ['模型数', 'Models'],
  activeModelsCount: ['可用模型数', 'Active models'], isDefault: ['默认', 'Default'], builtIn: ['内置', 'Built-in'],
  isActive: ['有效', 'Active'], rateMultiplierPercent: ['计费倍率（%）', 'Billing multiplier (%)'],
  modelIDs: ['平台模型', 'Platform models'], userIDs: ['成员', 'Members'], groupIDs: ['权限组', 'Permission groups'],
  permissionGroupID: ['权限组', 'Permission group'], rules: ['匹配规则', 'Matching rules'],
  platformModelName: ['平台模型名称', 'Platform model name'], vendor: ['模型厂商', 'Vendor'], vendorName: ['厂商', 'Vendor'],
  displayGroupID: ['展示分组', 'Display group'], displayGroupName: ['展示分组', 'Display group'],
  icon: ['图标', 'Icon'], accessScope: ['访问范围', 'Access scope'], kindsJSON: ['支持的任务类型', 'Task types'],
  capabilitiesJSON: ['模型能力', 'Capabilities'], systemPrompt: ['系统提示词', 'System prompt'],
  protocols: ['协议列表', 'Protocols'], protocol: ['协议', 'Protocol'], contextWindow: ['上下文窗口', 'Context window'],
  sourceCount: ['来源数', 'Sources'], activeSourceCount: ['可用来源数', 'Active sources'],
  upstreamID: ['上游渠道', 'Upstream'], upstreamName: ['上游渠道', 'Upstream'], upstreamModelID: ['上游模型', 'Upstream model'],
  upstreamModelName: ['上游模型名称', 'Upstream model name'], upstreamModelStatus: ['上游模型状态', 'Upstream model status'],
  source: ['来源', 'Source'], priority: ['优先级', 'Priority'], weight: ['权重', 'Weight'],
  taskType: ['测试任务', 'Test task'], sortOrder: ['排序', 'Order'],
  cbPolicyMode: ['熔断策略', 'Circuit-breaker policy'], cbDurationMin: ['熔断时长（分钟）', 'Circuit duration (min)'],
  cbFailureThreshold: ['失败阈值', 'Failure threshold'], cbWindowMin: ['失败观察窗口（分钟）', 'Failure window (min)'],
  cbModelThreshold: ['模型熔断阈值', 'Model circuit threshold'], cbThresholdLogic: ['阈值条件', 'Threshold condition'],
  circuitOpen: ['熔断', 'Circuit open'], circuitUntil: ['熔断截止时间', 'Circuit open until'],
  compatible: ['兼容协议', 'Compatibility'], headersJSON: ['附加请求头', 'Additional headers'],
  protocolDefaultsJSON: ['协议默认参数', 'Protocol defaults'], apiKeys: ['API 密钥', 'API keys'],
  addAPIKeys: ['追加 API 密钥', 'Append API keys'], apiKeysMasked: ['已配置密钥', 'Configured keys'],
  deleteAPIKeyIDs: ['移除已存密钥', 'Remove stored keys'], network: ['网络', 'Network'],
  baseURL: ['服务地址', 'Base URL'], baseUrl: ['服务地址', 'Base URL'],
  connectTimeoutMS: ['连接超时（毫秒）', 'Connect timeout (ms)'], readTimeoutMS: ['读取超时（毫秒）', 'Read timeout (ms)'],
  streamIdleTimeoutMS: ['流空闲超时（毫秒）', 'Stream idle timeout (ms)'], routeStatus: ['路由状态', 'Route status'],
  suggestedPlatformModelName: ['建议平台模型名', 'Suggested model name'], suggestedProtocol: ['建议协议', 'Suggested protocol'],
  alreadySynced: ['已同步', 'Synchronized'], alreadyBound: ['已绑定', 'Linked'],
  origin: ['来源', 'Origin'], fetchedAt: ['抓取时间', 'Fetched at'], refreshing: ['正在刷新', 'Refreshing'],
  pricingMode: ['定价模式', 'Pricing mode'], currency: ['货币', 'Currency'], isFree: ['免费', 'Free'],
  inputUSDPerMTokens: ['输入（美元/百万 Token）', 'Input (USD per million tokens)'],
  outputUSDPerMTokens: ['输出（美元/百万 Token）', 'Output (USD per million tokens)'],
  cacheReadUSDPerMTokens: ['缓存读取（美元/百万 Token）', 'Cache read (USD per million tokens)'],
  cacheWriteUSDPerMTokens: ['缓存写入（美元/百万 Token）', 'Cache write (USD per million tokens)'],
  cacheWritePriceBasis: ['缓存写入价格口径', 'Cache write price basis'],
  callUSDPerCall: ['单次调用（美元）', 'Per call (USD)'], durationUSDPerSecond: ['每秒（美元）', 'Per second (USD)'],
  imagePricingJSON: ['图片定价规则', 'Image pricing rules'], schedulePricingJSON: ['分时定价规则', 'Scheduled pricing rules'],
  tieredPricingJSON: ['阶梯定价规则', 'Tiered pricing rules'], pricing: ['价格明细', 'Price details'], prices: ['价格', 'Prices'],
  amountUSD: ['金额（美元）', 'Amount (USD)'], billingInterval: ['账期', 'Billing interval'],
  periodCreditUSD: ['每期额度（美元）', 'Periodic credit (USD)'], creditUSD: ['额度（美元）', 'Credit (USD)'],
  code: ['编码', 'Code'], codeHint: ['兑换码提示', 'Code hint'], mode: ['模式', 'Mode'],
  durationDays: ['有效天数', 'Duration (days)'], expiresAt: ['到期时间', 'Expires at'], startsAt: ['生效时间', 'Starts at'],
  maxRedemptions: ['兑换总次数上限', 'Maximum redemptions'], perUserLimit: ['每人兑换上限', 'Per-user limit'],
  redeemedCount: ['兑换次数', 'Redemptions'], remainingRedemptions: ['剩余兑换次数', 'Remaining redemptions'],
  planID: ['订阅方案', 'Subscription plan'], planName: ['订阅方案', 'Subscription plan'], quantity: ['生成数量', 'Quantity'],
  rewardType: ['权益类型', 'Reward type'], pinned: ['置顶', 'Pinned'], contentMarkdown: ['正文', 'Content'],
  post: ['发布', 'Publish'], trigger: ['触发词', 'Trigger'], markdown: ['技能正文', 'Skill content'],
  content: ['提示词内容', 'Prompt content'], version: ['版本', 'Version'], scope: ['范围', 'Scope'],
  propsSchema: ['参数结构', 'Parameter schema'], propsSummary: ['参数说明', 'Parameter summary'],
  rendererSource: ['渲染器源码', 'Renderer source'], rendererKind: ['渲染器类型', 'Renderer type'],
  authToken: ['访问令牌', 'Access token'], toolCount: ['工具数', 'Tools'], activeToolCount: ['可用工具数', 'Active tools'],
  lastSyncedAt: ['最近同步时间', 'Last synchronized'], lastError: ['最近错误', 'Last error'],
  attachmentArgument: ['附件参数', 'Attachment argument'], attachmentInputMode: ['附件输入', 'Attachment input'],
  attachmentEncoding: ['附件编码', 'Attachment encoding'], attachmentPromptArgument: ['附件提示参数', 'Attachment prompt argument'],
  priceNanousd: ['每次调用价格（纳美元）', 'Price per call (nano-USD)'],
  priceUSDPerCall: ['每次调用价格（美元）', 'Price per call (USD)'],
  loginEnabled: ['允许登录', 'Allow sign-in'], registrationEnabled: ['允许注册', 'Allow registration'],
  clientID: ['客户端 ID', 'Client ID'], clientSecret: ['客户端密钥', 'Client secret'], logoURL: ['标志链接', 'Logo URL'],
  issuerURL: ['签发方地址', 'Issuer URL'], discoveryURL: ['发现文档地址', 'Discovery URL'], authURL: ['授权地址', 'Authorization URL'],
  tokenURL: ['令牌地址', 'Token URL'], userinfoURL: ['用户信息地址', 'User information URL'], jwksURL: ['公钥集合地址', 'JWKS URL'],
  scopes: ['访问权限范围', 'Scopes'], subjectField: ['用户标识字段', 'Subject field'], emailField: ['邮箱字段', 'Email field'],
  emailVerifiedField: ['邮箱验证字段', 'Verified email field'], nameField: ['姓名字段', 'Name field'], avatarField: ['头像字段', 'Avatar field'],
  ownerLabel: ['所有者', 'Owner'], host: ['主机', 'Host'], fileName: ['文件名', 'File name'], fileID: ['文件编号', 'File ID'],
  fileCount: ['文件数', 'Files'], readyFileCount: ['已就绪文件', 'Ready files'], sizeBytes: ['大小', 'Size'],
  contentType: ['内容类型', 'Content type'], mimeType: ['文件类型', 'File type'], width: ['宽度', 'Width'], height: ['高度', 'Height'],
  extractStatus: ['提取状态', 'Extraction status'], embedStatus: ['向量化状态', 'Embedding status'], embedError: ['向量化错误', 'Embedding error'],
  readyCount: ['已就绪', 'Ready'], pendingCount: ['待处理', 'Pending'], activeCount: ['正在执行', 'Running'],
  staleCount: ['需要更新', 'Stale'], stalledCount: ['已停滞', 'Stalled'], failedCount: ['失败', 'Failed'],
  emptyCount: ['无文本', 'Empty'], unsupportedCount: ['不支持', 'Unsupported'], modelSignature: ['模型签名', 'Model signature'],
  needsReindex: ['需要重建索引', 'Requires reindex'], reindexRunning: ['正在重建索引', 'Reindex running'],
  reachable: ['连通', 'Reachable'], endpoint: ['服务地址', 'Endpoint'], managed: ['由系统管理', 'Managed'],
  containerName: ['容器', 'Container'], image: ['镜像', 'Image'], message: ['状态说明', 'Message'],
  provider: ['供应商', 'Provider'], model: ['模型', 'Model'], dimension: ['向量维度', 'Dimensions'],
  category: ['分类', 'Category'], categories: ['分类', 'Categories'], categoryScores: ['分类分数', 'Category scores'],
  checkCount: ['审核次数', 'Checks'], hitCount: ['命中次数', 'Hits'], failureCount: ['失败次数', 'Failures'],
  result: ['结果', 'Result'], direction: ['方向', 'Direction'], modality: ['模态', 'Modality'],
  event: ['事件', 'Event'], decryptedText: ['解密文本', 'Decrypted text'], images: ['图片', 'Images'],
  textAvailable: ['文本可用', 'Text available'], imagesAvailable: ['图片可用', 'Images available'],
  contentSummary: ['内容摘要', 'Content summary'], apiKey: ['API 密钥', 'API key'], apiKeyConfigured: ['已配置 API 密钥', 'API key configured'],
  clearAPIKey: ['清除 API 密钥', 'Clear API key'], timeoutSeconds: ['超时（秒）', 'Timeout (s)'],
  queueCapacity: ['队列容量', 'Queue capacity'], maxConcurrency: ['最大并发', 'Maximum concurrency'], policy: ['审核策略', 'Moderation policy'],
  statDate: ['统计日期', 'Date'], periodStart: ['统计周期', 'Period'], callCount: ['调用次数', 'Calls'],
  recordCount: ['记录数', 'Records'], billedUSD: ['费用（美元）', 'Charges (USD)'], totalTokens: ['Token 总数', 'Total tokens'],
  inputTokens: ['输入 Token', 'Input tokens'], outputTokens: ['输出 Token', 'Output tokens'], reasoningTokens: ['推理 Token', 'Reasoning tokens'],
  avgLatencyMS: ['平均延迟（毫秒）', 'Average latency (ms)'], latencyMS: ['延迟（毫秒）', 'Latency (ms)'],
  userLabel: ['用户', 'User'], userID: ['用户编号', 'User ID'], actorLabel: ['操作人', 'Actor'], action: ['操作', 'Action'],
  errorCode: ['错误代码', 'Error code'], statusCode: ['状态码', 'Status code'], cause: ['原因', 'Cause'],
  method: ['请求方式', 'Method'], resource: ['资源', 'Resource'], resourceID: ['资源编号', 'Resource ID'],
  occurredAt: ['发生时间', 'Occurred'], requestID: ['请求编号', 'Request ID'], eventType: ['事件类型', 'Event type'],
  eventScope: ['事件范围', 'Event scope'], orderNo: ['订单号', 'Order number'], payAmountCents: ['支付金额（最小货币单位）', 'Paid amount (minor unit)'],
  payCurrency: ['支付货币', 'Payment currency'], summary: ['摘要', 'Summary'], inputJSON: ['输入详情', 'Input details'],
  outputJSON: ['输出详情', 'Output details'], errorJSON: ['错误详情', 'Error details'], payloadJSON: ['事件数据', 'Event data'],
  before: ['清理此时间以前的日志', 'Delete logs older than'], dsn: ['Open WebUI 数据库连接串', 'Open WebUI database DSN'],
  dryRun: ['预览导入', 'Preview import'], creditMultiplier: ['额度倍率', 'Credit multiplier'],
};

export function fieldLabel(name: string): LocalLabel {
  if (localLabels[name]) return localLabels[name];
  const readable = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ');
  const title = readable.charAt(0).toUpperCase() + readable.slice(1);
  return [title, title];
}

const choiceNames: Record<string, LocalLabel> = {
  active: ['启用', 'Active'], inactive: ['停用', 'Inactive'], disabled: ['停用', 'Disabled'], suspended: ['暂停', 'Suspended'],
  info: ['信息', 'Information'], warning: ['警告', 'Warning'], critical: ['紧急', 'Critical'], normal: ['常规', 'Normal'], general: ['一般', 'General'],
  user: ['用户', 'User'], admin: ['管理员', 'Administrator'], superadmin: ['超级管理员', 'Super administrator'],
  public: ['公开', 'Public'], internal: ['内部', 'Internal'], default: ['默认', 'Default'], enforced: ['强制', 'Enforced'],
  or: ['任一', 'Either'], and: ['全部', 'Both'], custom: ['自定义', 'Custom'],
  USD: ['美元', 'USD'], CNY: ['人民币', 'CNY'], usage: ['按量计费', 'Usage'], period: ['订阅计费', 'Subscription'],
  month: ['月', 'Month'], year: ['年', 'Year'], lifetime: ['永久', 'Lifetime'], token: ['按 Token', 'Per token'],
  call: ['按次', 'Per call'], duration: ['按时长', 'Duration'], tiered: ['阶梯计费', 'Tiered'],
  direct: ['直接计价', 'Direct'], anthropic_5m: ['Anthropic 5 分钟', 'Anthropic 5-minute'],
  chat: ['对话', 'Chat'], image_generation: ['图片生成', 'Image generation'], image_edit: ['图片编辑', 'Image edit'],
  video_generation: ['视频生成', 'Video generation'], video_extension: ['视频延长', 'Video extension'],
  none: ['无', 'None'], image: ['图片', 'Image'], 'zh-CN': ['简体中文', 'Simplified Chinese'], 'en-US': ['英语', 'English'],
  locked: ['已锁定', 'Locked'], pending_activation: ['待激活', 'Pending activation'], deactivated: ['已注销', 'Deactivated'],
  audit: ['审计日志', 'Audit logs'], auth: ['登录事件', 'Authentication events'], orders: ['支付订单', 'Payment orders'],
  conversation: ['对话事件', 'Conversation events'], moderation: ['审核事件', 'Moderation events'], errors: ['错误日志', 'Error logs'],
  image_gen: ['图片生成', 'Image generation'], video_gen: ['视频生成', 'Video generation'],
  openai_chat_completions: ['OpenAI Chat Completions', 'OpenAI Chat Completions'],
  openai_responses: ['OpenAI Responses', 'OpenAI Responses'],
  openai_image_generations: ['OpenAI 图片生成', 'OpenAI Image Generations'],
  openai_image_edits: ['OpenAI 图片编辑', 'OpenAI Image Edits'],
  openai_video_generations: ['OpenAI 视频生成', 'OpenAI Video Generations'],
  deepseek_responses: ['DeepSeek Responses', 'DeepSeek Responses'],
  anthropic_messages: ['Anthropic Messages', 'Anthropic Messages'],
  google_generate_content: ['Google Generate Content', 'Google Generate Content'],
  google_image_generation: ['Google 图片生成', 'Google Image Generation'],
  gemini_interactions: ['Gemini Interactions', 'Gemini Interactions'],
  xai_responses: ['xAI Responses', 'xAI Responses'], xai_image: ['xAI 图片生成', 'xAI Image Generation'],
  xai_image_edits: ['xAI 图片编辑', 'xAI Image Edits'], xai_video: ['xAI 视频生成', 'xAI Video Generation'],
  xai_video_extensions: ['xAI 视频延长', 'xAI Video Extensions'],
  openrouter_chat_completions: ['OpenRouter Chat Completions', 'OpenRouter Chat Completions'],
  openrouter_responses: ['OpenRouter Responses', 'OpenRouter Responses'],
  openrouter_images: ['OpenRouter 图片', 'OpenRouter Images'],
  chat01_chat_completions: ['Chat01 Chat Completions', 'Chat01 Chat Completions'],
};

export function choiceLabel(value: string): LocalLabel {
  return choiceNames[value] ?? [value, value];
}

const extraChoices: Record<string, readonly string[]> = {
  role: ['user', 'admin', 'superadmin'], status: ['active', 'inactive'], locale: ['zh-CN', 'en-US'],
  currency: ['USD', 'CNY'], subscriptionTier: ['free', 'pro', 'max', 'ultra'],
  protocol: [
    'openai_chat_completions', 'openai_responses', 'openai_image_generations', 'openai_image_edits',
    'openai_video_generations', 'deepseek_responses', 'anthropic_messages', 'google_generate_content',
    'google_image_generation', 'gemini_interactions', 'xai_responses', 'xai_image', 'xai_image_edits',
    'xai_video', 'xai_video_extensions', 'openrouter_chat_completions', 'openrouter_responses',
    'openrouter_images', 'chat01_chat_completions',
  ],
  kindsJSON: ['chat', 'image_gen', 'image_edit', 'video_gen', 'video_extension'],
};
export function fieldChoices(field: FieldShape): readonly Choice[] | undefined {
  return (field.choices ?? extraChoices[field.name === 'protocols' ? 'protocol' : field.name])?.map((value) => [value, choiceLabel(value)]);
}

export const kindsByProtocol: Record<string, readonly string[]> = {
  openai_image_generations: ['image_gen'], openai_image_edits: ['image_edit'], openai_video_generations: ['video_gen'],
  google_image_generation: ['image_gen', 'image_edit'], gemini_interactions: ['chat', 'image_gen', 'image_edit', 'video_gen'],
  xai_image: ['image_gen'], xai_image_edits: ['image_edit'], xai_video: ['video_gen'],
  xai_video_extensions: ['video_extension'], openrouter_images: ['image_gen', 'image_edit'],
};

const secretFields = new Set(['password', 'newPassword', 'clientSecret', 'authToken', 'apiKey', 'apiKeys', 'addAPIKeys', 'dsn']);
export const secretField = (name: string) => secretFields.has(name);
export const upstreamKeysField = (name: string) => name === 'apiKeys' || name === 'addAPIKeys';
export const redactedHeader = (value: unknown) => typeof value === 'string' && /:\s*"\*{8}"/.test(value);
export const canShowField = (name: string) => !secretField(name) &&
  !/^(?:accessToken|refreshToken|authorization|headersJSON|inputSchemaJSON)$/i.test(name);

const multiline = /(?:JSON|Markdown|Prompt|Schema|Source|^description$|^content$|^markdown$)/;
export const longField = (name: string) => multiline.test(name);
export const dateTimeField = (name: string) => /^(?:startsAt|expiresAt|subscriptionExpiresAt|before)$/.test(name);

export function normalizeDay(value: string, end = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const local = new Date(`${value}T${end ? '23:59:59.999' : '00:00:00'}`);
  if (!Number.isFinite(local.getTime())) return value;
  const [year, month, day] = value.split('-').map(Number);
  return local.getFullYear() === year && local.getMonth() + 1 === month && local.getDate() === day ? local.toISOString() : value;
}

export function calendarRange(days: number) {
  const end = new Date();
  const start = new Date(end);
  start.setDate(start.getDate() - days + 1);
  const local = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  return { start_date: local(start), end_date: local(end) };
}

export function validCalendarRange(start: string, end: string) {
  if (!start && !end) return true;
  if (normalizeDay(start) === start || normalizeDay(end) === end) return false;
  const difference = (Date.parse(end) - Date.parse(start)) / 86_400_000;
  return difference >= 0 && difference < 366;
}

export function parseChoices(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string');
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parseChoices(parsed) : [];
  } catch { return []; }
}

export type DraftValue = string | boolean | unknown[] | null;
export type AdminDraft = Record<string, DraftValue>;

export function createDraft(form: FormSpec, row: AdminRow): AdminDraft {
  const item = form.prepare?.(row) ?? row;
  return Object.fromEntries(form.fields.map((field) => {
    const use = form.aliases?.[field.name] ?? field.name;
    const value = secretField(field.name) ? form.defaults?.[field.name] : item[use] ?? form.defaults?.[field.name];
    if (value === undefined || value === null) return [field.name, ''];
    if (form.relations?.[field.name] && Array.isArray(value)) return [field.name, value];
    if (typeof value === 'boolean') return [field.name, value];
    return [field.name, typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value)];
  }));
}

type Translate = (zh: string, en: string) => string;

export function buildBody(form: FormSpec, draft: AdminDraft, original: AdminDraft, existing: boolean, t: Translate) {
  const body: AdminRow = {};
  for (const field of form.fields) {
    const value = draft[field.name];
    const changed = JSON.stringify(value) !== JSON.stringify(original[field.name]);
    const included = !existing || form.full || changed;
    if (!included || (form.omit?.includes(field.name) && !field.required)) continue;
    const title = t(...fieldLabel(field.name));
    const text = typeof value === 'string' ? value.trim() : undefined;
    if (field.name === 'headersJSON' && (redactedHeader(text) || (!text && redactedHeader(original[field.name])))) {
      throw new Error(t('请为脱敏的请求头填写真值，或输入 {} 清空所有请求头。', 'Replace masked headers with their real values or enter {} to clear all headers.'));
    }
    if (upstreamKeysField(field.name)) {
      const keys = (Array.isArray(value) ? value : [value]).flatMap((key) =>
        typeof key === 'string' && key.trim() ? [{ key: key.trim(), status: 'active' }] : []);
      if (keys.length) body[field.name] = JSON.stringify({ keys, strategy: 'round_robin' });
      else if (field.required) throw new Error(t('至少填写一条有效的 API 密钥。', 'Enter at least one API key.'));
      continue;
    }
    const unset = value === undefined || text === '';
    if (unset && field.required && !(existing && field.name === 'description')) {
      throw new Error(t(`请填写${title}。`, `Enter ${title}.`));
    }
    if (unset) {
      if (secretField(field.name) || !existing || (!changed && !field.required)) continue;
      if (field.nullable) body[field.name] = null;
      else if (field.type === 'string' && !dateTimeField(field.name)) body[field.name] = '';
      continue;
    }
    if (field.type === 'number' || field.type === 'integer') {
      const numeric = Number(value);
      if (!Number.isFinite(numeric) || (field.type === 'integer' && !Number.isSafeInteger(numeric)) ||
        (field.minimum !== undefined && numeric < field.minimum) || (field.maximum !== undefined && numeric > field.maximum)) {
        throw new Error(t(`请检查${title}的数值。`, `Check the numeric value for ${title}.`));
      }
      body[field.name] = numeric;
      continue;
    }
    if (field.type === 'boolean') {
      body[field.name] = value === true || value === 'true';
      continue;
    }
    if (field.type === 'object' || field.type === 'array' || /JSON$/.test(field.name) || field.name === 'propsSchema') {
      try {
        const parsed: unknown = text === undefined ? value : JSON.parse(text);
        if ((field.type === 'array' && !Array.isArray(parsed)) || (field.type === 'object' && !isRow(parsed)) ||
          (Array.isArray(parsed) && field.minItems !== undefined && parsed.length < field.minItems) ||
          (Array.isArray(parsed) && field.maxItems !== undefined && parsed.length > field.maxItems) ||
          (Array.isArray(parsed) && field.itemType === 'integer' && parsed.some((item) => !Number.isSafeInteger(item))) ||
          (Array.isArray(parsed) && field.itemType === 'string' && parsed.some((item) => typeof item !== 'string'))) throw new Error();
        body[field.name] = field.type === 'string' ? text ?? JSON.stringify(parsed) : parsed;
      } catch { throw new Error(t(`请检查${title}的 JSON 格式。`, `Check the JSON format for ${title}.`)); }
      continue;
    }
    const valueText = dateTimeField(field.name) ? normalizeDay(String(value)) : String(value);
    if ((field.minLength !== undefined && valueText.length < field.minLength) ||
      (field.maxLength !== undefined && valueText.length > field.maxLength) ||
      (dateTimeField(field.name) && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(valueText))) {
      throw new Error(t(`请检查${title}的格式与长度。`, `Check the format and length of ${title}.`));
    }
    body[field.name] = valueText;
  }
  return body;
}
