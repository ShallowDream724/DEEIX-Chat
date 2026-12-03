# Android 语音直连交付

对应[交接文档](mobile-speech-direct-handoff.md)。验收步骤见[验收文档](mobile-speech-direct-acceptance.md)，本文只讲改了什么、怎么回退、以及风险在哪。

## 1. 一句话

管理员在豆包或微信渠道打开 `android_direct` 后，Android 直接用设备麦克风连厂商的输入法在线接入并拿定稿，录音不经 DEEIX；Web、DeepSeek 和旧版 App 照旧走转发。上游失败只报错并保留草稿，不改发。

## 2. 改动清单

### 客户端（新增）

`apps/mobile/src/media/direct/`

| 文件 | 职责 |
| --- | --- |
| `bytes.ts` | 字节与大数工具 |
| `proto.ts` | 自定义 protobuf 帧读写，带长度与字段数上限 |
| `snappy.ts` | Snappy 块格式，编码只出字面量，解码支持全部四种 tag |
| `aes.ts` | AES-ECB + PKCS#7，支持 128/192/256 位 |
| `curve.ts` | secp128r1 仿射点运算，含单位元特判 |
| `wetype-keys.ts` | 握手密钥对与共享密钥 |
| `transport.ts` | 渠道契约与发送包装 |
| `socket.ts` | WebSocket 封装，分流文本 JSON 与二进制 protobuf |
| `socket-node.ts` | Node 侧的 header 工厂（内置 WebSocket 会丢 headers） |
| `wetype.ts` | 微信状态机，含 MD5/SHA-256 |
| `doubao.ts` | 豆包状态机 |
| `capture.ts` | `VoiceCapture` 适配：重采样、Opus、背压、限长、回收、判拒重放 |
| `identity.ts` | 设备身份存 SecureStore，含替换策略与节流 |
| `rejection.ts` | 判拒条件与两种提示文案 |
| `warm-pool.ts` | 空闲连接池，让下一段跳过握手 |
| `probe/` | 连真实上游的探针脚本，不参与打包 |

`android-direct-capture.ts` 从空注册表改为真实工厂，并导出 `releaseWarmedDirect()` 供进后台时释放连接。

### 客户端（修改）

`useVoiceComposer.ts`：
- `selectInput` 产出 `direct` 分支，`start` 在该分支下不再调用 `openSpeechSession`。
- 每段尝试用独立 UUID。
- 中间快照经 `onSnapshot` 上屏，最终文本仍只由 `finish()` 提交一次。
- 重新解析出的渠道与已开始的采音方式不同时报 `speech.input_provider_changed`。
- `retire` 清空快照。
- App 退到非活跃状态时释放空闲连接。

`speech-service.ts`：`SpeechCapabilities.asr[]` 增加可选 `android_transport`。

### 服务端

- `domain/speech/types.go`：`Capability` 增加 `AndroidTransport`。
- `application/speech/service.go`：`Capabilities()` 在「开关开 + 渠道是豆包或微信 + `charge_asr` 关」时下发 `direct`；其余情形不下发。
- `infra/config/speech.go`、`application/speech/service.go`：增加 `AndroidDirect`、`ChargeASR` 字段。
- `settings/registry_speech.go`：新增 `speech.android_direct`，默认 `false`。
- `app/speech.go`：把两个字段接进服务配置。

### 文档

`speech-api.md` 新增「Android 直连」一节；`speech-settings.md` 记录开关与计费互斥；`apps/mobile/README.md` 说明实现位置。

## 3. 三个端侧设计点

### 3.1 连接复用

微信握手约 400–600 毫秒，正好落在「按下到开麦」之间。干净定稿后把连接连同共享密钥留在 `warm-pool.ts` 里，下一段直接借用，`ready` 立即完成。实测冷启动 626 ms、复用 0 ms，两次文本一致。

约束：

- **单槽 + 60 秒 TTL**。多槽需要存活探测才能选，录音间隔又远大于收益。
- **按「渠道 + 站点 + 账号」分槽**。密钥和 UIN 属于单个用户，跨账号借用会串。
- **失败重连一次，重发同一批**。池里的连接可能已被对端关闭，只有首个请求会暴露。请求体是工厂而非字节：重连会换共享密钥，重发必须重新加密。
- **任务号随连接递增**。对端按连接记 task，从 1 重来会撞号。
- **取消和失败都不留连接**，对端状态未知；App 进后台一律清空。
- **只对微信做**。豆包是「先注册再连」，握手本身含一次 HTTP，且首包必收一次可忽略的 `StartTaskExpected`，复用的收益与复杂度不划算。

### 3.2 设备被拒后换设备重放

上游按设备限流时会拒识。这时换新设备、开新会话，把**已编码的 Opus 帧**整段重放，用户不必重说。

判拒要三道同时满足，否则普通网络抖动也会白烧一个设备：

1. 是厂商明确拒绝（`REJECTED`），不是超时、断连或「没听清」；
2. 本次尝试一个字都没产出——已有部分文字说明设备是被接受的；
3. 替换节流未生效，`identity.ts` 限制每小时最多换一次。

重放不重复文字：新 transport 的 `sentences`/`current`/`sequence`/全部归零，重放前只清**本段**预览（`onSnapshot('')`），草稿里更早的听写不动。节流命中时不重放，只把提示换成「请稍后再说一次」，两种文案不同，界面不会假称已换设备。

保帧选 Opus 而非 PCM：约 800 B/s，120 秒约 100 KB；PCM 同等时长是 3.84 MB，1800 秒上限下是 57 MB，还要避开 `codec.finish()` 之后再编码。代价是 1500 帧（30 秒）封顶，超出部分不重放。

### 3.3 定稿等待

松手后的等待按帧数放大：`10s + 帧数 × 20ms / 10`，封顶 60 秒。上限同时限制住一个卡死的上游。

## 4. 为什么直连和站内计费互斥

直连不经过 `CreateSession`，预留与实际毫秒结算都不发生，开着 `charge_asr` 会让账本缺这批用量。第一版选择「收费时不直连」，不做客户端自报时长的补记。

要改成就地记费，需要上游可验证的用量凭据，目前两家都不提供。

## 5. 回退方式

按成本从低到高：

1. **只关直连**：管理 → 语音，关掉 `android_direct`。下一段录音即回转发，无需发版。
2. **关掉整条链路**：切渠道到 `browser` 或 `deepseek`。
3. **撤代码**：`direct/` 是独立目录，删掉后把 `android-direct-capture.ts` 恢复为空注册表（连 `releaseWarmedDirect` 一起）、`selectInput` 去掉 direct 分支即可，其余文件互不影响。服务端五个改动点都是追加字段，旧客户端不读。
4. **改指向上游**：地址与协议参数在 `wetype.ts`、`doubao.ts` 顶部常量，不依赖后端下发。

## 6. 待决策项与现行取向

`mobile-speech-direct-open-decisions.md` 的 D1/D3/D4/D5 按倾向 A/A/C/A 落地。若复核改选：

- 改 D3 为原生实现：`aes.ts`、`curve.ts` 整体移入 Kotlin，`transport.ts` 契约不变，`socket-node.ts` 可随之简化。
- 改 D4 为服务端下发：只替换 `identity.ts`，`DirectIdentity` 已是 `{ deviceID, uin? }`。
- 改 D2 为失败回退转发：在 `capture.ts` 的握手阶段加一次中继重试，同时放宽「零上传」断言。
- 改 D13 为按渠道独立上限：`Capabilities()` 里按渠道取值，客户端 `limitDuration` 已取两者较小值。

## 7. 风险

- **上游地址会变**。两家的接入面不承诺稳定，改了就坏在 `wetype.ts`/`doubao.ts`。`wetype-compat.test.mjs` 先把常量钉死，变的时候测试先红，定位面很小。
- **复用依赖对端不踢空闲连接**。对端若在 60 秒内主动断开，只会多花一次重连；`reuse.test.mjs` 覆盖了这条路径。
- **身份被拒即卡住**：已按「换设备 + 重放」处理，但节流窗口内再被拒就只能提示稍后再说。
- **保留帧占用内存**：上限 1500 帧、约 1.2 MB；超长录音的重放只覆盖前 30 秒。
- **计费空窗**：开着收费就没有直连，是刻意取舍而非缺陷。
- **模拟器长按注入不稳**：只影响自测体验，不影响真机。

## 8. 上游事实备忘

`wetype.ts` 与 `doubao.ts` 顶部的每个常量都在 `wetype-compat.test.mjs` 里有对应断言，改动前先看那份测试。微信链路是 `wss://wetype.weixin.qq.com/` + `wxws_pb`，secp128r1 ECDH 后 **AES-256-ECB**（不是 CBC）+ Snappy，首包 `#!OPUS_RAW_V1` 加 `2,1,0`，每批最多 6 帧，定稿取 `polished`。豆包先注册取 `device_id` 再连 `frontier-audio-ime-ws.doubao.com`，需 `Proto-Version: v2` 与 `X-Custom-Keepalive`，首包会收到一次可忽略的 `StartTaskExpected`。

排查两个坑：Node 内置 WebSocket 静默丢弃 headers 参数（`ws` 不会）；protobuf 帧必须用独立 `ArrayBuffer` 发送，否则被当文本帧。
