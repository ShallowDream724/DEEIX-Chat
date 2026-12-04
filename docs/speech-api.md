# 语音服务契约

后端实现位于 `application/speech`、`domain/speech`、`infra/speech` 与 `transport/http/speech`。普通 HTTP 请求沿用本站 Bearer 身份认证与统一响应 `{errorMsg,errorCode,data}`。供应商凭据只在服务端配置；所有音频、识别会话与合成结果均绑定用户。

公开 JSON 由 HTTP 和 WebSocket 传输层映射。磁盘上的语音结果和计费快照沿用各自的存储格式，重启后可读取旧记录。供应商的 HTTP 请求使用站点的受信出站策略。未显式注入客户端时，适配器使用默认阻止私网访问的出站策略。

## 能力与录音

`GET /api/v1/speech/capabilities` 的 `data` 包含：

- `selected_input_provider`：管理员统一选择的 `browser`、`doubao-ime`、`wetype` 或 `deepseek`，默认 `browser`。
- `max_recording_duration_ms`：当前所选渠道的有效单段录音上限，浏览器识别也使用此值。
- `asr[]` 只返回所选渠道可用的能力。微信和豆包的条目必须带 `android_transport`，语音输入收费关闭时为 `direct`，开启时为 `relay`。其余渠道沿用原契约。
- `selected_tts_provider`：管理员选择的朗读渠道，支持 `deepseek`、`mimo` 和 `fish-audio`，升级保留原选择。
- `auto_read_replies_default`：用户自动朗读偏好为 `inherit` 时生效的站点默认值。实际播放还要求当前渠道可用。
- `tts[]`：仅返回当前已启用且配置有效的朗读渠道，字段包含 `id,name,streaming,formats,voices:[{id,name}],default_voice,max_weighted_characters,max_text_bytes`；支持速度与风格的渠道另提供 `speeds:[{id,name}],default_speed,supports_style,default_style,max_style_characters`。

可指定合成模型的渠道返回 `model`。DeepSeek 官方连接使用服务默认，省略该字段。可搜索音色的渠道返回 `supports_voice_search: true`。浏览器打开音色选择器时查询 `GET /api/v1/speech/tts/voices?provider=fish-audio&q=关键词`，空查询浏览第一页。响应 `voices` 最多包含 20 个公开可用音色，每项含 `id`、`name`，可选的 `description` 为纯文本简介，`languages` 为语言标签数组。用户选择的音色保存在个人偏好中。

新客户端每次开始播放时取最新能力，并在各段合成请求中带上不透明的 `configuration_version`。服务端根据已选模型、连接和当前有效的站点默认音色、语速、风格生成该版本，在接受合成前校验。版本过期返回 `409 / speech.tts_configuration_changed`，旧版调用可以省略。客户端不指定站点使用的模型。内容缓存使用实际合成参数，站点调整默认值后，显式选择相同参数仍可复用已有音频。

每个 ASR 渠道的有效录音时长和字节上限分别取站点、渠道限制的较小值。能力接口、新建会话响应和上传校验使用同一套计算，已开始的会话保留受理时的限额。DeepSeek 完整文件 ASR 最长 120 秒、8 MiB；不提供原生流式识别。豆包、微信输入法的录音总长硬上限尚未由官方保证；当前仅声明本站上限，握手、收包与定稿超时不作为录音总长。

能力响应使用 `Cache-Control: no-store`。Web 每次开始录音读取最新能力。移动端预读能力，按当前登录会话在内存复用成功结果 15 秒。应用回到前台时刷新，登录会话、站点或本机管理设置更改后重新读取。服务器创建云端会话时再次校验所选渠道，切换竞争返回 `409 / speech.input_provider_changed`，移动端收到后立即刷新缓存。已受理会话使用开始时的供应商、限额和计费快照完成。TTS 开关与输入来源独立。缺少明确的新 `input_provider` 时迁移为 `browser`，不从旧渠道开关推断；旧个人输入来源设置不再读取并会清理。

完整文件录音先 `POST /api/v1/speech/asr/sessions`，JSON `{provider:"deepseek",format:"wav",sample_rate:16000,draft_id}`；响应包含 `{id,provider,session_token,expires_at,max_duration_ms,max_bytes}`，`ws_url` 为空。上传凭据有效期为本段限额加 120 秒上传窗口。`POST /api/v1/speech/asr/transcriptions` 使用 multipart：`file`、`provider`、`request_id`、`session_id`、`session_token`。客户端可带 `draft_id` 供本地草稿定位，服务器不依靠其写入任何对话。接受 PCM16 WAV 或完整 Ogg Opus；时长由 WAV 样本数、Opus 包时间线与末页裁剪共同校验，不能仅由客户端传来的时钟或 Ogg granule 声明。响应为 `{session_id,text,duration_ms,sequence,final:true}`。同用户、供应商、`request_id` 重放复用结果；更换音频而沿用同一请求身份返回冲突。取消或离开时调用 `DELETE /api/v1/speech/asr/sessions/:id`，立即释放未使用预留；上游已受理后的取消保留结果待核对状态。兼容无会话的旧上传时，仅允许受理当时所选渠道，并在授权前占用请求身份，避免并发重放重复预留。

流式渠道使用：

1. `POST /api/v1/speech/asr/sessions`，JSON `{provider,format:"opus",sample_rate:16000,draft_id}`。已在本地开始采集的客户端可以附带 `ready_after_provider:true`。
2. 响应 `{id,ws_url,max_duration_ms,max_bytes}`。若响应包含 `ready_after_provider:true`，WebSocket 的 `ready` 将在供应商准备接收音频后发出。旧客户端或旧服务器继续使用 DEEIX 转发连接就绪时发出的 `ready`。客户端收到 `ready` 后才发送音频，按录音速度补发已采集片段。`ws_url` 带 30 秒、单会话、用户绑定的随机票据；长期登录令牌不放入 URL。访问日志须忽略其 query。WebSocket Origin 使用站点配置的 CORS 白名单。
3. WebSocket 每个二进制消息是一个单声道、20 ms 的裸 Opus packet。不能发送 WebM/Ogg 容器碎片或任意长度 PCM。服务端检查 Opus TOC 的真实样本时长，并限制包大小、累计时长、累计字节与队列。
4. JSON `{type:"finish"}` 停止输入并等待定稿；`{type:"cancel"}` 或断线取消会话并回收连接。发送 finish 后连接保持到终态，以保留最后结果。

服务器事件为 `{type,session_id,sequence,text?,final,code?,message?}`。`type` 为 `ready`、`transcript`、`final`、`error`；`sequence` 在本段内单调递增。`transcript.text` 始终表示**本段完整临时快照**，不是要追加的增量；只有成功协议终态产生 `final`。无结果心跳、空文字与内容相同的 partial 不产生草稿更新，最终事件始终保留。豆包分句结果按分句索引修订，累计结果替换当前段。微信普通 `text` 提供录音期间的累计快照；结束确认及其后最多八次、间隔 250 ms 的轮询优先采用上游 `polished` 纠错，没有纠错则保留最新普通文本。录音中途的旧纠错不直接当成整段最终结果。真实上游错误仍然失败，不能因为已有 partial 就伪装成功。

豆包保留输入法上游自带的识别纠错与最小整理，不额外调用本站 AI 改写。无索引协议的 `results[0].text` 是整段累计快照，后面的结果是辅助分句候选；累计文本会包含已纠错的前句与当前新句，按最新累计快照替换本段。空首项、空结果或心跳不回落到某个旧句候选，也不清空文字。不能因为辅助旧句带 `extra.nonstream_result` 就丢弃整批：真实多停顿样本中，第二、第三句正与旧句纠错结果放在同一批。`stream_asr_finish` 是分句状态，接收循环继续处理后续语音；只有成功的 `SessionFinished` 才提交前端 final。带索引协议按索引修订分句，保留活动尾句。保持已实测的 `enable_asr_twopass:true` 和 `enable_asr_threepass:false`，不将这些参数包装成未经验证的整理强度开关。

录音到限时客户端先停止采集，完成编码器 flush 后发送 finish。WebCodecs 对 6000 个 20 ms 输入帧实测产生 6001 个 Opus 包，额外包可能包含编码延迟的末尾语音，不能直接丢弃；服务器允许最多 80 ms、四包的固定编码尾窗，并完整送上游，计量仍不超过所选录音时限。达到有效时限后等待 finish 最多一秒；尾窗用完或等待超时即正常结束上游输入并等待定稿。继续发送超过尾窗返回 `speech.duration_limit`，坏包、字节超限和真实上游失败不被正常到限逻辑吞掉。整会话墙钟兜底为录音上限加 20 秒，独立于正常到限定稿。

WS 输入队列最多容纳 32 包，满时暂停读取。服务层将音频帧逐个交给识别服务。只在有帧待交付、且连续 20 秒无法交付时返回 `speech.backpressure`。每次成功交付都会结束本次等待，识别服务先返回的具体错误会保留。每用户及全站并发有上限，未连接票据到期释放预留；取消、服务关闭、超限和断线均关闭上游连接。流式 ASR 不留完整录音副本，所有 ASR 均不持久化输入音频。DeepSeek 接收完整上传，但 multipart 通过 header、原音频与 footer 的 `MultiReader` 保持 Content-Length，不再复制一份整段音频；3.84 MB 离线基准的附加分配约 38 KB/op，该数字不是进程 RSS 峰值。

移动端同样读取站点选定的输入渠道。选用 `browser` 时，应用在设备上启动系统语音识别，使用当前设备语言，具体可用性由设备所装的识别服务决定。已知使用云端渠道时，移动端在确认最新站点配置和建立会话期间先用原生麦克风采集，并将开头音频暂存在有界内存中。DeepSeek 路径将麦克风 PCM 分块写成 16 kHz 单声道 WAV，上传结束或取消后清理临时文件。Android 的流式转发使用设备 Opus 编码器，每包对应 20 ms 录音。正常按实时节奏逐包发送。连接或编码期间累积的音频超过 160 ms 时，发送间隔暂时缩短至 10 ms，接近实时后恢复为 20 ms。WebSocket 只携带短效会话票据。按住说话原地松手后停麦，正常定稿后发送文字。左滑取消或应用进入后台会停止采集并回收会话。点按听写结束时先将当前预览写入草稿，随后按收到的本段快照和定稿逐次修订。手动编辑、发送、开始下一段或切换对话时，终止这段听写对草稿的更新。

Android 麦克风在开始约 200 ms 内按约 20 ms 一次读取 PCM，随后恢复约 100 ms 一次，控制持续录音的回调开销。16 kHz 单声道时首批目标为 320 个采样。授权后，会话准备与录音启动并行进行，先到的音频回调可在原生启动操作返回前交给已就绪的识别会话。首字出现时间还包括设备启动、识别与上游回传时间。

轻触听写按钮或开始长按输入区时，应用可提前读取已过期的站点语音配置。预取只读配置；正式开始录音时复用这次查询。Android 站内流式转发在拿到会话票据后并行初始化本机 Opus 编码器和建立 WebSocket。两项都就绪后，才将暂存的 PCM 交给编码器。编码器初始化失败时提示本机音频错误，取消或连接失败时回收本段资源。每段使用独立的本机编码器标识，旧段迟到的释放只处理对应标识。

## Android 直连

Android 的语音输入分三处维护。

- [录音生命周期](../apps/mobile/src/media/useVoiceComposer.ts) 管理权限、麦克风、首帧缓冲和计时。时长从设备实际开始采集算起。成功、失败和取消统一结束本段，只有仍属于本段的回调能更新录音状态。
- [输入路由](../apps/mobile/src/media/speech-input-route.ts) 根据能力响应确定识别方式。转发录音拥有自己的站内票据，取消后才收到的票据由创建它的账号释放。直连适配器只拿到本段需要的参数。
- [原生 Opus 会话](../apps/mobile/src/media/opus-session.ts) 管理直连和流式转发共用的 Android 编码器。每段有独立 ID，打开操作按序执行。取消会立即释放本段的连接，迟到的原生回调只能清理原 ID。直连停麦后等待已提交的编码任务完成，随即刷新尾帧并请求定稿。

选择 `doubao-ime` 或 `wetype` 并关闭输入收费时，Android 读取本站能力后直接向厂商发送音频。本站只提供路由和限额，本段不会创建本站 ASR 会话。

- 地址与鉴权：微信为 `wss://wetype.weixin.qq.com/`，子协议 `wxws_pb`，secp128r1 ECDH 协商后 AES-256-ECB 加密；豆包为 `wss://frontier-audio-ime-ws.doubao.com/ocean/api/v1/ws`，`device_id` 由 `log-klink.zijieapi.com` 的设备注册换取。参数与线上字节已逐项对齐，`wetype-compat.test.mjs` 把每处常量钉住。
- 音频格式：16 kHz 单声道 20 ms 裸 Opus 包，与转发路径相同，设备侧复用同一编码器。
- 输入结束：微信发送 `is_end` 批次后最多 8 次、间隔 250 ms 的 `polished` 轮询；豆包发送 `FinishSession` 并等待 `SessionFinished`。
- 定稿事件：微信优先采用结束后的 `polished` 纠错，无纠错保留最新普通文本；豆包以 `SessionFinished` 为终态。中间累计快照只替换本段显示。

直连分支在建立连接前就选定，不会先开本站会话再换地址。设备身份（豆包 `device_id`、微信 UIN）按「账号+站点+渠道」保存在本机安全存储，DEEIX 不下发。站点登录令牌只发给 DEEIX。

直连失败会停止本段并保留草稿和设备身份。微信握手 401/403 提示请求未获授权，豆包启动失败提示识别未开始。用户可重新录制。

微信会复用同一账号上一段正常结束的连接。如果它在下一段音频发出前已经断开，新连接从自己的初始状态开始。连接检查失败会立即停止。对于未单独分类的响应，提示会带上失败阶段和服务状态码。

豆包会话在本端收尾前结束时，App 立即停止采音，单独显示中断提示。已经识别的文字保存在输入框，用户可以编辑、续写或手动发送。长按松手自动发送只使用正常收尾后的定稿。

开启 `charge_asr` 时，Android 按 `relay` 创建本站会话并由服务端计量。App 缓存能力最多 15 秒。创建转发会话时携带 `client_platform:"android"`，服务端再次核对当前收费设置。若已关闭收费，返回 `speech.input_provider_changed`，App 刷新配置并提示重录。本段录音一旦开始传输，目的地固定。

升级时建议先部署服务端。新 App 遇到旧服务端省略这两条渠道的路由时会提示更新并停止。Web 上这两条渠道始终通过本站语音会话。

## 朗读与复用

`POST /api/v1/speech/tts`，JSON：

```json
{"provider":"deepseek","text":"你好","voice":"stella","format":"wav","request_id":"stable-attempt-id"}
```

`voice` 为海星 `stella` 或暗潮 `tide`，HTTP 格式为 `wav` 或 `pcm`，默认 WAV。输入最多 10,000 个加权字符（汉字 2、其他字符 1），实际供应商 JSON 请求体不超过 64 KiB。输出限制为 24 kHz、16 位、单声道的最长 30 分钟音频。DeepSeek HTTP 接口接收整段正文并流式返回音频。

MiMo 示例：

```json
{"provider":"mimo","text":"你好，Hello。","voice":"冰糖","speed":"fast","format":"wav","request_id":"stable-mimo-attempt-id"}
```

MiMo 音色与速度按模型能力校验，省略时使用默认值。可传 `style` 自定义朗读风格，最多 500 个 Unicode 字符。MiMo 本站单请求限制为 1,200 加权字符和 16 KiB 文本。上游采用 `/v1/chat/completions`、管理员配置的 `model`、`stream=true` 和 `audio.format=pcm16`。正文放在 assistant 消息，风格和速度放在 user 消息。预设版发送 `audio.voice`，声音设计版省略。适配器将 SSE `choices[].delta.audio.data` 解码为 24 kHz 单声道 WAV 流，单 SSE 事件最多 1 MiB。

只有成功 `finish_reason=stop` 且收到有效音频、正常结束的响应才能完成；截断、`length`、`content_filter`、错误事件与坏音频均不写成功缓存。上游响应 ID 与可选 `usage`（输入、输出、总 tokens）记录在语音操作元数据 `upstream_request_id` / `upstream_usage` 中。`usage=null` 保持缺失，不虚构为零；这些字段不代替站内加权字符计费。

Fish Audio 使用 `POST /v1/tts`，将管理员配置的模型放在 `model` 请求头。请求省略音色或语速时使用该渠道的站点默认值。有效音色为 32 位 ID 时发送 `reference_id`；选择服务默认 `default` 时省略此字段。按有效语速发送 `prosody.speed`：`x-slow` 0.7、`slow` 0.85、`normal` 1.0、`fast` 1.2、`x-fast` 1.5，前后两档仅 Fish 渠道接受。请求 24 kHz 单声道 16 位 PCM，逐块封装为同一 WAV 播放格式。空音频、末尾半个采样和传输错误不写入成功缓存。切换模型或音色生成不同的合成身份。[Fish Audio 流式接口](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech)

响应包含 `id,status,media_url,cache_hit`。完成的结果还提供 `audio_bytes`，表示完整文件字节数（WAV 含文件头）。完成的 WAV 提供 `duration_ms`，按已存储 WAV 头的 `byteRate` 和 `data` 长度计算。流式 WAV 的 `FFFFFFFF` 长度按已存储的数据字节数计算。PCM 省略此字段。`GET /api/v1/speech/tts/:id` 查询同样结构。`GET /api/v1/speech/tts/:id/audio` 通过普通身份认证后，以固定 32 KiB 缓冲读取正在增长的音频文件，首块无需等待整段生成结束。PCM 返回 `audio/L16;rate=24000;channels=1`。播放器在 EOF 后核对最终状态以及可用的完整字节数。Android 首段直接播放媒体 URL，若结束位置比完整时长少超过 250 毫秒，则下载同一任务的完整音频，从结束位置前 400 毫秒续读。

WAV 请求可使用 `Accept: audio/wav` 协商流式 POST。新建的待处理合成直接返回 `audio/wav`，`X-Speech-Synthesis-ID` 标识原任务，跨域允许读取该头。缓存命中、终态、普通请求和旧服务端仍返回 JSON，按 `media_url` 读取音频。POST 与 GET 共用鉴权、授权、计费和音频存储；断开只结束当前读取，已受理的合成继续。流结束后仍按任务 ID 核对状态，续播从同一份音频恢复。

本地回环以 60ms 模拟供应商、每种方式测 5 次。注入 80ms / 200ms 用户往返延迟时，请求至首个 PCM 样本中位数分别为旧 POST+GET 182 / 422ms，流式 POST 161 / 282ms，预连接 WebSocket 160 / 280ms，含取票和升级的 WebSocket 325 / 685ms。预连接结果与流式 POST 的区间重叠，生产采用流式 POST。可用 `go test -v ./internal/transport/http/speech -run TestTTSFirstPCMLatency` 复测。

工具轮次开始由聊天 NDJSON 的 `process_update` 工具记录提供。关闭进程轨迹时，本地工具在替换开场文字的轮次发出无负载的 `tool_turn_started`，让当前朗读丢弃尚未释放的开场句。

状态为 `pending`、`complete`、`uncertain`、`expired`、`cancelled`：

- 缓存键包含用户、规范化文本、供应商、实际连接身份摘要、音色、速度、风格、格式与版本；有效完整缓存与并发进行中的结果合并。连接摘要由实际地址、Key、模型及指令版本得到，不在缓存键保存明文密钥；切换连接或朗读参数不误复用其他结果。
- `request_id` 表示生成尝试身份，必须非空且最多 128 字节。同一身份重放返回相同结果；同身份更换正文、音色、速度、风格或格式返回冲突。暂停、继续、重播只读取返回的结果 ID。
- 内容缓存键与收费操作 ID 独立。已确认成功的音频过期后，新 `request_id` 可以产生新的操作；旧请求重放仍返回 `expired`，不会静默重新收费。
- `uncertain` 表示上游已受理后失败、连接结果不明或结算需核对；不自动重试。明确用户重试需要新的 `request_id` 和 `retry:true`。旧请求仍指向原结果。
- 部分失败音频删除，不进入成功缓存。持久 pending 在进程重启后恢复为 uncertain，防止重启触发重复合成。

## 权限、计量与生命周期

`Authorizer.Authorize(Access)` 在发起上游前进行权限与预算预留，返回可序列化的 `BillingTicket`。Ticket 随持久记录保存，`Meter.Record(Usage)` 使用同一价格/权限快照结算：ASR 单位为毫秒，TTS 为加权字符；均不冒充模型 token。明确尚未执行可记为 cancelled；受理后结果不明使用 uncertain 保留核对状态。供应商秒粒度向上取整与币种转换由计费适配层处理。请求取消后仍会尝试释放未使用的预留。最终记账、记录写入和音频清理各有独立的 5 秒收尾窗口。

`charge_asr`、`charge_tts` 默认关闭：仍记录实际语音用量，冻结的有效收费价格为零。开启后，所有服务器 ASR 渠道按 `asr_cny_per_hour` 折算秒粒度费用，TTS 按 `tts_cny_per_10000_characters` 计费；后续调价或开关变化不重算已有票据。DeepSeek 语音输入和朗读各自解析所选连接，允许复用另一项或使用独立地址与密钥。保存时校验有效连接和引用关系，缺少密钥定位到对应字段；空密钥保存保留旧值，显式清除正在使用的密钥需同时处理其消费方，不回退聊天供应商凭据。请求开始时解析为固定快照，配置变化不改变已受理操作。

持久音频库默认保留 6 小时、全站共享 256 MiB 配额；并发 writer 在每次写入时共同预留实际字节。容量不足先回收过期及未占用的旧完整音频，正在写入或读取的文件通过引用计数保护。目录启动时建立轻量索引，后续定期清理空闲缓存，音频块写入不扫描全部 JSON 文件。元数据与索引最多 10,000 条，已完成/已取消记录和索引按独立 30 天规则回收；待核对记录不静默删除，达到上限时拒绝新受理。仍有受保护音频时保留其记录，避免孤立文件。删除音频不会把旧请求 ID 当成新请求，缺少文件的完成记录表现为 expired。目录由操作系统独占锁保护，不能同时由两个进程管理相同文件库；关闭时停止清理任务并释放句柄和目录锁。

`Service.Close()` 停止接纳新调用，取消活动任务和流式会话，释放未使用会话预留，等待活动资源回收后关闭持久目录锁。录音身份按用户存储，音频连接按会话创建；设备身份被上游拒绝时保留拒绝，不更换身份绕过限制重试。

## 来源与验证

协议研究固定参考 [VoiceKey 0f559e35](https://github.com/J3n5en/voicekey/tree/0f559e35a2efd8cca9023dfd7d4e1c41cbb4448c)。输入法接入为独立 Go 协议适配，没有捆绑原 Rust 程序、其全局状态或无界重放队列。DeepSeek 格式与限制依据 [ASR](https://api-docs.deepseek.com/zh-cn/guides/asr/) 与 [TTS](https://api-docs.deepseek.com/zh-cn/guides/tts/)。

自动验证使用本地 HTTP/WS 模拟上游，覆盖 DeepSeek 首块流读与鉴权、豆包临时/分句/累计及会话成功、微信加密握手/批量 Opus/定稿纠错、票据单用与 Origin、finish 尾包、取消关闭、幂等与跨用户隔离、部分失败、缓存过期、共享配额、Windows 原子替换与重启恢复。模拟不能证明部署网络的实际可用性；本机另用合成音频完成 DeepSeek、豆包、微信真实通路验证，结果和限制见 [本批验证记录](deepseek-speech-validation-20261114.md)。
