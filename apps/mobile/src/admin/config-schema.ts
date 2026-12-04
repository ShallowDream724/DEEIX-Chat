import type { ModelResponse } from '@deeix/api-contract';

export type Localized = readonly [zh: string, en: string];
export type ConfigCondition = readonly [field: string, equals?: string] |
  { all: readonly ConfigCondition[] } | { any: readonly ConfigCondition[] } | { not: ConfigCondition };

type SettingsFieldCopy = {
  kind?: 'textarea' | 'json' | 'multi-check' | 'tabs' | 'button';
  placeholder?: string | Localized;
  suffix?: string | Localized;
  zeroLabel?: Localized;
  inset?: string;
  when?: ConfigCondition;
  disabledWhen?: ConfigCondition;
};
type ConfigFieldCopy = readonly [id: string, label: Localized, detail?: Localized, options?: SettingsFieldCopy];
type ConfigGroup = { id: string; title: Localized; fields: readonly ConfigFieldCopy[] };

const groups: Record<string, readonly ConfigGroup[]> = {
  login: [
    { id: "login-page", title: ["登录页面","Sign-in page"], fields: [
      ["auth.login_default_next_path", ["默认跳转路径","Default redirect path"], ["访问 /login 且没有 next 参数时，登录成功后的默认跳转路径。","Default destination after sign-in when /login has no next parameter."], { placeholder: "/chat" }],
    ] },
    { id: "login-methods", title: ["登录与注册","Sign-in & registration"], fields: [
      ["auth.email_login_enabled", ["邮箱登录","Email login"], ["允许用户使用邮箱和密码登录。","Allow users to sign in with email and password."]],
      ["auth.email_registration_enabled", ["邮箱注册","Email registration"], ["允许用户通过邮箱创建账号。","Allow users to create accounts with email."], { disabledWhen: ["auth.email_login_enabled","false"] }],
      ["auth.password_reset_enabled", ["重置密码","Password reset"], ["允许用户登录页重置密码（需开启邮箱验证）。","Allow users to reset passwords from the sign-in page. Requires email verification."], { disabledWhen: ["auth.email_verification_enabled","false"] }],
      ["auth.username_login_enabled", ["用户名登录","Username login"], ["允许用户使用用户名和密码登录。","Allow users to sign in with username and password."]],
      ["auth.third_party_login_enabled", ["第三方登录","Third-party login"], ["开启后可配置并展示 OIDC / OAuth2 身份源。","Enable and show configured OIDC / OAuth2 identity providers."]],
    ] },
    { id: "login-verification", title: ["人机验证","Human verification"], fields: [
      ["auth.turnstile_registration_enabled", ["注册人机验证","Registration human check"], ["启用后，邮箱注册需要通过 Cloudflare Turnstile；OIDC / OAuth2 登录不需要。","Require Cloudflare Turnstile for email registration. OIDC / OAuth2 sign-in does not require it."], { disabledWhen: ["auth.email_registration_enabled","false"] }],
      ["auth.turnstile_site_key", ["Turnstile Site Key","Turnstile Site Key"], ["Cloudflare Turnstile 前端站点密钥。","Public Cloudflare Turnstile site key used by the sign-up form."], { placeholder: "0x4AAAA...", inset: "turnstile", when: ["auth.turnstile_registration_enabled","true"] }],
      ["auth.turnstile_secret_key", ["Turnstile Secret Key","Turnstile Secret Key"], ["Cloudflare Turnstile 服务端校验密钥，保存后不会回显。","Server-side Cloudflare Turnstile validation key. It is hidden after saving."], { inset: "turnstile", when: ["auth.turnstile_registration_enabled","true"] }],
    ] },
    { id: "login-email", title: ["绑定与验证","Binding & verification"], fields: [
      ["auth.email_verification_enabled", ["开启邮箱验证","Email verification"], ["邮箱注册时要求填写邮件验证码。","Require an email verification code during email registration."]],
      ["auth.smtp_host", ["SMTP 主机","SMTP host"], ["发送注册验证码的 SMTP 服务地址。","SMTP server address used to send registration verification codes."], { placeholder: "smtp.example.com", inset: "smtp", when: ["auth.email_verification_enabled","true"] }],
      ["auth.smtp_port", ["SMTP 端口","SMTP port"], ["SMTP 服务端口，常见为 465 或 587。","SMTP server port, commonly 465 or 587."], { placeholder: "587", inset: "smtp", when: ["auth.email_verification_enabled","true"] }],
      ["auth.smtp_username", ["SMTP 用户名","SMTP username"], ["SMTP 登录账号，通常为完整邮箱地址。","SMTP login account, usually a full email address."], { placeholder: "noreply@example.com", inset: "smtp", when: ["auth.email_verification_enabled","true"] }],
      ["auth.smtp_password", ["SMTP 密码","SMTP password"], ["SMTP 登录密码或应用专用密码。","SMTP login password or application-specific password."], { inset: "smtp", when: ["auth.email_verification_enabled","true"] }],
      ["auth.smtp_from", ["发件人","Sender"], ["验证码邮件发件人，留空使用 SMTP 用户名。","Sender shown in verification emails. Leave empty to use the SMTP username."], { placeholder: "DEEIX Chat <noreply@example.com>", inset: "smtp", when: ["auth.email_verification_enabled","true"] }],
      ["auth.email_registration_allowed_domains", ["注册域名白名单","Registration domain allowlist"], ["允许注册的邮箱域名，留空表示不限制。","Allowed email domains for registration. Leave empty to allow all domains."], { kind: "textarea", placeholder: "example.com\ncompany.com" }],
      ["auth.email_registration_block_plus_alias", ["禁止邮箱别名","Block plus aliases"], ["禁止使用 + 别名邮箱注册。","Block registration with + alias email addresses."]],
      ["auth.auto_link_verified_email", ["同邮箱自动绑定","Auto-link same email"], ["第三方身份返回的邮箱与本地账号一致，且该身份源的邮箱验证字段（默认 email_verified）为 true 时，才会自动绑定到已有账号。","Automatically link to an existing local account only when the third-party email matches and the provider's email verification field, email_verified by default, is true."]],
    ] },
    { id: "login-security", title: ["登录安全","Sign-in security"], fields: [
      ["auth.token_ttl_hours", ["访问令牌有效期","Access token lifetime"], ["Access Token 有效期，单位小时，范围 1-168。","Access Token lifetime in hours. Range: 1-168."], { placeholder: "24" }],
      ["auth.refresh_token_ttl_hours", ["登录保持时间","Keep signed in"], ["Refresh Token 与会话保持时间，单位小时，范围 1-8760。","Refresh Token and session lifetime in hours. Range: 1-8760."], { placeholder: "720" }],
      ["auth.login_max_failures", ["失败锁定阈值","Failure lock threshold"], ["同一账号连续登录失败达到该次数后进入锁定，填 0 表示关闭锁定。","Lock an account after this many consecutive failed sign-in attempts. Set 0 to disable account locking."], { placeholder: "5" }],
      ["auth.login_lock_minutes", ["锁定时长","Lock duration"], ["登录失败触发锁定后的持续时间，单位分钟，填 0 表示关闭锁定。","Lock duration in minutes after too many failed sign-in attempts. Set 0 to disable account locking."], { placeholder: "15" }],
      ["auth.rate_limit_enabled", ["平台限流","Platform rate limit"], ["启用后由平台返回 HTTP 429；关闭时可交由 Traefik、网关或其他外层组件处理。","When enabled, the platform returns HTTP 429. Disable it when Traefik, a gateway, or another outer layer handles rate limiting."]],
      ["auth.rate_limit_rpm", ["用户接口限流","User API rate limit"], ["登录后用户接口的基础每分钟请求上限；平台限流关闭时不生效。","Base per-minute request limit for signed-in user APIs. It has no effect when platform rate limiting is disabled."], { placeholder: "60", inset: "rate-limit", when: ["auth.rate_limit_enabled","true"] }],
      ["auth.public_auth_rate_limit_rpm", ["公开鉴权限流","Public auth rate limit"], ["公开登录、注册、刷新令牌等接口的基础每分钟请求上限；平台限流关闭时不生效。","Base per-minute request limit for public login, registration, and token refresh APIs. It has no effect when platform rate limiting is disabled."], { placeholder: "30", inset: "rate-limit", when: ["auth.rate_limit_enabled","true"] }],
    ] },
  ],
  billing: [
    { id: "billing-mode", title: ["计费方式","Billing mode"], fields: [
      ["billing.mode", ["计费模式","Billing mode"], ["自用模式只记录用量；周期计费按订阅额度限制；按量计费按模型定价计算费用。","Self-use records usage only. Subscription billing limits usage by plan credits. Usage billing calculates cost from model pricing."]],
      ["billing.display_currency", ["费用展示币种","Display currency"], ["统一控制用户端费用展示。账务、扣费和接口字段仍按 USD / 纳美元记录。","Controls user-facing cost display globally. Accounting, deductions, and API fields remain recorded in USD / nanousd."]],
      ["billing.usd_to_cny_rate", ["USD -> CNY 汇率","USD -> CNY rate"], ["平台级人民币换算汇率，供费用展示和人民币支付金额计算使用。","Platform-level CNY conversion rate used for cost display and CNY payment amounts."]],
      ["billing.prepaid_amount_usd", ["单次预留金额","Per-request reservation"], ["每个付费调用开始前预留的风险预算，最终仍按真实账单扣费。设为 0 时按剩余槽位动态分配可用预算，最多支持 5 个并发付费调用。","Risk budget reserved before each paid call; final billing still uses actual usage. Set to 0 to distribute the available budget across up to 5 concurrent paid calls."], { when: {"not":["billing.mode","self"]} }],
    ] },
    { id: "billing-payment", title: ["支付配置","Payment settings"], fields: [
      ["billing.payment_providers", ["支付渠道","Payment channels"], ["Stripe 和易支付可以同时启用，用户支付时选择本次渠道。","Stripe and EPay can be enabled together. Users choose the channel at checkout."]],
      ["billing.stripe_publishable_key", ["Publishable Key","Publishable Key"], ["Stripe 前端公开 Key。","Stripe public frontend key."], { placeholder: "pk_..." }],
      ["billing.stripe_secret_key", ["Secret Key","Secret Key"], ["Stripe 服务端密钥。","Stripe server-side secret key."], { placeholder: "sk_..." }],
      ["billing.stripe_webhook_secret", ["Webhook Secret","Webhook Secret"], ["用于校验 Stripe 回调签名。","Used to verify Stripe webhook signatures."], { placeholder: "whsec_..." }],
      ["billing.epay_gateway_url", ["页面跳转网关","Redirect gateway"], ["当前支持 submit.php 页面跳转协议。可填写易支付站点地址或完整的 submit.php 地址。","Currently supports the submit.php browser redirect protocol. Enter an EPay site URL or an exact submit.php URL."], { placeholder: "https://..." }],
      ["billing.epay_pid", ["商户 ID","Merchant ID"], ["易支付分配的商户编号。","Merchant ID assigned by EPay."]],
      ["billing.epay_key", ["商户密钥","Merchant key"], ["易支付签名密钥。","EPay signing key."]],
      ["billing.epay_types", ["支付类型 JSON","Payment types JSON"], ["使用 name 作为前端展示名称，type 作为传给易支付的通道值。","Use name as the frontend display name and type as the channel value sent to EPay."], { kind: "textarea" }],
    ] },
  ],
  conversation: [
    { id: "conversation", title: ["会话配置","Conversation settings"], fields: [
      ["chat.conversation_default_model", ["新会话默认模型","New conversation default model"], ["用户选择系统推荐或未设置个人默认模型时优先使用；留空时回退到第一个可用模型。","Used first when users choose System recommended or have no personal default model. Leave empty to fall back to the first available model."]],
      ["chat.conversation_task_model", ["任务执行模型","Task model"], ["生成会话标题和标签时使用的聊天模型。","Chat model used to generate conversation titles and labels."]],
      ["chat.conversation_title_prompt", ["生成标题提示词","Title generation prompt"], ["模型需返回 JSON：'{' \"title\": \"你归纳的标题\" '}'。支持 '{{MESSAGES}}' 占位符。","The model must return JSON: '{' \"title\": \"your summarized title\" '}'. Supports the '{{MESSAGES}}' placeholder."], { kind: "textarea", placeholder: ["留空使用内置默认提示词","Leave empty to use the built-in default prompt"] }],
      ["chat.conversation_labels_prompt", ["生成标签提示词","Label generation prompt"], ["模型需返回 JSON：'{' \"labels\": [\"标签1\", \"标签2\"] '}'。支持 '{{MESSAGES}}' 占位符。","The model must return JSON: '{' \"labels\": [\"label1\", \"label2\"] '}'. Supports the '{{MESSAGES}}' placeholder."], { kind: "textarea", placeholder: ["留空使用内置默认提示词","Leave empty to use the built-in default prompt"] }],
      ["chat.default_system_prompt", ["全局默认系统提示词","Global default system prompt"], ["作为所有聊天模型的全局行为指令；空值表示不注入。模型级提示词会在其后追加。","Global behavior instructions for all chat models. Leave empty to inject nothing. Model-level prompts are appended after it."], { kind: "textarea", placeholder: ["例如：保持回答准确、清晰，并遵循平台安全要求。","Example: keep answers accurate and clear, and follow platform safety requirements."] }],
      ["chat.ui_components_enabled", ["交互式组件","Interactive components"], ["允许模型在回复中输出交互式组件（图表、表格、计算器、甘特图等）。关闭后不向模型注入组件目录，用户侧选择器隐藏，已有消息中的组件块以原始内容显示；管理端组件库不受影响。","Let the model emit interactive components (charts, tables, calculators, Gantt charts, and more) in replies. When off, the catalog is not injected, the picker is hidden, and existing blocks show their raw content; the admin library stays editable."]],
      ["chat.process_trace_enabled", ["处理过程记录","Processing steps"], ["记录并向用户展示每条回复的处理过程（上下文规划、检索、工具调用摘要）。关闭后不再写入轨迹数据，用户设置中的对应开关同时隐藏。","Record and show the processing steps for each reply (context planning, retrieval, tool summaries). When off, no trace data is written and the matching user setting is hidden."]],
    ] },
    { id: "contextManagement", title: ["上下文管理","Context management"], fields: [
      ["chat.context_window_fallback_tokens", ["默认上下文窗口","Default context window"], ["无法识别模型上下文窗口时使用的默认值。","Used when the model context window cannot be identified."], { placeholder: ["默认 128000","Default 128000"] }],
      ["chat.context_token_budget_enabled", ["Token 预算保护","Token budget protection"], ["发送前检查模型上下文预算，超限时停止发送。已开启自动压缩时，先尝试压缩历史内容。","Check the model context budget before sending and stop requests that exceed it. If automatic compression is enabled, try compressing history first."]],
      ["chat.context_compact_enabled", ["上下文压缩","Context compression"], ["将较早的对话整理为滚动摘要。开启后，用户仍可在聊天设置中选择是否使用。","Summarize older conversation turns into a rolling context. Users can still opt out in chat settings."]],
      ["chat.context_max_turns", ["压缩触发轮次","Compression trigger turns"], ["对话超过该轮次数时触发上下文压缩；设为 0 表示关闭按轮次触发。","Trigger context compression when the conversation exceeds this turn count. Set 0 to disable this trigger."], { placeholder: ["触发轮次","Trigger turns"], inset: "context_compact", when: ["chat.context_compact_enabled","true"] }],
      ["chat.context_compact_trigger_percent", ["压缩触发比例","Compression trigger ratio"], ["累计上下文达到当前模型有效输入预算的该比例时触发压缩；设为 0 表示关闭按 Token 触发。","Trigger compression when accumulated context reaches this percentage of the active model's effective input budget. Set 0 to disable the token trigger."], { placeholder: ["默认 80","Default 80"], suffix: "%", inset: "context_compact", when: ["chat.context_compact_enabled","true"] }],
      ["chat.context_compact_preserve_recent_turns", ["原文保留轮次","Recent turns to preserve"], ["用于设置压缩时保留的最近原始轮次数量，其余较早内容会写入摘要。","Recent original turns to keep during compression. Older content is summarized."], { placeholder: ["保留轮次","Turns to preserve"], inset: "context_compact", when: ["chat.context_compact_enabled","true"] }],
      ["chat.context_compact_highlights_per_role", ["每角色摘要条数","Highlights per role"], ["用于设置模板压缩时，用户和助手各自最多保留多少条摘要信息。","Maximum summary highlights retained for each user and assistant role during template compression."], { placeholder: ["摘要条数","Highlight count"], inset: "context_compact", when: ["chat.context_compact_enabled","true"] }],
      ["chat.context_compact_snippet_chars", ["片段字符上限","Snippet character limit"], ["用于设置模板压缩时单条消息片段允许保留的最大字符数。","Maximum characters retained in one message snippet during template compression."], { placeholder: ["字符数上限","Character limit"], inset: "context_compact", when: ["chat.context_compact_enabled","true"] }],
      ["chat.context_artifact_retention_days", ["证据保留天数","Evidence retention days"], ["用于设置上下文证据的保留时长，包含 RAG 结果、历史证据和工具结果；0 表示不自动过期。","Retention period for context evidence, including RAG results, historical evidence, and tool results. 0 disables automatic expiry."], { placeholder: ["保留天数","Retention days"], inset: "context_compact", when: ["chat.context_compact_enabled","true"] }],
      ["chat.compact_async_enabled", ["后台执行压缩","Background compression"], ["开启后会在当前回复完成后执行模板或 LLM 压缩；压缩结果写入消息处理记录，并记录后端开始、完成或失败日志。","Run template or LLM compression after the current response. Results are persisted in the message process trace, with start, completion, and failure recorded in backend logs."], { inset: "context_compact", when: ["chat.context_compact_enabled","true"] }],
      ["chat.compact_llm_enabled", ["LLM 压缩","LLM compression"], ["开启后会调用模型生成语义摘要；关闭后仅使用模板摘要。","Call a model to generate semantic summaries. When off, only template summaries are used."], { inset: "context_compact", when: ["chat.context_compact_enabled","true"] }],
      ["chat.compact_task_model", ["压缩模型","Compression model"], ["用于指定生成压缩摘要时使用的模型。跟随当前模型时，非聊天模型会回退到默认聊天模型。","Model used to generate compression summaries. Follow current model falls back to the default chat model when the active conversation model is not chat-capable."], { inset: "compact_llm", when: {"all":[["chat.context_compact_enabled","true"],["chat.compact_llm_enabled","true"]]} }],
      ["chat.compact_max_failures", ["熔断阈值","Circuit threshold"], ["用于设置 LLM 压缩的连续失败阈值；达到后会自动降级为模板摘要。","Consecutive failure threshold for LLM compression. After reaching it, the system falls back to template summaries."], { placeholder: ["熔断阈值","Circuit threshold"], inset: "compact_llm", when: {"all":[["chat.context_compact_enabled","true"],["chat.compact_llm_enabled","true"]]} }],
      ["chat.compact_system_prompt", ["全量摘要提示词","Full summary prompt"], ["用于自定义全量压缩时发送给 LLM 的指令；留空时使用内置默认值。","Custom instruction sent to the LLM for full compression. Leave empty to use the built-in default."], { kind: "textarea", placeholder: ["留空使用内置默认提示词","Leave empty to use the built-in default prompt"], inset: "compact_llm", when: {"all":[["chat.context_compact_enabled","true"],["chat.compact_llm_enabled","true"]]} }],
      ["chat.compact_light_prompt", ["轻量摘要提示词","Light summary prompt"], ["用于自定义轻量压缩时发送给 LLM 的指令；留空时使用内置默认值。","Custom instruction sent to the LLM for light compression. Leave empty to use the built-in default."], { kind: "textarea", placeholder: ["留空使用内置默认提示词","Leave empty to use the built-in default prompt"], inset: "compact_llm", when: {"all":[["chat.context_compact_enabled","true"],["chat.compact_llm_enabled","true"]]} }],
    ] },
    { id: "optionPassthrough", title: ["参数透传","Option passthrough"], fields: [
      ["chat.model_option_policy_mode", ["参数透传策略","Option passthrough policy"], ["控制用户请求 options 是否允许透传到上游。默认仅放行白名单路径。","Controls whether user request options can be passed to upstream providers. By default, only allowlisted paths are passed."]],
      ["chat.model_option_allowed_paths", ["模型参数白名单","Model option allowlist"], ["JSON 对象。default 对所有协议生效，协议项只对对应协议追加放行；路径使用 xxx.xxx。","JSON object. default applies to every protocol, while protocol-specific entries add paths for that protocol only. Paths use xxx.xxx."], { kind: "json", placeholder: "DEFAULT_MODEL_OPTION_ALLOWED_PATHS", when: ["chat.model_option_policy_mode","allowlist"] }],
      ["chat.model_option_denied_paths", ["模型参数黑名单","Model option denylist"], ["JSON 对象。仅黑名单模式生效；系统危险字段即使不写也会被拦截。","JSON object. Used only in denylist mode. System-reserved fields are blocked even when they are not listed."], { kind: "json", placeholder: "DEFAULT_MODEL_OPTION_DENIED_PATHS", when: ["chat.model_option_policy_mode","denylist"] }],
    ] },
  ],
  vision: [
    { id: "vision-main", title: ["图像理解","Image understanding"], fields: [
      ["chat.vision_inspect_enabled", ["启用图像理解","Enable image understanding"], ["允许移动端的拍照建议和拍题定位调用所选模型。","Allow photo suggestions and question localization in the mobile app to use the configured model."]],
      ["chat.vision_inspect_model", ["平台模型","Platform model"], ["选择支持图片输入和文字输出的聊天模型。请求使用模型绑定的上游。","Choose a chat model that accepts images and returns text. Requests use its bound upstreams."]],
    ] },
    { id: "vision-scenarios", title: ["拍照功能","Camera features"], fields: [
      ["chat.vision_suggestions_enabled", ["拍照建议","Photo suggestions"], ["根据照片内容推荐可以提问或处理的事项。","Suggest what to ask or do with a photo."]],
      ["chat.vision_questions_enabled", ["拍题定位","Find questions in photos"], ["定位照片中的题目，让用户选择要解答的一题。","Locate questions in a photo so users can select the one they want."]],
      ["chat.vision_question_bank_enabled", ["移动云盘题库","China Mobile Cloud Drive question bank"], ["允许移动端用户拍题时在移动云盘题库中搜索答案。","Let users search the question bank for answers when photographing questions in the mobile app."]],
    ] },
  ],
  files: [
    { id: "uploadLimits", title: ["上传限制","Upload limits"], fields: [
      ["file.temporary_chat_max_attachments", ["临时会话附件数量上限","Temporary chat attachment limit"], ["用于限制单次临时会话请求的附件总数，包含历史消息中的附件。","Maximum attachments in one temporary chat request, including conversation history."]],
      ["file.allowed_mime_types", ["附件 MIME 白名单","Attachment MIME allowlist"], ["用于限制允许上传的附件 MIME 类型，多个值使用逗号分隔。","Allowed attachment MIME types. Separate multiple values with commas."], { kind: "textarea", placeholder: ["MIME 类型，逗号分隔","MIME types, comma separated"] }],
      ["storage.max_upload_file_bytes", ["默认大小上限","Default size limit"], ["用于设置单个附件的默认大小上限，页面单位为 MB。","Default size limit for a single attachment. The UI uses MB."], { suffix: "MB", placeholder: ["大小上限（MB）","Size limit (MB)"] }],
      ["storage.user_storage_quota_bytes", ["用户存储配额","User storage quota"], ["用于限制每位用户可占用的文件总存储空间，页面单位为 MB；设置为 0 表示不限制。","Maximum total file storage per user. The UI uses MB; set 0 for unlimited."], { suffix: "MB", placeholder: ["0 表示不限制","0 for unlimited"] }],
      ["file.image_max_bytes", ["图像大小上限","Image size limit"], ["单张图像附件的大小上限，页面单位为 MB；留空时使用默认大小上限。","Maximum size of one image attachment, in MB. Leave empty to use the default size limit."], { inset: "upload_limits_override", suffix: "MB", placeholder: ["留空使用默认值","Inherit default"] }],
      ["file.doc_max_bytes", ["文档大小上限","Document size limit"], ["单个文档附件的大小上限，页面单位为 MB；留空时使用默认大小上限。","Maximum size of one document attachment, in MB. Leave empty to use the default size limit."], { inset: "upload_limits_override", suffix: "MB", placeholder: ["留空使用默认值","Inherit default"] }],
      ["file.audio_max_bytes", ["音频大小上限","Audio size limit"], ["单个音频附件的大小上限，页面单位为 MB；留空时使用默认大小上限。","Maximum size of one audio attachment, in MB. Leave empty to use the default size limit."], { inset: "upload_limits_override", suffix: "MB" }],
      ["file.video_max_bytes", ["视频大小上限","Video size limit"], ["单个视频附件的大小上限，页面单位为 MB；留空时使用默认大小上限。","Maximum size of one video attachment, in MB. Leave empty to use the default size limit."], { inset: "upload_limits_override", suffix: "MB" }],
    ] },
    { id: "input-limits", title: ["模型输入预算","Model input budgets"], fields: [
      ["file.input_limits", ["模型输入预算","Model input budgets"], ["预算作用于包含历史消息的完整模型请求。MB = 1,000,000 字节。0 表示不设置额外上限，留空表示继承。实际输入仍需模型支持。","Budgets apply to the complete model request, including conversation history. MB = 1,000,000 bytes. Set 0 for no additional limit; leave empty to inherit. Actual model input support still applies."], { kind: "json" }],
    ] },
    { id: "imageProcessing", title: ["图片处理","Image processing"], fields: [
      ["file.image_max_dimension", ["发送图片最大边长","Maximum image edge for sending"], ["图片超出最长边时等比例缩小。新上传图片只保存处理后的版本，历史图片在发送时处理；0 表示不缩放。","Scales larger images proportionally. New uploads keep only the prepared image; existing images are prepared when sent. Set 0 for no resizing."], { placeholder: ["1024","1024"] }],
      ["file.generated_image_max_bytes", ["生成图片单文件保存上限","Generated image save limit"], ["单张生成图片的保存上限，页面单位为 MB。","Maximum saved size of a single generated image, in MB."], { suffix: "MB" }],
    ] },
    { id: "extraction", title: ["内容提取","Content extraction"], fields: [
      ["extract.engine", ["提取引擎","Extraction engine"], ["用于选择文件内容提取的主链路引擎。","Primary engine used for file content extraction."]],
      ["extract.tika_base_url", ["Tika 服务地址 *","Tika service URL *"], ["用于配置 Apache Tika 服务地址。","Apache Tika service URL."], { inset: "tika", when: ["extract.engine","tika"], placeholder: ["服务地址","Service URL"] }],
      ["extract.docling_base_url", ["Docling 服务地址 *","Docling service URL *"], ["用于配置 Docling 服务地址。","Docling service URL."], { inset: "docling", when: ["extract.engine","docling"], placeholder: ["服务地址","Service URL"] }],
      ["extract.docling_auth_token", ["Docling 鉴权密钥","Docling auth key"], ["用于配置调用 Docling 服务时附带的鉴权密钥。","Auth key sent when calling the Docling service."], { inset: "docling", when: ["extract.engine","docling"], placeholder: ["鉴权密钥（可空）","Auth key (optional)"] }],
      ["extract.docling_timeout_seconds", ["Docling 超时时间","Docling timeout"], ["用于设置单次 Docling 解析请求的最长等待时间，单位为秒。","Maximum wait time for one Docling parsing request, in seconds."], { inset: "docling", when: ["extract.engine","docling"], placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["extract.mineru_source", ["MinerU 服务类型","MinerU service type"], ["用于选择 MinerU 云服务或自部署服务。","Choose MinerU cloud service or a self-hosted service."], { kind: "tabs", inset: "mineru", when: ["extract.engine","mineru"] }],
      ["extract.mineru_base_url", ["MinerU 服务地址 *","MinerU service URL *"], ["用于配置 MinerU 服务地址。","MinerU service URL."], { inset: "mineru", when: ["extract.engine","mineru"], placeholder: ["服务地址","Service URL"] }],
      ["extract.mineru_file_types", ["MinerU 文件类型","MinerU file types"], ["用于选择哪些文件类型交给 MinerU 解析。","Select file categories sent to MinerU."], { kind: "multi-check", inset: "mineru", when: ["extract.engine","mineru"] }],
      ["extract.mineru_auth_token", ["MinerU 鉴权密钥","MinerU auth key"], ["用于配置调用 MinerU 服务时使用的 Token 或 API Key。","Token or API key used when calling MinerU."], { inset: "mineru", when: ["extract.engine","mineru"], placeholder: ["鉴权密钥（可空）","Auth key (optional)"] }],
      ["extract.mineru_timeout_seconds", ["MinerU 超时时间","MinerU timeout"], ["用于设置单次 MinerU 解析请求的最长等待时间，单位为秒。","Maximum wait time for one MinerU parsing request, in seconds."], { inset: "mineru", when: ["extract.engine","mineru"], placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["extract.tika_auth_token", ["Tika 鉴权密钥","Tika auth key"], ["用于配置调用 Tika 服务时附带的鉴权密钥。","Auth key sent when calling the Tika service."], { inset: "tika", when: ["extract.engine","tika"], placeholder: ["鉴权密钥（可空）","Auth key (optional)"] }],
      ["extract.tika_timeout_seconds", ["Tika 超时时间","Tika timeout"], ["用于设置单次 Tika 解析请求的最长等待时间，单位为秒。","Maximum wait time for one Tika parsing request, in seconds."], { inset: "tika", when: ["extract.engine","tika"], placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["extract.image_ocr_enabled", ["图片 OCR","Image OCR"], ["开启后会将图片附件送入 OCR 链路，并生成可用于检索的文本结果。","Send image attachments through OCR and generate text for retrieval."]],
      ["extract.pdf_ocr_fallback_enabled", ["PDF OCR 回退","PDF OCR fallback"], ["开启后会在 PDF 原生文本提取失败或质量较差时启用 OCR 回退识别。","Use OCR fallback when native PDF text extraction fails or has poor quality."]],
      ["extract.ocr_engine", ["OCR 引擎","OCR engine"], ["用于选择图片 OCR 和 PDF OCR 回退共用的识别引擎。","Shared OCR engine for image OCR and PDF OCR fallback."], { when: {"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]} }],
      ["extract.tesseract_ocr_base_url", ["Tesseract OCR 服务地址 *","Tesseract OCR service URL *"], ["用于配置 Tesseract OCR 服务地址。","Tesseract OCR service URL."], { inset: "tesseract_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","tesseract"]]}, placeholder: ["服务地址","Service URL"] }],
      ["extract.tesseract_ocr_auth_token", ["Tesseract OCR 鉴权密钥","Tesseract OCR auth key"], ["用于配置调用 Tesseract OCR 服务时附带的鉴权密钥。","Auth key sent when calling Tesseract OCR."], { inset: "tesseract_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","tesseract"]]}, placeholder: ["鉴权密钥（可空）","Auth key (optional)"] }],
      ["extract.tesseract_ocr_timeout_seconds", ["Tesseract OCR 超时时间","Tesseract OCR timeout"], ["用于设置单次 Tesseract OCR 请求的最长等待时间，单位为秒。","Maximum wait time for one Tesseract OCR request, in seconds."], { inset: "tesseract_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","tesseract"]]}, placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["extract.rapidocr_base_url", ["Rapid OCR 服务地址 *","Rapid OCR service URL *"], ["用于配置 Rapid OCR 服务地址。","Rapid OCR service URL."], { inset: "rapidocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","rapidocr"]]}, placeholder: ["服务地址","Service URL"] }],
      ["extract.rapidocr_auth_token", ["Rapid OCR 鉴权密钥","Rapid OCR auth key"], ["用于配置调用 Rapid OCR 服务时附带的鉴权密钥。","Auth key sent when calling Rapid OCR."], { inset: "rapidocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","rapidocr"]]}, placeholder: ["鉴权密钥（可空）","Auth key (optional)"] }],
      ["extract.rapidocr_timeout_seconds", ["Rapid OCR 超时时间","Rapid OCR timeout"], ["用于设置单次 Rapid OCR 请求的最长等待时间，单位为秒。","Maximum wait time for one Rapid OCR request, in seconds."], { inset: "rapidocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","rapidocr"]]}, placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["extract.paddle_ocr_base_url", ["Paddle OCR 服务地址 *","Paddle OCR service URL *"], ["用于配置 Paddle OCR 服务地址。","Paddle OCR service URL."], { inset: "paddle_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","paddle"]]}, placeholder: ["服务地址","Service URL"] }],
      ["extract.paddle_ocr_auth_token", ["Paddle OCR 鉴权密钥","Paddle OCR auth key"], ["用于配置调用 Paddle OCR 服务时附带的鉴权密钥。","Auth key sent when calling Paddle OCR."], { inset: "paddle_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","paddle"]]}, placeholder: ["鉴权密钥（可空）","Auth key (optional)"] }],
      ["extract.paddle_ocr_timeout_seconds", ["Paddle OCR 超时时间","Paddle OCR timeout"], ["用于设置单次 Paddle OCR 请求的最长等待时间，单位为秒。","Maximum wait time for one Paddle OCR request, in seconds."], { inset: "paddle_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","paddle"]]}, placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["extract.tencent_ocr_secret_id", ["腾讯云 SecretId *","Tencent Cloud SecretId *"], ["用于配置调用腾讯云 OCR API 所需的 SecretId。","SecretId required for Tencent Cloud OCR API."], { inset: "tencent_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","tencent"]]}, placeholder: ["SecretId","SecretId"] }],
      ["extract.tencent_ocr_secret_key", ["腾讯云 SecretKey *","Tencent Cloud SecretKey *"], ["用于配置调用腾讯云 OCR API 所需的 SecretKey。","SecretKey required for Tencent Cloud OCR API."], { inset: "tencent_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","tencent"]]}, placeholder: ["SecretKey","SecretKey"] }],
      ["extract.tencent_ocr_region", ["腾讯云地域","Tencent Cloud region"], ["用于配置腾讯云 OCR API 的请求地域。","Request region for Tencent Cloud OCR API."], { inset: "tencent_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","tencent"]]}, placeholder: ["地域","Region"] }],
      ["extract.tencent_ocr_endpoint", ["腾讯云接入点","Tencent Cloud endpoint"], ["用于配置腾讯云 OCR API 的接入点地址。","Endpoint for Tencent Cloud OCR API."], { inset: "tencent_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","tencent"]]}, placeholder: ["接入点","Endpoint"] }],
      ["extract.tencent_ocr_timeout_seconds", ["腾讯云 OCR 超时时间","Tencent Cloud OCR timeout"], ["用于设置单次腾讯云 OCR 请求的最长等待时间，单位为秒。","Maximum wait time for one Tencent Cloud OCR request, in seconds."], { inset: "tencent_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","tencent"]]}, placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["extract.aliyun_ocr_access_key_id", ["阿里云 AccessKey ID *","Alibaba Cloud AccessKey ID *"], ["用于配置调用阿里云 OCR API 所需的 AccessKey ID。","AccessKey ID required for Alibaba Cloud OCR API."], { inset: "aliyun_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","aliyun"]]}, placeholder: ["AccessKey ID","AccessKey ID"] }],
      ["extract.aliyun_ocr_access_key_secret", ["阿里云 AccessKey Secret *","Alibaba Cloud AccessKey Secret *"], ["用于配置调用阿里云 OCR API 所需的 AccessKey Secret。","AccessKey Secret required for Alibaba Cloud OCR API."], { inset: "aliyun_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","aliyun"]]}, placeholder: ["AccessKey Secret","AccessKey Secret"] }],
      ["extract.aliyun_ocr_region", ["阿里云地域","Alibaba Cloud region"], ["用于配置阿里云 OCR API 的请求地域。","Request region for Alibaba Cloud OCR API."], { inset: "aliyun_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","aliyun"]]}, placeholder: ["地域","Region"] }],
      ["extract.aliyun_ocr_endpoint", ["阿里云接入点","Alibaba Cloud endpoint"], ["用于配置阿里云 OCR API 的接入点地址。","Endpoint for Alibaba Cloud OCR API."], { inset: "aliyun_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","aliyun"]]}, placeholder: ["接入点","Endpoint"] }],
      ["extract.aliyun_ocr_timeout_seconds", ["阿里云 OCR 超时时间","Alibaba Cloud OCR timeout"], ["用于设置单次阿里云 OCR 请求的最长等待时间，单位为秒。","Maximum wait time for one Alibaba Cloud OCR request, in seconds."], { inset: "aliyun_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","aliyun"]]}, placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["extract.mistral_ocr_base_url", ["Mistral OCR 服务地址 *","Mistral OCR service URL *"], ["用于配置 Mistral OCR 接入地址，默认值为 https://api.mistral.ai/v1/ocr。","Mistral OCR endpoint. Defaults to https://api.mistral.ai/v1/ocr."], { inset: "mistral_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","mistral"]]}, placeholder: ["https://api.mistral.ai/v1/ocr","https://api.mistral.ai/v1/ocr"] }],
      ["extract.mistral_ocr_auth_token", ["Mistral OCR API Key *","Mistral OCR API key *"], ["用于配置调用 Mistral OCR 时使用的 API Key。","API key used when calling Mistral OCR."], { inset: "mistral_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","mistral"]]}, placeholder: ["API Key","API Key"] }],
      ["extract.mistral_ocr_model", ["Mistral OCR 请求模型 *","Mistral OCR model *"], ["用于指定执行 Mistral OCR 的模型名称。","Mistral OCR model used for extraction."], { inset: "mistral_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","mistral"]]}, placeholder: ["mistral-ocr-latest","mistral-ocr-latest"] }],
      ["extract.mistral_ocr_timeout_seconds", ["Mistral OCR 超时时间","Mistral OCR timeout"], ["用于设置单次 Mistral OCR 请求的最长等待时间，单位为秒。","Maximum wait time for one Mistral OCR request, in seconds."], { inset: "mistral_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","mistral"]]}, placeholder: ["60","60"] }],
      ["extract.llm_ocr_base_url", ["LLM OCR 服务地址 *","LLM OCR service URL *"], ["用于配置 OpenAI 兼容视觉模型服务地址。","OpenAI-compatible vision model service URL."], { inset: "llm_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","llm"]]}, placeholder: ["服务地址","Service URL"] }],
      ["extract.llm_ocr_auth_token", ["LLM OCR 鉴权密钥","LLM OCR auth key"], ["用于配置调用 LLM OCR 服务时使用的 API Key。","API key used when calling the LLM OCR service."], { inset: "llm_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","llm"]]}, placeholder: ["API Key（可空）","API Key (optional)"] }],
      ["extract.llm_ocr_model", ["LLM OCR 请求模型 *","LLM OCR model *"], ["用于指定执行 OCR 的视觉模型名称。","Vision model name used for OCR."], { inset: "llm_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","llm"]]}, placeholder: ["模型名称","Model name"] }],
      ["extract.llm_ocr_timeout_seconds", ["LLM OCR 超时时间","LLM OCR timeout"], ["用于设置单次 LLM OCR 请求的最长等待时间，单位为秒。","Maximum wait time for one LLM OCR request, in seconds."], { inset: "llm_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","llm"]]}, placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["extract.llm_ocr_prompt", ["LLM OCR 提示词","LLM OCR prompt"], ["用于配置发送给视觉模型的 OCR 指令。","OCR instruction sent to the vision model."], { kind: "textarea", inset: "llm_ocr", when: {"all":[{"any":[["extract.image_ocr_enabled","true"],["extract.pdf_ocr_fallback_enabled","true"]]},["extract.ocr_engine","llm"]]}, placeholder: ["提示词（可空）","Prompt (optional)"] }],
    ] },
    { id: "fullContext", title: ["全文注入","Full-text injection"], fields: [
      ["file.full_context_limit_enabled", ["全文注入限制","Full-text injection limits"], ["限制单个文件提取文字的大小和 Token 数；模型的总上下文限制仍然生效。","Limit extracted text size and tokens per file. The model's total context limit still applies."]],
      ["file.file_full_context_max_bytes", ["全文大小上限","Full-text size limit"], ["用于限制单个文件全文注入时的提取文本大小，页面单位为 MB；留空或填 0 表示不限制大小。","Maximum extracted text size for full-text injection of one file, in MB. Leave empty or use 0 for no size limit."], { when: ["file.full_context_limit_enabled","true"], suffix: "MB", placeholder: ["大小上限（MB）；留空或 0 表示不限制","Size limit (MB); empty or 0 means unlimited"] }],
      ["file.full_context_max_tokens", ["全文 Token 上限","Full-text token limit"], ["用于限制单个文件全文注入时的 Token 数量；留空或填 0 表示不限制 Token 数量。","Maximum token count for full-text injection of one file. Leave empty or use 0 for no token limit."], { when: ["file.full_context_limit_enabled","true"], placeholder: ["留空或 0 表示不限制","Empty or 0 means unlimited"] }],
    ] },
    { id: "embedding", title: ["向量化检索","Vector retrieval"], fields: [
      ["file.embedding_enabled", ["启用 Embedding","Enable Embedding"], ["开启后启用文件向量化和向量检索能力；关闭后相关链路将停用。","Enable file vectorization and vector retrieval. Related pipelines are disabled when this is off."]],
      ["file.embedding_host", ["Embedding 服务地址 *","Embedding service URL *"], ["Embedding 服务的基础地址，例如 https://api.openai.com/v1 或 https://generativelanguage.googleapis.com/v1beta。","Base URL of the Embedding service, for example https://api.openai.com/v1 or https://generativelanguage.googleapis.com/v1beta."], { inset: "embedding_service", when: ["file.embedding_enabled","true"], placeholder: ["服务地址","Service URL"] }],
      ["file.embedding_protocol", ["请求协议","Request protocol"], ["Embedding 服务的接口格式。Gemini、Voyage、Jina 协议支持图片输入，图片将直接向量化而不依赖 OCR 文本。","Wire format of the Embedding service. Gemini, Voyage, and Jina accept image inputs, so images are vectorized directly instead of through OCR text."], { inset: "embedding_service", when: ["file.embedding_enabled","true"] }],
      ["file.embedding_key", ["Embedding 鉴权密钥","Embedding auth key"], ["用于配置调用 Embedding 服务时使用的鉴权密钥。","Auth key used when calling the Embedding service."], { inset: "embedding_service", when: ["file.embedding_enabled","true"], placeholder: ["鉴权密钥","Auth key"] }],
      ["file.rag_model", ["Embedding 模型 *","Embedding model *"], ["用于指定向量化所使用的模型名称。","Model name used for vectorization."], { inset: "embedding_service", when: ["file.embedding_enabled","true"], placeholder: ["模型名称","Model name"] }],
      ["file.embedding_timeout_seconds", ["Embedding 超时","Embedding timeout"], ["用于设置单次 Embedding API 请求的最长等待时间，单位为秒。","Maximum wait time for one Embedding API request, in seconds."], { inset: "embedding_service", when: ["file.embedding_enabled","true"], placeholder: ["超时时间（秒）","Timeout (seconds)"] }],
      ["file.embedding_output_dimensions", ["向量维度","Vector dimensions"], ["用于指定写库和检索统一使用的向量维度。","Vector dimensions used consistently for storage and retrieval."], { when: ["file.embedding_enabled","true"], placeholder: ["向量维度","Vector dimensions"] }],
      ["file.embedding_dimensions_policy", ["维度参数策略","Dimensions request policy"], ["用于指定请求是否携带 `dimensions` 参数，部分服务不接受该参数。","Whether to include the `dimensions` parameter in requests. Some services reject it."], { when: ["file.embedding_enabled","true"] }],
      ["file.embedding_normalize", ["归一化向量","Normalize vectors"], ["开启后会对向量执行归一化处理。","Normalize vectors before storage and retrieval."], { when: ["file.embedding_enabled","true"] }],
      ["file.embed_trigger_on_upload", ["自动向量化","Auto-vectorize"], ["文件上传完成后立即异步触发 Embedding。","Trigger Embedding asynchronously after file upload completes."], { when: ["file.embedding_enabled","true"] }],
      ["file.embed_batch_size", ["批次大小","Batch size"], ["用于设置单次 Embedding API 请求携带的文本数量。","Number of text chunks sent in one Embedding API request."], { when: ["file.embedding_enabled","true"], placeholder: ["批次大小","Batch size"] }],
      ["file.embed_chunk_size_tokens", ["分片大小","Chunk size"], ["用于设置文档向量化时的分片大小，按 Token 估算。","Document vectorization chunk size, estimated by tokens."], { when: ["file.embedding_enabled","true"], placeholder: ["分片大小（Token）","Chunk size (tokens)"] }],
      ["file.embed_chunk_overlap_tokens", ["分片重叠","Chunk overlap"], ["用于设置相邻分片之间的 Token 重叠量。","Token overlap between adjacent chunks."], { when: ["file.embedding_enabled","true"], placeholder: ["分片重叠（Token）","Chunk overlap (tokens)"] }],
    ] },
    { id: "semantic", title: ["语义增强","Semantic enhancement"], fields: [
      ["chat.message_embedding_enabled", ["消息向量化","Message embedding"], ["开启后会在每轮对话完成后异步生成消息向量，依赖可用的 Embedding 服务。","Generate message vectors asynchronously after each conversation turn. Requires an available Embedding service."]],
      ["chat.semantic_context_enabled", ["语义上下文召回","Semantic context recall"], ["开启后会在发送消息时自动召回历史相关片段并注入上下文，依赖消息向量数据可用。","Recall historically relevant snippets and inject them into context before sending a message."]],
    ] },
    { id: "rag", title: ["RAG","RAG"], fields: [
      ["chat.rag_enabled", ["RAG 开关","RAG"], ["开启后允许文件进入检索增强链路，依赖可用的 Embedding 服务。","Allow files to enter the retrieval-augmented pipeline. Requires an available Embedding service."]],
      ["file.rag_top_k", ["召回片段数","Retrieved chunks"], ["用于设置 RAG 最终返回并参与注入的片段数量。","Number of RAG chunks returned and injected."], { when: {"all":[{"all":[["file.embedding_enabled","true"],["file.embedding_host"],["file.rag_model"]]},["chat.rag_enabled","true"]]}, placeholder: ["返回片段数","Chunk count"] }],
      ["chat.rag_min_similarity", ["相似度阈值","Similarity threshold"], ["用于设置片段注入的最低相似度阈值。","Minimum similarity threshold for injecting retrieved chunks."], { when: {"all":[{"all":[["file.embedding_enabled","true"],["file.embedding_host"],["file.rag_model"]]},["chat.rag_enabled","true"]]}, placeholder: ["相似度阈值","Similarity threshold"] }],
      ["chat.rag_token_budget", ["注入 Token 预算","Injected token budget"], ["用于限制检索片段注入上下文时可占用的 Token 预算。","Token budget available for injecting retrieved chunks into context."], { when: {"all":[{"all":[["file.embedding_enabled","true"],["file.embedding_host"],["file.rag_model"]]},["chat.rag_enabled","true"]]}, placeholder: ["Token 预算","Token budget"] }],
      ["chat.rag_fetch_multiplier", ["抓取倍数","Fetch multiplier"], ["用于设置候选抓取倍率，系统会先抓取更多候选结果，再执行二次筛选。","Multiplier for candidate retrieval. The system fetches extra candidates before reranking and filtering."], { when: {"all":[{"all":[["file.embedding_enabled","true"],["file.embedding_host"],["file.rag_model"]]},["chat.rag_enabled","true"]]}, placeholder: ["抓取倍数","Fetch multiplier"] }],
      ["chat.rag_wait_ready_ms", ["就绪等待时长","Ready wait"], ["用于设置发送请求时等待向量化结果就绪的最长时间，单位为毫秒。","Maximum time to wait for vectorization before sending a request, in milliseconds."], { when: {"all":[{"all":[["file.embedding_enabled","true"],["file.embedding_host"],["file.rag_model"]]},["chat.rag_enabled","true"]]}, placeholder: ["等待时长（毫秒）","Wait time (ms)"] }],
      ["chat.rag_query_history_turns", ["历史拼接轮次","Query history turns"], ["用于设置生成检索查询时可额外带入的最近用户轮次数量。","Recent user turns included when generating the retrieval query."], { when: {"all":[{"all":[["file.embedding_enabled","true"],["file.embedding_host"],["file.rag_model"]]},["chat.rag_enabled","true"]]}, placeholder: ["历史轮次","History turns"] }],
      ["chat.rag_retrieval_cache_ttl_seconds", ["检索缓存时长","Retrieval cache TTL"], ["用于设置 RAG 检索结果缓存时长，单位为秒。","RAG retrieval result cache duration, in seconds."], { when: {"all":[{"all":[["file.embedding_enabled","true"],["file.embedding_host"],["file.rag_model"]]},["chat.rag_enabled","true"]]}, placeholder: ["缓存时长（秒）","Cache duration (seconds)"] }],
      ["chat.rag_hybrid_enabled", ["混合检索（BM25+向量）","Hybrid retrieval (BM25 + vector)"], ["开启后会并行执行向量检索和全文检索，并使用 RRF 合并结果。","Run vector retrieval and full-text retrieval in parallel, then merge results with RRF."], { when: {"all":[{"all":[["file.embedding_enabled","true"],["file.embedding_host"],["file.rag_model"]]},["chat.rag_enabled","true"]]} }],
    ] },
  ],
  speech: [
    { id: "speech-input", title: ["语音输入","Voice input"], fields: [
      ["speech.input_provider", ["语音输入渠道","Voice input provider"], ["全站统一使用此渠道。","Used by everyone on this site."]],
      ["speech.deepseek_asr_credentials_source", ["连接配置","Connection"], ["可复用 DeepSeek 朗读的服务地址和 API Key。","Reuse the service URL and API Key from DeepSeek read aloud."], { inset: "asr", when: ["speech.input_provider","deepseek"] }],
      ["speech.deepseek_asr_base_url", ["服务地址","Service URL"], ["默认使用 DeepSeek 官方地址。","Uses the official DeepSeek endpoint by default."], { inset: "asr", when: {"all":[["speech.input_provider","deepseek"],["speech.deepseek_asr_credentials_source","own"]]} }],
      ["speech.deepseek_asr_api_key", ["API Key","API Key"], ["留空保留已保存的密钥。","Leave blank to keep the saved key."], { inset: "asr", when: {"all":[["speech.input_provider","deepseek"],["speech.deepseek_asr_credentials_source","own"]]} }],
      ["speech.max_recording_seconds", ["单次录音上限","Recording limit"], ["10–1800 秒，达到上限后自动结束。所选渠道的时长限制同时生效。","10–1800 seconds. Recording stops at the limit; the selected provider's limit also applies."], { suffix: ["秒","s"] }],
      ["speech.max_concurrent_per_user", ["每用户并发上限","Concurrent requests per user"], ["每位用户同时进行的语音请求数，范围 1–8。","Simultaneous speech requests per user, from 1 to 8."]],
    ] },
    { id: "speech-output", title: ["朗读回复","Read aloud"], fields: [
      ["speech.deepseek_tts_enabled", ["启用朗读","Enable read aloud"]],
      ["speech.tts_provider", ["朗读渠道","Read aloud provider"], undefined, { when: ["speech.deepseek_tts_enabled","true"] }],
      ["speech.deepseek_tts_model", ["默认模型","Default model"], ["留空时由兼容网关选择模型。","Leave blank to let the compatible gateway select the model."], { inset: "tts", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","deepseek"]]} }],
      ["speech.deepseek_tts_credentials_source", ["连接配置","Connection"], undefined, { inset: "tts", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","deepseek"]]} }],
      ["speech.deepseek_tts_base_url", ["服务地址","Service URL"], undefined, { inset: "tts", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","deepseek"],["speech.deepseek_tts_credentials_source","own"]]} }],
      ["speech.deepseek_tts_api_key", ["API Key","API Key"], undefined, { inset: "tts", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","deepseek"],["speech.deepseek_tts_credentials_source","own"]]} }],
      ["speech.deepseek_tts_voice", ["默认音色","Default voice"], undefined, { inset: "tts", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","deepseek"]]} }],
      ["speech.mimo_model", ["默认模型","Default model"], ["音色设计可用 mimo-v2.5-tts-voicedesign。","Use mimo-v2.5-tts-voicedesign for voice design."], { inset: "mimo", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","mimo"]]}, placeholder: "mimo-v2.5-tts" }],
      ["speech.mimo_base_url", ["服务地址","Service URL"], undefined, { inset: "mimo", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","mimo"]]} }],
      ["speech.mimo_api_key", ["API Key","API Key"], undefined, { inset: "mimo", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","mimo"]]} }],
      ["speech.mimo_voice", ["默认音色","Default voice"], undefined, { inset: "mimo", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","mimo"],{"not":["speech.mimo_model","mimo-v2.5-tts-voicedesign"]}]} }],
      ["speech.mimo_speed", ["默认语速","Default speed"], undefined, { inset: "mimo", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","mimo"]]} }],
      ["speech.mimo_style", ["默认朗读风格","Default reading style"], ["最多 500 个字符。清空后不附加风格指令。","Up to 500 characters. Clear the field to omit style instructions."], { kind: "textarea", inset: "mimo", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","mimo"]]} }],
      ["speech.fish_audio_model", ["默认模型","Default model"], undefined, { inset: "fish-audio", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","fish-audio"]]}, placeholder: "s3-pro-free" }],
      ["speech.fish_audio_base_url", ["服务地址","Service URL"], undefined, { inset: "fish-audio", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","fish-audio"]]} }],
      ["speech.fish_audio_api_key", ["API Key","API Key"], undefined, { inset: "fish-audio", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","fish-audio"]]} }],
      ["speech.fish_audio_voice", ["默认音色","Default voice"], undefined, { inset: "fish-audio", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","fish-audio"]]}, placeholder: "default" }],
      ["speech.fish_audio_speed", ["默认语速","Default speed"], undefined, { inset: "fish-audio", when: {"all":[["speech.deepseek_tts_enabled","true"],["speech.tts_provider","fish-audio"]]} }],
    ] },
    { id: "speech-pricing", title: ["计费","Billing"], fields: [
      ["speech.charge_asr", ["语音输入收费","Charge for voice input"], ["默认免费。开启后按配置费率扣费。","Free by default. Enable to charge users at the configured rate."], { when: {"not":["speech.input_provider","browser"]} }],
      ["speech.asr_cny_per_hour", ["语音输入费率","Voice input rate"], ["元/小时，实际音频时长按整秒向上取整。","CNY per hour of audio, rounded up to whole seconds."], { when: {"all":[{"not":["speech.input_provider","browser"]},["speech.charge_asr","true"]]} }],
      ["speech.charge_tts", ["朗读收费","Charge for read aloud"], ["默认免费。开启后按配置费率扣费。","Free by default. Enable to charge users at the configured rate."]],
      ["speech.tts_cny_per_10000_characters", ["朗读费率","Read aloud rate"], ["元/万计费字符，汉字按 2 个字符计算。","CNY per 10,000 billable characters. Chinese characters count as 2."], { when: ["speech.charge_tts","true"] }],
    ] },
  ],
  tools: [
    { id: "mcp", title: ["MCP 工具","MCP tools"], fields: [
      ["mcp.mcp_enable", ["启用 MCP 工具","Enable MCP tools"], ["允许用户在对话中选择已启用的 MCP 工具。","Allow users to select enabled MCP tools in conversations."]],
      ["mcp.mcp_max_selected_tools_per_message", ["单消息可选工具数量","Selectable tools per message"], ["单次消息最多可选择的 MCP 工具数量。默认 32，最大 128。","Maximum MCP tools a user can select for one message. Default 32, maximum 128."], { when: ["mcp.mcp_enable","true"], placeholder: "32" }],
      ["mcp.mcp_max_llm_calls_per_run", ["最大 LLM 请求次数","Max LLM requests"], ["单次消息内允许的 LLM 请求总数，包含首次请求和最终总结。默认 5，最小 2。","Total LLM requests allowed in one message, including the first request and final summary. Default 5, minimum 2."], { when: ["mcp.mcp_enable","true"], placeholder: "5" }],
      ["mcp.mcp_max_tool_calls_per_run", ["最大 MCP Tool 调用次数","Max MCP tool calls"], ["单次消息内允许的 MCP Tool Call 总数，失败调用计入次数。默认 8。","Total MCP tool calls allowed in one message. Failed calls count toward the limit. Default 8."], { when: ["mcp.mcp_enable","true"], placeholder: "8" }],
      ["mcp.mcp_max_concurrent_calls", ["MCP Tool 并发上限","MCP tool concurrency"], ["单个服务实例同时执行的 MCP Tool Call 上限。默认 8。","Maximum concurrent MCP tool calls per service instance. Default 8."], { when: ["mcp.mcp_enable","true"], placeholder: "8" }],
      ["mcp.mcp_tool_timeout_seconds", ["MCP Tool 调用超时","MCP tool timeout"], ["单次 MCP Tool Call 的最长等待时间，单位秒。默认 10。","Maximum wait time for one MCP tool call, in seconds. Default 10."], { when: ["mcp.mcp_enable","true"], placeholder: "10" }],
      ["mcp.mcp_tool_retry_count", ["MCP Tool 重试次数","MCP tool retries"], ["MCP Tool Call 失败后的重试次数。默认 0。","Retry count after an MCP tool call fails. Default 0."], { when: ["mcp.mcp_enable","true"], placeholder: "0" }],
      ["mcp.mcp_tool_prompt", ["MCP Tool 调用提示词","MCP tool prompt"], ["控制模型何时以及如何调用 MCP 工具。留空使用内置默认提示词。","Controls when and how the model calls MCP tools. Leave empty to use the built-in default prompt."], { kind: "textarea", when: ["mcp.mcp_enable","true"], placeholder: ["留空使用内置默认提示词","Leave empty to use the built-in default prompt"] }],
    ] },
    { id: "mcp-image", title: ["图片附件处理","Image attachment processing"], fields: [
      ["file.image_attachment_processor_max_bytes", ["图片总大小上限","Total image size limit"], ["单条消息中发送至 MCP 工具的图片总大小上限，页面单位为 MB。","Maximum total image size sent to the tool for one message, in MB."], { when: ["mcp.mcp_enable","true"], suffix: "MB", zeroLabel: ["不限制","Unlimited"] }],
      ["file.image_attachment_analysis_max_chars", ["单图返回文字上限","Returned text per image"], ["每张图片对应的工具返回文字上限，单位为字符；超出部分不发送给模型。","Maximum characters from each image's tool result passed to the model; excess text is omitted."], { when: ["mcp.mcp_enable","true"], zeroLabel: ["不限制","Unlimited"] }],
      ["file.image_attachment_analysis_total_max_chars", ["返回文字总上限","Total returned text limit"], ["单条消息中全部图片的工具返回文字上限，单位为字符；超出部分不发送给模型。","Maximum characters from all image tool results for one message passed to the model; excess text is omitted."], { when: ["mcp.mcp_enable","true"], zeroLabel: ["不限制","Unlimited"] }],
    ] },
  ],
  upstreams: [
    { id: "upstream-circuit", title: ["渠道熔断策略","Channel circuit breaker"], fields: [
      ["circuit.channel_failure_threshold", ["熔断触发次数","Failures before opening"]],
      ["circuit.channel_failure_window_seconds", ["失败计数窗口","Failure counting window"], undefined, { suffix: ["秒","s"] }],
      ["circuit.channel_circuit_open_seconds", ["熔断持续时间","Circuit open duration"], undefined, { suffix: ["秒","s"] }],
    ] },
  ],
  "knowledge-bases": [
    { id: "knowledge-base", title: ["知识库","Knowledge bases"], fields: [
      ["knowledgebase.enabled", ["启用知识库","Enable knowledge bases"], ["关闭后将隐藏用户侧的知识库入口并拒绝相关请求，重新开启后配置与数据保持不变。","When disabled, user-facing knowledge base entries are hidden and requests are rejected. Existing data and bindings are preserved."]],
    ] },
  ],
  "user-keys": [
    { id: "byok", title: ["BYOK","BYOK"], fields: [
      ["personal_provider.enabled", ["允许接入","Allow connections"], ["用户可使用自己的 API Key 接入模型服务，费用由服务商直接结算。关闭后立即停用全部用户服务商。","Users can connect providers with their own API keys, billed by the provider. Turning this off disables every user provider immediately."]],
      ["personal_provider.max_per_user", ["服务商上限","Provider limit"], ["每位用户可添加的服务商数量，范围 1–50。","Providers each user can add, from 1 to 50."], { when: ["personal_provider.enabled","true"], inset: "byok-policy" }],
      ["personal_provider.blocked_hosts", ["域名黑名单","Blocked domains"], ["每行一个，精确匹配域名；*.example.com 匹配其所有子域名。对已有服务商立即生效。","One per line, matched exactly; *.example.com matches all of its subdomains. Applies to existing providers immediately."], { kind: "textarea", when: ["personal_provider.enabled","true"], inset: "byok-policy", placeholder: "example.com\n*.relay.example.org" }],
    ] },
  ],
  about: [
    { id: "desktop-download", title: ["桌面端下载","Desktop download"], fields: [
      ["desktop.download_enabled", ["下载入口","Download link"], ["在用户菜单中显示「下载桌面端」。","Show “Download desktop app” in the user menu."]],
      ["desktop.download_url", ["下载地址","Download URL"], ["点击入口后打开的页面。","The page opened from the menu."], { when: ["desktop.download_enabled","true"] }],
    ] },
  ],
};

export type SettingItem = {
  key: string;
  value: string;
  defaultValue?: string;
  valueType: string;
  description: string;
  sensitive: boolean;
  configured: boolean;
};
export type SettingsGrouped = Record<string, SettingItem[]>;
export type ConfigField = SettingItem & SettingsFieldCopy & { namespace: string; id: string; label: Localized; detail?: Localized };

export function getConfigGroups(section: string) {
  return Object.hasOwn(groups, section) ? groups[section] : undefined;
}

export function getConfigNamespaces(section: string) {
  return [...new Set((getConfigGroups(section) ?? []).flatMap((group) => group.fields.map(([id]) => id.split('.')[0])))];
}

export function resolveConfigGroups(section: string, settings: SettingsGrouped) {
  const byID = new Map<string, SettingItem & { namespace: string }>(Object.entries(settings).flatMap(([namespace, items]) => items.map((item) =>
    [`${namespace}.${item.key}`, { ...item, namespace }] as const)));
  return (getConfigGroups(section) ?? []).flatMap(({ id, title, fields }) => {
    const resolved = fields.flatMap(([fieldID, label, detail, options]) => {
      const setting = byID.get(fieldID);
      return setting ? [{ ...setting, ...options, id: fieldID, label, detail } satisfies ConfigField] : [];
    });
    return resolved.length ? [{ id, title, fields: resolved }] : [];
  });
}

export function configConditionMatches(rule: ConfigCondition, value: (field: string) => string): boolean {
  if ('all' in rule) return rule.all.every((clause) => configConditionMatches(clause, value));
  if ('any' in rule) return rule.any.some((clause) => configConditionMatches(clause, value));
  if ('not' in rule) return !configConditionMatches(rule.not, value);
  const [id, equals] = rule;
  const current = value(id);
  return equals === undefined ? Boolean(current.trim()) : current === equals;
}

type Choice = readonly [value: string, ...label: Localized];
const sources: Choice[] = [['external', '外部服务', 'External service'], ['managed', '平台管理', 'Managed by platform']];
const speeds: Choice[] = [['slow', '较慢', 'Slower'], ['normal', '标准', 'Standard'], ['fast', '较快', 'Faster']];
const fishSpeeds: Choice[] = [['x-slow', '超慢 🐢', 'Slowest 🐢'], ...speeds, ['x-fast', '超快 ⚡', 'Fastest ⚡']];
export const selectChoices: Record<string, readonly Choice[]> = {
  'billing.mode': [['self', '自用', 'Self-hosted'], ['period', '周期计费', 'Recurring'], ['usage', '按量计费', 'Usage-based']],
  'billing.display_currency': [['USD', '美元（USD）', 'US dollars (USD)'], ['CNY', '人民币（CNY）', 'Chinese yuan (CNY)']],
  'chat.model_option_policy_mode': [['allowlist', '仅允许指定参数', 'Allow listed options'], ['denylist', '屏蔽指定参数', 'Block listed options'], ['disabled', '禁止透传', 'Disable forwarding']],
  'extract.engine': [['builtin', '内置提取', 'Built-in'], ['tika', 'Apache Tika', 'Apache Tika'], ['docling', 'Docling', 'Docling'], ['mineru', 'MinerU', 'MinerU']],
  'extract.ocr_engine': [['rapidocr', 'RapidOCR', 'RapidOCR'], ['tesseract', 'Tesseract', 'Tesseract'], ['paddle', 'PaddleOCR', 'PaddleOCR'], ['tencent', '腾讯云 OCR', 'Tencent Cloud OCR'], ['aliyun', '阿里云 OCR', 'Alibaba Cloud OCR'], ['mistral', 'Mistral OCR', 'Mistral OCR'], ['llm', '视觉模型 OCR', 'Vision model OCR']],
  'extract.tika_source': sources,
  'extract.rapidocr_source': sources,
  'extract.mineru_source': [['cloud', 'MinerU 云服务', 'MinerU Cloud'], ['self_hosted', '自托管服务', 'Self-hosted service']],
  'file.embedding_protocol': [['openai', 'OpenAI 兼容', 'OpenAI-compatible'], ['gemini', 'Gemini', 'Gemini'], ['voyage', 'Voyage AI', 'Voyage AI'], ['jina', 'Jina AI', 'Jina AI']],
  'file.embedding_dimensions_policy': [['send', '传递维度参数', 'Send dimensions'], ['omit', '省略参数，校验返回维度', 'Omit the parameter and verify output']],
  'speech.input_provider': [['browser', '系统语音识别', 'System speech recognition'], ['doubao-ime', '豆包输入法', 'Doubao input method'], ['wetype', '微信输入法', 'WeType input method'], ['deepseek', 'DeepSeek', 'DeepSeek']],
  'speech.tts_provider': [['deepseek', 'DeepSeek', 'DeepSeek'], ['mimo', 'MiMo', 'MiMo'], ['fish-audio', 'Fish Audio', 'Fish Audio']],
  'speech.deepseek_asr_credentials_source': [['own', '使用独立凭据', 'Use separate credentials'], ['tts', '复用朗读凭据', 'Reuse synthesis credentials']],
  'speech.deepseek_tts_credentials_source': [['own', '使用独立凭据', 'Use separate credentials'], ['asr', '复用语音识别凭据', 'Reuse recognition credentials']],
  'speech.deepseek_tts_voice': [['stella', '海星', 'Stella'], ['tide', '暗潮', 'Tide']],
  'speech.mimo_voice': [['冰糖', '冰糖', 'Bingtang'], ['茉莉', '茉莉', 'Moli'], ['苏打', '苏打', 'Soda'], ['白桦', '白桦', 'Baihua'], ...['Mia', 'Chloe', 'Milo', 'Dean'].map((name): Choice => [name, name, name])],
  'speech.mimo_speed': speeds,
  'speech.fish_audio_speed': fishSpeeds,
};

export const multiChoices: Record<string, { options: readonly Choice[]; empty: string }> = {
  'billing.payment_providers': { options: [['stripe', 'Stripe', 'Stripe'], ['epay', '易支付', 'EPay']], empty: 'disabled' },
  'extract.mineru_file_types': { options: [['pdf', 'PDF', 'PDF'], ['word', 'Word', 'Word'], ['presentation', '演示文稿', 'Presentations'], ['excel', 'Excel', 'Excel']], empty: '' },
};

export const modelDefaults: Record<string, Choice> = {
  'chat.vision_inspect_model': ['', '未选择模型', 'No model selected'],
  'chat.conversation_default_model': ['', '系统推荐', 'System recommendation'],
  'chat.conversation_task_model': ['follow', '跟随当前会话', 'Follow the current conversation'],
  'chat.compact_task_model': ['follow', '跟随当前会话', 'Follow the current conversation'],
};

export function isAvailableChatModel(model: ModelResponse, vision: boolean) {
  if (model.status !== 'active' || !(model.activeSourceCount > 0) || !model.platformModelName?.trim()) return false;
  if (!jsonList(model.kindsJSON).some((kind) => typeof kind === 'string' && kind.trim().toLowerCase() === 'chat')) return false;
  if (!vision) return true;
  const inputs = model.inputModalities ?? jsonListProperty(model.capabilitiesJSON, 'inputModalities');
  const outputs = model.outputModalities ?? [];
  return inputs.includes('image') && (!outputs.length || outputs.includes('text'));
}

function jsonList(value?: string): unknown[] {
  try {
    const list: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

function jsonListProperty(value: string | undefined, key: string): unknown[] {
  try {
    const list: unknown = JSON.parse(value ?? '{}')?.[key];
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
