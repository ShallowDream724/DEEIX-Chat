# Fish Audio S3 维护说明

修改 Fish Audio 朗读、朗读文本清洗或计划使用 S3 控制语法前先读本文。渠道配置见 [speech-settings.md](speech-settings.md)，接口见 [speech-api.md](speech-api.md)。

## 默认免费模型

站点只维护一个默认免费模型，其余型号由管理员直接填写 ID，不维护型号列表。当前默认 `s3-pro-free`，2026-12-04 起生效。

- Fish 2026-12-02 起把 `s2.1-pro-free` 转到 `s3-pro-free`，仍然免费；`s1` 于 2026-12-31 退役，之后按 `s3-pro` 计费。[更新日志](https://docs.fish.audio/developer-guide/getting-started/changelog)
- 官方接口对省略或无法识别的 `model` 请求头回落到付费的 `s2.1-pro`，因此默认值必须是 Fish 当前认可的免费型号。[合成接口](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech)
- `s3-pro-free` 不支持 `latency: "low"`，本站使用 `balanced`。免费额度按合理使用限制，具体阈值未公开。[定价与限流](https://docs.fish.audio/developer-guide/models-pricing/pricing-and-rate-limits)

更换默认免费模型时同时修改：后端 `config.DefaultFishAudioTTSModel`、网页 `DEFAULT_FISH_AUDIO_MODEL`、移动端管理配置的占位符，以及 `backend/internal/application/settings/speech_migration.go` 中把旧免费 ID 改写为新默认值的迁移。旧 ID 失效后会被 Fish 当作未知型号按付费模型计费，所以迁移连同管理员显式保存的旧免费 ID 一起改写；付费型号和网关自定义 ID 不动。

## 音色

Fish 只提供公共音色检索（`GET /model`，默认按 `score` 排序），没有型号目录，也没有“模型默认音色”接口。默认排序里几乎没有中文音色，且混有名人克隆。[音色列表](https://docs.fish.audio/api-reference/endpoint/model/list-models)

预设音色维护在 `apps/web/shared/lib/fish-voice-presets.ts`，网页和移动端共用。每种语言一款 Fish Official 发布的通用音色，作者 ID 为 `d8b0991f96b44e489422ca2ddf0bd31d`。加入时只核对了元数据（已训练、公开、未下架），没有逐个实测合成。管理员可以把公共库中任意音色的 32 位 ID 设为站点默认，用户可以覆盖。

## 语速

`prosody.speed` 接受 0.5–2.0，默认 1.0。本站提供五档：超慢 0.7、较慢 0.85、标准 1.0、较快 1.2、超快 1.5。超慢和超快只对 Fish 开放，其他渠道仍是三档。

## S3 控制语法

S3 会把以下文本当作控制指令，不会朗读出来。本站目前没有使用任何一项。[S3 控制](https://docs.fish.audio/developer-guide/models-pricing/models/s3-pro#control) · [精细控制](https://docs.fish.audio/developer-guide/core-features/fine-grained-control)

| 语法 | 作用 |
| --- | --- |
| `[任意文字]` | 表演指示，例如语气或动作，方括号内不朗读 |
| `<emphasis>` `<forceful>` `<stress>` `<slow>` `<fast>` `<soft>` `<whisper>` | 成对标签，只影响包住的文字。官方没有给出强度、嵌套规则，也不保证跨中英文生效 |
| `<\|speaker:N\|>` | 多说话人切换 |
| `<\|phoneme_start\|>…<\|phoneme_end\|>` | 指定读音，中英日音标写法不同 |

S3 忽略 `temperature`、`top_p`、`repetition_penalty`，自带 Markdown 清理和数字、公式、缩写的规范化，支持 68 种语言并按文本自动识别。混合语言文本不建议传 `language`。[S3 模型](https://docs.fish.audio/developer-guide/models-pricing/models/s3-pro) · [文本规范化](https://docs.fish.audio/features/text-to-speech#s3-pro-normalization)

## 对朗读文本清洗的约束

清洗在 `apps/web/features/chat/lib/speech-text.ts`，网页和移动端共用，回归测试在 `apps/web/scripts/test-speech-input.mjs`。后端 Fish 适配器（`backend/internal/infra/speech/fish.go` 的 `fishSpeechText`）再做一道兜底：把方括号换成空格、去掉控制语法，旧版客户端发来的文本也不会被 Fish 吞字。

- 不能有 ASCII 方括号到达上游，否则括号里的内容会被吞掉。`[Na+]`、`A[1]`、`[sic]` 这类内容保留文字，只去掉括号。
- 引用标记整体静音：`[1]`、`[2][3]`、`成立 [1]`、`**一致**[1]`，有普通引用时的 `[1, 2]` 和 `[3-5]`，`[1](url)`、`[[1]](url)`，`[citation:N]`，`【N†…】`，`cite…turn…` 原始标记，脚注 `[^x]`。`[0, 1]` 和 `第[12]条` 不算引用。末尾只有链接或引用定义的“参考资料”段整段不读。
- 只去掉成对的强调和删除线标记。`1~3天`、`2*3*4`、`snake_case` 和转义的 `\*` 保留。
- 行内代码按原文朗读，不参与链接、引用、HTML 和强调的改写。清洗先把代码段换成私用区占位符，最后还原。
- URL 只匹配 ASCII 字符，遇到全角标点或中文即结束，不吞后文。URL 正则不能加 `i` 标志：在 `/iu` 下 `s`、`k` 会折叠成非 ASCII 的 `ſ`、`K`。
- 只有符合标签语法的 `<…>` 才当作 HTML 去掉，`a<b 且 c>d` 这类比较照读。
- 助手正文里出现的 `<whisper>`、`<|…|>` 等控制语法不能原样传给 Fish，代码段里的也一样。
- 清洗必须保持线性：几百 KB 的回复不能出现回溯爆炸，回归测试里有对应的病态输入。

## 可能加入的标签

以下想法尚未实施，加入前需要用真实回复和音色实测：

1. 公式朗读包 `<slow>`，在没有专门的朗读改写模型前最有价值。
2. 引用块或代码提示用 `<soft>` 降低存在感。
3. 加粗改用 `<emphasis>`：加粗在模型回复里过于频繁，整段强调会让朗读变得生硬，暂不考虑。

未来如果接入专门改写朗读文本的小模型，标签和断句应由它统一生成，不在规则清洗里零散添加。
