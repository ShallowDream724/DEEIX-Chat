# Android 语音直连：验收文档

对应[交接文档](mobile-speech-direct-handoff.md)。交付方曾在 Node 探针中收到两个渠道的识别文字。App、Web 和并发行为的后续复核以[接收记录](mobile-speech-direct-open-decisions.md#acceptance-results)为准。下表记录交付当时的证据。

先读[第 6 节 已知未验](#6-已知未验的部分)，避免把未覆盖项当成已通过。

## 1. 验收结论汇总

| 编号 | 检查项 | 结果 | 方式 |
| --- | --- | --- | --- |
| V1 | 微信直连真实转写 | **通过** | 自动化探针，真实上游 |
| V2 | 豆包直连真实转写 | **通过** | 自动化探针，真实上游 |
| V3 | 直连不经 DEEIX（零会话/零上传） | **通过** | 单元测试断言 |
| V4 | 密码学与协议字节正确 | **通过** | 对 Node/Go 逐字节比对 |
| V5 | Web 与 DeepSeek 路径未回归 | **通过** | Web 语音测试 89 项 |
| V6 | 能力字段下发与计费互斥 | **通过** | 后端测试 + 本地实例实测 |
| V7 | 管理开关生效 | **通过** | 本地实例实测 |
| V8 | APK 构建与启动 | **通过** | 已装模拟器，登录到聊天页 |
| V9 | 复用空闲连接；确认尚未提交时重连并发送；上游会话内失败时停止 | **部分覆盖** | 已验证借来的连接在提交前已关闭时可替换。写入尝试后失去回执属于结果未知，当前实现报告失败。正常连录探针只证明复用命中。 |
| V10 | 已保存的设备身份被拒后重新注册，并限制更换频率 | **离线通过，真实上游待验** | 握手拒绝后重建身份并重试一次；一小时最多更换一次。 |
| V11 | 本段录音完整重放，保留先前草稿 | **原要求未满足** | 当前实现保留先前草稿，失败后不会重交音频。捕获层单测覆盖取消和失败后的行为。 |
| E0 | 原生模块按录音 ID 开始编码及释放 | **模拟器通过** | Android API 36 的真实 MediaCodec 编码合成 PCM，校验尾帧、取消和旧 ID 隔离。 |
| E1 | 聊天直连入口从冷启动建立本段原生编码会话 | **离线通过** | 实际捕获入口使用按 ID 限制产包的编码器替身，冷启动首帧产包；覆盖并行启动和取消清理。 |
| E2 | 已存 device 握手失败后重建，限制频率 | **离线通过** | 首次握手拒绝后更换身份并重试，验证一小时限频、超时不重试及再次失败。 |
| A1 | Android 聊天入口用麦克风取得定稿 | **未通过端到端验收** | 依赖 E1。探针用的是预编码音频，不能证明设备上的采音、编码和识别在同一段录音内全部成功。 |
| A2 | 五用户并发 | 受控识别服务两轮通过，真实上游并发待验 | 三个 Android 聊天输入实例和两个 Web 会话 |
| A3 | 真机录音路由与体感耗时 | 待验 | 需真机与耳机 |

### 2026-12-04 边界复核

独立原生探针使用工作区的 Kotlin 模块，Expo 注册桥与数组桥使用替身。在 Android API 36 模拟器上，70 毫秒的合成 PCM 经编码和结束刷新共得到 4 个非空 Opus 包；只有 117 个采样的短段在结束时得到 1 个包。替换会话后，旧 ID 的写入和关闭不影响新段。此项仅覆盖 E0。

随后在 Android 模拟器上通过实际 Expo 桥重复 8 轮“取消正在启动的编码器，立即开启下一段”，每轮向新会话注入 12 帧合成 PCM，共收齐 96 个预期 Opus 包。正常应用包 `492abbca` 已验证签名、安装和冷启动。模拟器的编码结果覆盖 E0，真机麦克风、厂商握手和定稿仍按 A1 单独验收。

在仓库根目录运行 `node --test apps/mobile/src/media/direct/encoder-start.test.mjs apps/mobile/src/media/direct/encoder-identity.test.mjs` 可独立复核 E1 和 E2，均不访问网络。`capture.test.mjs` 另覆盖定稿、取消和错误保留。

`e9c5c324` 验收包的 SHA-256 与交接记录一致，Android v2 签名校验通过。该提交的聊天录音路径向原生编码器写入 PCM 时，编码器没有本段对应的活动会话。按 Kotlin 模块的契约模拟后，有麦克风输入仍会得到零个 Opus 包。当前源码会在本地明确报告编码失败。两条渠道的探针结果只覆盖预编码音频，真机聊天入口仍待取得首个有效音频包和完整定稿。

另已验证录音回调中的 512 个单声道采样能够完整保留，定稿期间取消会阻止迟到错误再次发起识别。豆包会话提前结束时，应立即停录并将已识别文字保留为草稿，错误提示独立显示。复现用例覆盖上游在最后一帧之后、松手之前结束，以及用户继续说话两种时序，均应发送零条聊天消息。退出当前账号或关闭语音时会清理属于该录音上下文的空闲连接。聊天区的手势和键盘行为见[移动端说明](mobile-runtime.md)。

在仓库根目录运行以下离线用例，可以复核提前结束、松手发送、草稿和麦克风释放。

```sh
node --test apps/mobile/src/media/direct/failure-mapping.test.mjs apps/mobile/src/media/direct/capture.test.mjs apps/mobile/src/media/useVoiceComposer.test.mjs apps/mobile/src/composer/chat-composer-speech.test.mjs
```

同组用例覆盖原生启动尚未返回时交付首个音频回调、单次编码返回 25 帧时按序发送、编码器持续阻塞时限制未处理 PCM，以及听写停止后的即时编辑。停麦后若用户取消该段，迟到的编码尾包会被丢弃。站内转发的 `TestStreamQueueRecoversFromTemporaryUpstreamStall` 用每 20 ms 一帧的输入验证上游暂停 4.3 秒后按序收齐 240 个 Opus 包，且用量只记录一次。客户端离线测试覆盖连接建立期间积攒 500 ms 音频后追上实时录音的过程。

握手阶段的上游拒绝触发身份更换；权限、断网和超时不触发。现行失败处理以[语音服务契约](speech-api.md#android-直连)和下方 2.G 为准。

## 2. 你只需要验这几件事

按重要性排序。前两项是交接文档的硬性完成标准。

### A. 五个账号并发转写（交接文档第 4 节第一行）

五个人在同一时段各自按住说话，每人读一句独特的普通话短句。可用三台 Android 加两个 Web 会话，原生和 Web 各占一部分，然后换到另一个渠道复测一次。

预期：五人都拿到自己的完整文字，开头结尾清晰可辨，原有草稿没丢，没有串号或重复发送。

### B. 音频路径（交接文档第 4 节第二行）

在测试实例上同时保留后端访问记录。Android 直连录音期间，DEEIX 侧应为：**零次 ASR 会话创建、零次录音上传、零个 Android ASR 音频帧**；Web 会话照常出现本站转发记录。

这一项是「直连真的直连」的唯一硬证据，自动化只能证明代码没调用，只有抓真实请求才能证明。

### C. 失败与恢复（交接文档第 4 节第三行）

按下后极短说一句就松手；再测上滑取消；再测断网、拒绝麦克风、切后台回来。

预期：快速松手能转写已录部分；取消不出字；失败有明确提示且下次可重录；**这些录音都没有被改发到 DEEIX**。

### D. 录音设备与体感（交接文档第 4 节第四行）

至少一台手机，分别用内置麦克风和可用耳机。记录按下、首个本机音频帧、识别连接就绪、首个可见文字、松手和定稿的时间。冷启动与连续录第二段分别测量。

### E. 升级旧站点

分别从旧设置 `android_direct=false` 和 `true` 升级。两种情况下，管理员原选的渠道和收费状态均应保留。新 App 连接未更新的站点时，如果这两条渠道缺少路由，录音应提示更新，本站应收到零个转发会话。

### F. 计费互斥

分别选微信和豆包。关闭 `charge_asr` 应返回 `direct`，App 的音频只发厂商；开启应返回 `relay`，App 通过本站会话转写。Web 在两种设置下都应使用本站会话。App 获得收费路由后、建立转发会话前关闭收费，应在上传前被拒绝并刷新路由。

### G. 连接复用与失败提示

**复用**：连续说两段，第二段应在按下时立刻进入录音态（没有握手等待）。隔两分钟再说一段，应照常走冷启动但同样出字。

微信重新建连时会在密钥交换中提交已保存的 UIN。`reuse.test.mjs` 用超过 32 位的 UIN 验证完整编码和启动识别。已有设备身份可继续使用。

**失败提示**：用受控服务返回握手拒绝、限流、断网或识别中断。核对对应提示和草稿保留情况。两条直连渠道都应停止本段，保留设备身份，本站应收到零个转发会话。

## 3. 自动化怎么跑

```sh
node --test "apps/mobile/src/**/*.test.mjs"
corepack pnpm --filter @deeix/mobile check
node --test apps/web/scripts/test-speech-input.mjs
cd backend && go test ./internal/application/speech ./internal/transport/http/speech ./internal/app
cd backend && go test -race ./internal/application/speech ./internal/transport/http/speech ./internal/app
```

本轮移动端离线回归通过；Web 语音及后端结果见交付时的历史记录。

连真实上游的探针在 `apps/mobile/src/media/direct/probe/`。跑之前需要 `Temp/probe16k.pcm`（16 kHz 单声道原始 PCM，约 3.8 秒普通话）。`probe-transcribe.mjs` 测微信，会连录两次以覆盖复用；`probe-doubao.mjs` 测豆包。两者都打印最终文字，直接连厂商、不经过 DEEIX。

复用的实测基线：冷启动握手 626 ms，复用后 `ready` 为 0 ms，两次文字一致。豆包 ready 697 ms、定稿 864 ms，三次中间快照收敛到最后一句。

## 4. 达成情况逐条对照

| 交接文档要求 | 状态 |
| --- | --- |
| Android 选 `wetype`/`doubao-ime` 时直连，用户无需装输入法 | 已实现；不需要装输入法 |
| Web 与 DeepSeek 继续走现有链路 | 未改动 |
| 保留统一选渠道、单次时限、草稿与文字发送 | 未改动 |
| 原生麦克风路由沿用现有策略 | 未改动 |
| 直连期间零会话、零上传、零音频帧 | 测试断言通过，待真机抓包复核（B） |
| 分支在开会话前选定，不先开响应再换地址 | 已实现，见 `speech-input-route.ts` 的 `selectSpeechInput` |
| 授权若需 DEEIX 用独立无音频请求 | 不需要：设备身份存本机，登录令牌不出 DEEIX |
| 上游失败明确报错、保留草稿、不静默改发 | 已实现并测试 |
| 管理员可关闭，只对下一段生效 | 已实现 |
| 录音上限取站点与上游较小值 | 站点上限生效，厂商无已知硬上限 |
| 空音频、空定稿、上游报错可区分 | 已区分 |
| 取消/切会话/切账号/切后台终止上游并释放 | 已实现，`dispose` 可重复调用 |
| 迟到结果不写新会话 | 每段尝试独立连接与缓冲 |
| 日志只含阶段/耗时/随机号/脱敏错误码 | 协议层不打印音频、文字、令牌 |
| 中间结果替换本段、最终只提交一次 | 已实现，`finish()` 是唯一提交点 |
| 五个账号并发、路径、失败、体感 | 待验（2.A–2.D） |

## 5. 关键实现位置

- 协议与密码学：`apps/mobile/src/media/direct/{bytes,proto,snappy,aes,curve,wetype-keys}.ts`，MD5/SHA-256 内嵌于 `wetype.ts`。
- 渠道状态机：`direct/wetype.ts`、`direct/doubao.ts`。
- 录音适配（重采样、Opus、背压、限长与回收）：`direct/capture.ts`。
- 设备身份持久化：`direct/identity.ts`。
- 空闲连接池：`direct/warm-pool.ts`，出口在 `media/android-direct-capture.ts` 的 `releaseWarmedDirect`。
- 路由与转发票据回收见 `apps/mobile/src/media/speech-input-route.ts`，共用的 Android 编码会话见 `apps/mobile/src/media/opus-session.ts`。
- 服务端路由和转发会话准入均使用 `application/speech/service.go` 的 `androidInputTransport`。
- 文档：[speech-api.md](speech-api.md#android-直连)、[speech-settings.md](speech-settings.md)、[apps/mobile/README.md](../apps/mobile/README.md)。

## 6. 已知未验的部分

### 6.1 模拟器里的长按手势

APK 已安装并登录成功，模拟器可进入「按住说话」模式。交付时和后续复验都未在该 APK 取得完整的麦克风录音与回填记录。Node 探针不经过原生手势、麦克风和编码器；模拟器断线的原因以及真机表现尚未确认。

若要用模拟器自测，建议改用 debug 包并打开 Metro，触摸注入会更容易观察。

### 6.2 五用户并发

本地并发核验使用五个独立测试身份，设备麦克风和厂商识别均以可控输入替代。使用五个实际账号走真实上游属于另一项验收。

### 6.3 真机路由与耗时

有线/USB/蓝牙耳机的实际选择、按下到首帧与松手到定稿的耗时，只能在真机上量。

### 6.4 长录音与弱网

接近 120 秒的录音、明显弱网下的背压表现没有实测。代码上缓冲上限为连接就绪前 20 秒 PCM、编码队列 24 帧，超限报错而不静默丢音。

### 6.5 Windows 上的既有失败

`backend/internal/infra/config` 的 `local_test.go` 在 Windows 因文件权限不是 POSIX 0600 失败，与本次改动无关（该文件未改）。

## 7. 上游事实备忘

以下常量与字节均已和服务端 Go 适配器逐项核对，并由 `wetype-compat.test.mjs` 常驻断言。

- 微信：`wss://wetype.weixin.qq.com/`，`wxws_pb` 子协议，secp128r1 ECDH，**AES-256-ECB**（不是 CBC），Snappy，首包 `#!OPUS_RAW_V1` + `2,1,0`，每批最多 6 个长度前缀 Opus 帧，定稿优先 `polished` 纠错。
- 豆包：先注册取 `device_id`，再连 `frontier-audio-ime-ws.doubao.com`，需 `Proto-Version: v2` 与 `X-Custom-Keepalive`，首包 `StartTask` 会先回一次可忽略的 `StartTaskExpected`，音频首帧 `kind=1` 其余 `kind=3`，结束发 `FinishSession`。

排查时的两个坑：Node 内置 WebSocket 会**静默丢弃**构造函数的 headers（`ws` 不会），protobuf 帧必须以独立 `ArrayBuffer` 发送否则被当文本帧。

改动集中在 `direct/` 下的两个状态机与 `wetype-compat.test.mjs`，两处都有对应的回归。
