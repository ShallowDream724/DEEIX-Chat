import type { ModelResponse } from '@deeix/api-contract';

export type Localized = readonly [zh: string, en: string];
type FieldCopy = readonly [key: string, ...label: Localized];
type Group = { namespace: string; title: Localized; fields: readonly FieldCopy[]; fallback?: true };

const groups: Record<string, readonly Group[]> = {
  login: [
    { namespace: 'auth', title: ['登录页面', 'Sign-in page'], fields: [
      ['login_default_next_path', '登录后的默认路径', 'Default path after sign-in'],
    ] },
    { namespace: 'auth', title: ['登录与注册', 'Sign-in and registration'], fields: [
      ['email_login_enabled', '邮箱登录', 'Email sign-in'],
      ['email_registration_enabled', '开放邮箱注册', 'Email registration'],
      ['password_reset_enabled', '允许重置密码', 'Password reset'],
      ['username_login_enabled', '用户名登录', 'Username sign-in'],
      ['third_party_login_enabled', '第三方登录入口', 'Third-party sign-in'],
    ] },
    { namespace: 'auth', title: ['人机验证', 'Human verification'], fields: [
      ['turnstile_registration_enabled', '注册时启用 Turnstile', 'Turnstile on registration'],
      ['turnstile_site_key', 'Turnstile 站点密钥', 'Turnstile site key'],
      ['turnstile_secret_key', 'Turnstile 私密密钥', 'Turnstile secret key'],
    ] },
    { namespace: 'auth', title: ['邮箱验证与绑定', 'Email verification and linking'], fields: [
      ['email_verification_enabled', '注册时验证邮箱', 'Require verified email on registration'],
      ['smtp_host', 'SMTP 主机', 'SMTP host'],
      ['smtp_port', 'SMTP 端口', 'SMTP port'],
      ['smtp_username', 'SMTP 用户名', 'SMTP username'],
      ['smtp_password', 'SMTP 密码', 'SMTP password'],
      ['smtp_from', 'SMTP 发件人', 'SMTP sender'],
      ['email_registration_allowed_domains', '允许注册的邮箱域名', 'Allowed registration email domains'],
      ['email_registration_block_plus_alias', '拒绝带加号的邮箱别名', 'Block plus-addressed email aliases'],
      ['auto_link_verified_email', '按已验证邮箱自动绑定', 'Automatically link matching verified emails'],
    ] },
    { namespace: 'auth', title: ['登录安全', 'Sign-in security'], fallback: true, fields: [
      ['token_ttl_hours', '访问令牌有效期（小时）', 'Access token lifetime (hours)'],
      ['refresh_token_ttl_hours', '刷新令牌有效期（小时）', 'Refresh token lifetime (hours)'],
      ['login_max_failures', '登录失败锁定阈值', 'Sign-in failure limit'],
      ['login_lock_minutes', '登录锁定时长（分钟）', 'Sign-in lock duration (minutes)'],
      ['rate_limit_enabled', '启用访问限流', 'Enable request rate limits'],
      ['rate_limit_rpm', '全局每分钟请求上限', 'Global requests per minute'],
      ['public_auth_rate_limit_rpm', '公开鉴权每分钟请求上限', 'Public auth requests per minute'],
    ] },
  ],
  billing: [
    { namespace: 'billing', title: ['计费方式', 'Billing mode'], fallback: true, fields: [
      ['mode', '计费模式', 'Billing mode'],
      ['display_currency', '显示币种', 'Display currency'],
      ['prepaid_amount_usd', '预留风险预算（美元）', 'Reserved request budget (USD)'],
    ] },
    { namespace: 'billing', title: ['支付渠道', 'Payment providers'], fields: [
      ['payment_providers', '启用的支付渠道', 'Enabled payment providers'],
      ['stripe_publishable_key', 'Stripe 公钥', 'Stripe publishable key'],
      ['stripe_secret_key', 'Stripe 私密密钥', 'Stripe secret key'],
      ['stripe_webhook_secret', 'Stripe Webhook 密钥', 'Stripe webhook secret'],
      ['epay_gateway_url', '易支付网关', 'EPay gateway'],
      ['epay_types', '易支付支付方式', 'EPay payment methods'],
      ['epay_pid', '易支付商户 ID', 'EPay merchant ID'],
      ['epay_key', '易支付商户密钥', 'EPay merchant key'],
      ['usd_to_cny_rate', '美元兑人民币汇率', 'USD to CNY exchange rate'],
    ] },
    { namespace: 'billing', title: ['模型原生工具计费', 'Native model tool billing'], fields: [
      ['native_tool_billing_enabled', '按官方价格为原生工具计费', 'Bill native tools at official rates'],
      ['native_tool_pricing_json', '原生工具定价覆盖', 'Native tool price overrides'],
    ] },
  ],
  conversation: [
    { namespace: 'chat', title: ['会话与默认模型', 'Conversations and default models'], fallback: true, fields: [
      ['conversation_default_model', '新会话推荐模型', 'Recommended model for new chats'],
      ['conversation_task_model', '标题与标签模型', 'Title and label model'],
      ['conversation_title_prompt', '标题生成提示词', 'Title prompt'],
      ['conversation_labels_prompt', '标签生成提示词', 'Label prompt'],
      ['default_system_prompt', '默认系统提示词', 'Default system prompt'],
      ['skills_prompt', '技能调用提示词', 'Skill invocation prompt'],
      ['ui_components_enabled', '允许回复使用交互式组件', 'Allow interactive components in replies'],
    ] },
    { namespace: 'chat', title: ['上下文预算', 'Context budget'], fields: [
      ['max_context_messages', '上下文消息数', 'Context message limit'],
      ['context_max_turns', '最大对话轮次', 'Maximum conversation turns'],
      ['context_token_budget_enabled', '检查上下文 Token 预算', 'Enforce context token budgets'],
      ['context_window_fallback_tokens', '默认上下文窗口（Token）', 'Fallback context window (tokens)'],
      ['context_artifact_retention_days', '上下文证据保留天数', 'Context evidence retention (days)'],
    ] },
    { namespace: 'chat', title: ['上下文压缩', 'Context compaction'], fields: [
      ['context_compact_enabled', '启用上下文压缩', 'Enable context compaction'],
      ['context_compact_trigger_percent', '触发压缩的预算占比（%）', 'Compaction budget threshold (%)'],
      ['context_compact_preserve_recent_turns', '保留近期轮次', 'Recent turns to retain'],
      ['context_compact_highlights_per_role', '每个角色保留的亮点数', 'Highlights per role'],
      ['context_compact_snippet_chars', '片段字符数上限', 'Characters per excerpt'],
      ['compact_llm_enabled', '使用模型生成摘要', 'Summarize with a model'],
      ['compact_task_model', '上下文压缩模型', 'Context compaction model'],
      ['compact_async_enabled', '异步压缩', 'Compact in the background'],
      ['compact_max_failures', '回退到模板前允许的失败次数', 'Failures before fallback to a template'],
      ['compact_system_prompt', '全量摘要提示词', 'Full summary prompt'],
      ['compact_light_prompt', '轻量摘要提示词', 'Short summary prompt'],
    ] },
    { namespace: 'chat', title: ['模型参数透传', 'Model option forwarding'], fields: [
      ['model_option_policy_mode', '透传策略', 'Forwarding policy'],
      ['model_option_allowed_paths', '允许透传的参数路径', 'Allowed option paths'],
      ['model_option_denied_paths', '禁止透传的参数路径', 'Blocked option paths'],
    ] },
    { namespace: 'chat', title: ['处理轨迹', 'Processing traces'], fields: [
      ['process_trace_enabled', '展示消息处理轨迹', 'Show message processing traces'],
      ['process_trace_persist_inflight', '流式生成期间保存轨迹', 'Save traces while streaming'],
    ] },
  ],
  vision: [
    { namespace: 'chat', title: ['相机图像分析', 'Camera image analysis'], fallback: true, fields: [
      ['vision_inspect_enabled', '启用拍照分析', 'Analyze camera photos'],
      ['vision_inspect_model', '图像分析模型', 'Image analysis model'],
    ] },
    { namespace: 'chat', title: ['拍照场景', 'Camera scenarios'], fields: [
      ['vision_suggestions_enabled', '推荐与照片相关的操作', 'Suggest actions for photos'],
      ['vision_questions_enabled', '识别题干、选项与图示', 'Locate questions, options, and diagrams'],
    ] },
  ],
  files: [
    { namespace: 'storage', title: ['存储与上传配额', 'Storage and upload quotas'], fallback: true, fields: [
      ['user_storage_quota_bytes', '用户存储配额（MB）', 'User storage quota (MB)'],
      ['max_upload_file_bytes', '默认附件大小上限（MB）', 'Default attachment size limit (MB)'],
      ['max_message_files', '单条消息附件上限', 'Attachments per message'],
    ] },
    { namespace: 'file', title: ['附件与请求限制', 'Attachment and request limits'], fallback: true, fields: [
      ['input_limits', '原生输入预算与渠道覆盖', 'Native input budgets and channel overrides'],
      ['allowed_mime_types', '允许上传的 MIME 类型', 'Allowed upload MIME types'],
      ['image_max_bytes', '图片大小上限（MB）', 'Image size limit (MB)'],
      ['doc_max_bytes', '文档大小上限（MB）', 'Document size limit (MB)'],
      ['audio_max_bytes', '音频大小上限（MB）', 'Audio size limit (MB)'],
      ['video_max_bytes', '视频大小上限（MB）', 'Video size limit (MB)'],
      ['temporary_chat_max_attachments', '临时会话附件上限', 'Temporary chat attachment limit'],
      ['temporary_chat_request_max_bytes', '临时会话请求预算（字节）', 'Temporary chat request budget (bytes)'],
    ] },
    { namespace: 'file', title: ['图片处理', 'Image processing'], fields: [
      ['image_max_dimension', '图片最长边（像素）', 'Maximum image edge (pixels)'],
      ['generated_image_max_bytes', '生成图片保存上限（MB）', 'Generated image size limit (MB)'],
      ['image_attachment_processor_max_bytes', '图片工具输出大小上限（字节）', 'Processed image budget (bytes)'],
      ['image_attachment_analysis_max_chars', '单张图片分析字符上限', 'Analysis characters per image'],
      ['image_attachment_analysis_total_max_chars', '图片分析总字符上限', 'Total image analysis character limit'],
      ['prepared_image_cache_max_entries', '图片缓存条目上限', 'Image cache entry limit'],
      ['prepared_image_cache_max_bytes', '图片缓存大小上限（字节）', 'Image cache capacity (bytes)'],
    ] },
    { namespace: 'extract', title: ['内容提取与 OCR', 'Extraction and OCR'], fallback: true, fields: [
      ['engine', '主要提取引擎', 'Primary extraction engine'],
      ['ocr_engine', 'OCR 引擎', 'OCR engine'],
      ['image_ocr_enabled', '对图片附件执行 OCR', 'Run OCR on image attachments'],
      ['pdf_ocr_fallback_enabled', 'PDF 文本提取质量较低时使用 OCR', 'Use OCR when PDF text extraction is poor'],
      ['source_max_bytes', '提取源文件上限（字节）', 'Extraction source size limit (bytes)'],
      ['response_max_bytes', '提取响应上限（字节）', 'Extraction response size limit (bytes)'],
      ['ocr_source_max_bytes', 'OCR 源文件上限（字节）', 'OCR source size limit (bytes)'],
      ['ocr_response_max_bytes', 'OCR 响应上限（字节）', 'OCR response size limit (bytes)'],
    ] },
    { namespace: 'extract', title: ['Apache Tika', 'Apache Tika'], fields: [
      ['tika_source', '服务来源', 'Service source'],
      ['tika_base_url', '服务地址', 'Service URL'],
      ['tika_auth_token', '服务访问令牌', 'Service access token'],
      ['tika_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
    ] },
    { namespace: 'extract', title: ['Docling', 'Docling'], fields: [
      ['docling_base_url', '服务地址', 'Service URL'],
      ['docling_auth_token', '服务访问令牌', 'Service access token'],
      ['docling_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
    ] },
    { namespace: 'extract', title: ['MinerU', 'MinerU'], fields: [
      ['mineru_source', '服务来源', 'Service source'],
      ['mineru_base_url', '服务地址', 'Service URL'],
      ['mineru_file_types', '处理的文件类型', 'Accepted file types'],
      ['mineru_auth_token', '服务访问令牌', 'Service access token'],
      ['mineru_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
      ['mineru_archive_max_bytes', '结果压缩包上限（字节）', 'Result archive limit (bytes)'],
      ['mineru_text_max_bytes', 'Markdown 文本上限（字节）', 'Markdown text limit (bytes)'],
    ] },
    { namespace: 'extract', title: ['RapidOCR', 'RapidOCR'], fields: [
      ['rapidocr_source', '服务来源', 'Service source'],
      ['rapidocr_base_url', '服务地址', 'Service URL'],
      ['rapidocr_auth_token', '服务访问令牌', 'Service access token'],
      ['rapidocr_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
    ] },
    { namespace: 'extract', title: ['Tesseract OCR', 'Tesseract OCR'], fields: [
      ['tesseract_ocr_base_url', '服务地址', 'Service URL'],
      ['tesseract_ocr_auth_token', '服务访问令牌', 'Service access token'],
      ['tesseract_ocr_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
    ] },
    { namespace: 'extract', title: ['PaddleOCR', 'PaddleOCR'], fields: [
      ['paddle_ocr_base_url', '服务地址', 'Service URL'],
      ['paddle_ocr_auth_token', '服务访问令牌', 'Service access token'],
      ['paddle_ocr_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
    ] },
    { namespace: 'extract', title: ['腾讯云 OCR', 'Tencent Cloud OCR'], fields: [
      ['tencent_ocr_secret_id', '密钥 ID', 'Secret ID'],
      ['tencent_ocr_secret_key', '私密密钥', 'Secret key'],
      ['tencent_ocr_region', '服务地域', 'Service region'],
      ['tencent_ocr_endpoint', '服务接入点', 'Service endpoint'],
      ['tencent_ocr_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
    ] },
    { namespace: 'extract', title: ['阿里云 OCR', 'Alibaba Cloud OCR'], fields: [
      ['aliyun_ocr_access_key_id', '访问密钥 ID', 'Access key ID'],
      ['aliyun_ocr_access_key_secret', '访问密钥', 'Access key secret'],
      ['aliyun_ocr_region', '服务地域', 'Service region'],
      ['aliyun_ocr_endpoint', '服务接入点', 'Service endpoint'],
      ['aliyun_ocr_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
    ] },
    { namespace: 'extract', title: ['Mistral OCR', 'Mistral OCR'], fields: [
      ['mistral_ocr_base_url', '服务地址', 'Service URL'],
      ['mistral_ocr_auth_token', 'API 密钥', 'API key'],
      ['mistral_ocr_model', '识别模型', 'Recognition model'],
      ['mistral_ocr_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
    ] },
    { namespace: 'extract', title: ['视觉模型 OCR', 'Vision model OCR'], fields: [
      ['llm_ocr_base_url', '服务地址', 'Service URL'],
      ['llm_ocr_auth_token', 'API 密钥', 'API key'],
      ['llm_ocr_model', '识别模型', 'Recognition model'],
      ['llm_ocr_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
      ['llm_ocr_prompt', '系统提示词', 'System prompt'],
    ] },
    { namespace: 'file', title: ['全文注入', 'Full-text injection'], fields: [
      ['full_context_limit_enabled', '启用全文注入限制', 'Enable full-text injection limits'],
      ['file_full_context_max_bytes', '全文注入大小上限（MB）', 'Full-text size limit (MB)'],
      ['full_context_max_tokens', '全文注入 Token 上限', 'Full-text token limit'],
      ['full_context_pdf_max_pages', '旧版 PDF 页数限制', 'Legacy PDF page limit'],
    ] },
    { namespace: 'file', title: ['向量检索', 'Vector retrieval'], fields: [
      ['embedding_enabled', '启用向量嵌入', 'Enable embeddings'],
      ['embedding_host', '嵌入服务地址', 'Embedding service URL'],
      ['embedding_protocol', '嵌入请求协议', 'Embedding protocol'],
      ['embedding_key', '嵌入服务密钥', 'Embedding API key'],
      ['rag_model', '嵌入模型', 'Embedding model'],
      ['embedding_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
      ['embedding_output_dimensions', '输出向量维度', 'Output dimensions'],
      ['embedding_dimensions_policy', '维度参数', 'Dimensions parameter'],
      ['embedding_normalize', '归一化输出向量', 'Normalize output vectors'],
      ['embedding_model_signature', '当前向量空间标识', 'Current vector space signature'],
      ['embed_trigger_on_upload', '上传后生成向量', 'Embed when files are uploaded'],
      ['embed_chunk_size_tokens', '分片大小（Token）', 'Chunk size (tokens)'],
      ['embed_chunk_overlap_tokens', '相邻分片重叠（Token）', 'Chunk overlap (tokens)'],
      ['embed_batch_size', '批次文本数量', 'Texts per batch'],
      ['rag_top_k', '返回片段数量', 'Search result chunks'],
    ] },
    { namespace: 'chat', title: ['对话语义增强', 'Semantic conversation context'], fields: [
      ['message_embedding_enabled', '为对话生成向量', 'Generate message embeddings'],
      ['semantic_context_enabled', '按语义召回历史片段', 'Retrieve related conversation history'],
    ] },
    { namespace: 'chat', title: ['检索增强生成', 'Retrieval-augmented generation'], fallback: true, fields: [
      ['rag_enabled', '启用检索增强生成', 'Enable retrieval-augmented generation'],
      ['rag_min_similarity', '最低相似度', 'Minimum similarity'],
      ['rag_token_budget', '召回 Token 预算', 'Retrieval token budget'],
      ['rag_fetch_multiplier', '检索抓取倍数', 'Retrieval fetch multiplier'],
      ['rag_wait_ready_ms', '等待向量就绪时间（毫秒）', 'Embedding wait time (ms)'],
      ['rag_query_history_turns', '检索使用的历史轮次', 'History turns used for retrieval'],
      ['rag_retrieval_cache_ttl_seconds', '检索缓存时长（秒）', 'Retrieval cache lifetime (seconds)'],
      ['rag_hybrid_enabled', '结合全文与向量检索', 'Combine full-text and vector search'],
    ] },
  ],
  speech: [
    { namespace: 'speech', title: ['语音输入', 'Voice input'], fallback: true, fields: [
      ['input_provider', '语音输入来源', 'Voice input provider'],
      ['deepseek_asr_credentials_source', 'DeepSeek 识别凭据来源', 'DeepSeek recognition credentials'],
      ['deepseek_asr_base_url', 'DeepSeek 识别服务地址', 'DeepSeek recognition service URL'],
      ['deepseek_asr_api_key', 'DeepSeek 识别密钥', 'DeepSeek recognition API key'],
      ['max_recording_seconds', '最长录音时长（秒）', 'Recording limit (seconds)'],
      ['max_concurrent_per_user', '每人同时发起的语音请求数', 'Concurrent requests per user'],
    ] },
    { namespace: 'speech', title: ['朗读回复', 'Read replies aloud'], fields: [
      ['deepseek_tts_enabled', '启用朗读回复', 'Enable reading replies aloud'],
      ['tts_provider', '朗读服务', 'Speech synthesis provider'],
      ['auto_read_replies_default', '默认自动朗读回复', 'Auto-read replies by default'],
    ] },
    { namespace: 'speech', title: ['DeepSeek 朗读', 'DeepSeek synthesis'], fields: [
      ['deepseek_tts_credentials_source', '朗读凭据来源', 'Synthesis credentials'],
      ['deepseek_tts_base_url', '朗读服务地址', 'Synthesis service URL'],
      ['deepseek_tts_api_key', '朗读密钥', 'Synthesis API key'],
      ['deepseek_tts_model', '自定义朗读模型', 'Custom synthesis model'],
      ['deepseek_tts_voice', '朗读音色', 'Voice'],
    ] },
    { namespace: 'speech', title: ['MiMo 朗读', 'MiMo synthesis'], fields: [
      ['mimo_base_url', '朗读服务地址', 'Synthesis service URL'],
      ['mimo_api_key', '朗读密钥', 'Synthesis API key'],
      ['mimo_model', '朗读模型', 'Synthesis model'],
      ['mimo_voice', '朗读音色', 'Voice'],
      ['mimo_speed', '朗读语速', 'Reading speed'],
      ['mimo_style', '朗读风格', 'Reading style'],
    ] },
    { namespace: 'speech', title: ['Fish Audio 朗读', 'Fish Audio synthesis'], fields: [
      ['fish_audio_base_url', '朗读服务地址', 'Synthesis service URL'],
      ['fish_audio_api_key', '朗读密钥', 'Synthesis API key'],
      ['fish_audio_model', '朗读模型', 'Synthesis model'],
      ['fish_audio_voice', '朗读音色 ID', 'Voice ID'],
      ['fish_audio_speed', '朗读语速', 'Reading speed'],
    ] },
    { namespace: 'speech', title: ['语音计费', 'Voice billing'], fields: [
      ['charge_asr', '为语音输入计费', 'Charge for voice input'],
      ['asr_cny_per_hour', '语音识别费率（元/小时）', 'Recognition price (CNY/hour)'],
      ['charge_tts', '为朗读回复计费', 'Charge for speech synthesis'],
      ['tts_cny_per_10000_characters', '朗读费率（元/万字）', 'Synthesis price (CNY/10,000 characters)'],
    ] },
    { namespace: 'speech', title: ['缓存与兼容连接', 'Cache and compatibility settings'], fields: [
      ['cache_max_bytes', '语音缓存大小上限（字节）', 'Voice cache capacity (bytes)'],
      ['cache_ttl_hours', '语音缓存保留时长（小时）', 'Voice cache lifetime (hours)'],
      ['deepseek_base_url', '旧版 DeepSeek 语音服务地址', 'Legacy DeepSeek voice service URL'],
      ['deepseek_api_key', '旧版 DeepSeek 语音密钥', 'Legacy DeepSeek voice API key'],
    ] },
  ],
  tools: [
    { namespace: 'mcp', title: ['MCP 调用设置', 'MCP request settings'], fallback: true, fields: [
      ['mcp_enable', '启用 MCP 工具', 'Enable MCP tools'],
      ['mcp_tool_timeout_seconds', '请求超时（秒）', 'Request timeout (seconds)'],
      ['mcp_tool_retry_count', '失败重试次数', 'Retry attempts'],
      ['mcp_max_concurrent_calls', '并发调用上限', 'Concurrent tool call limit'],
      ['mcp_max_selected_tools_per_message', '每条消息可选工具数', 'Selectable tools per message'],
      ['mcp_max_llm_calls_per_run', '每次运行的模型请求上限', 'Model requests per run'],
      ['mcp_max_tool_calls_per_run', '每次运行的工具调用上限', 'Tool calls per run'],
      ['mcp_tool_prompt', '工具调用提示词', 'Tool invocation prompt'],
    ] },
  ],
  upstreams: [
    { namespace: 'circuit', title: ['渠道熔断策略', 'Channel circuit breaker'], fallback: true, fields: [
      ['channel_failure_threshold', '熔断触发次数', 'Failures before opening'],
      ['channel_failure_window_seconds', '失败计数窗口（秒）', 'Failure counting window (seconds)'],
      ['channel_circuit_open_seconds', '熔断持续时间（秒）', 'Circuit open duration (seconds)'],
    ] },
  ],
  'knowledge-bases': [
    { namespace: 'knowledgebase', title: ['知识库功能', 'Knowledge base access'], fallback: true, fields: [
      ['enabled', '启用知识库', 'Enable knowledge bases'],
    ] },
  ],
  'user-keys': [
    { namespace: 'personal_provider', title: ['用户自带模型服务', 'User-provided model services'], fallback: true, fields: [
      ['enabled', '允许用户接入自己的模型服务', 'Allow users to connect their own model services'],
      ['max_per_user', '每人可添加的服务数', 'Services allowed per user'],
      ['blocked_hosts', '阻止访问的服务域名', 'Blocked service hosts'],
    ] },
  ],
  about: [
    { namespace: 'desktop', title: ['桌面客户端下载', 'Desktop app download'], fallback: true, fields: [
      ['download_enabled', '在网页用户菜单显示下载入口', 'Show download in the web account menu'],
      ['download_url', '客户端下载地址', 'Desktop download URL'],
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
export type ConfigField = SettingItem & { namespace: string; id: string; label: Localized };

export function getConfigGroups(section: string) {
  return Object.hasOwn(groups, section) ? groups[section] : undefined;
}

export function resolveConfigGroups(section: string, settings: SettingsGrouped) {
  const mapped = getConfigGroups(section) ?? [];
  return mapped.flatMap((group) => {
    const source = new Map((settings[group.namespace] ?? []).map((item) => [item.key, item]));
    const fields: ConfigField[] = [];
    function append(item: SettingItem, label: Localized) {
      fields.push({ ...item, namespace: group.namespace, id: `${group.namespace}.${item.key}`, label });
    }
    for (const [key, zh, en] of group.fields) {
      const item = source.get(key);
      if (item) append(item, [zh, en]);
    }
    if (group.fallback) {
      const known = new Set(Object.values(groups).flatMap((list) => list
        .filter((other) => other.namespace === group.namespace)
        .flatMap((other) => other.fields.map(([key]) => key))));
      for (const item of source.values()) {
        if (known.has(item.key)) continue;
        if (group.namespace === 'chat') {
          const owner = item.key.startsWith('vision_') ? 'vision' : item.key.startsWith('rag_') ? 'files' : 'conversation';
          if (owner !== section) continue;
        }
        const label = item.description || '新增系统设置';
        append(item, [label, item.description || 'New system setting']);
      }
    }
    return fields.length ? [{ title: group.title, fields }] : [];
  });
}

type Choice = readonly [value: string, ...label: Localized];
const sources: Choice[] = [['external', '外部服务', 'External service'], ['managed', '平台管理', 'Managed by platform']];
const speeds: Choice[] = [['slow', '较慢', 'Slow'], ['normal', '正常', 'Normal'], ['fast', '较快', 'Fast']];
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
  'speech.fish_audio_speed': speeds,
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
