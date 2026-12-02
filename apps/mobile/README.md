# Android 客户端

手机和平板共用一个 Expo / React Native 应用。首次运行连接 `https://deeix.asaiyume.com`。可在登录页点「切换域名」连接另一套部署，使用该实例已有的账号登录。Web 与 App 在同一服务端读写对话、分支、附件和账单。

## 开发与构建

在仓库根目录使用项目固定的 pnpm 和 JDK 17。安装 Android SDK Platform 36、Build Tools 36.1.0、NDK 27.1.12297006 和 Platform Tools，并将 `ANDROID_HOME` 指向 Android SDK 目录。

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @deeix/mobile check
```

Windows 上先启用系统长路径并安装 Android SDK 中的 CMake 4.1.2。该版本自带支持长路径的 Ninja 1.12.1。执行 `corepack pnpm --filter @deeix/mobile android:prebuild` 生成 Android 工程，然后在 `apps/mobile/android/local.properties` 中设置 `cmake.dir=C:/Android/Sdk/cmake/4.1.2`。将示例改成 SDK 中实际的 CMake 目录，路径用正斜杠。

```sh
corepack pnpm --filter @deeix/mobile android:apk
```

安装包位于 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`，包含离线 JavaScript 包和富文本阅读资源。本地构建使用测试签名，商店发布需要发行方自己的签名。开发调试使用 `corepack pnpm --filter @deeix/mobile android`。本地测试服务可用 `adb reverse tcp:端口 tcp:端口` 映射，并在登录页填写 API 的回环地址。

Android 主窗口和应用弹窗都使用 `AndroidSystemBars`，让页面背景延伸到系统栏下，并按页面明暗调节图标对比度。底部手势指示条由系统绘制，Android 7.0/7.1 保留深色衬底以衬托白色三键。纯色页面把实际底色传给 `backgroundColor`，透明弹窗的系统栏区域随弹窗内容合成。需要避让键盘的页面应将该组件放在固定外框中，在内层消费 `onKeyboardInset` 返回的 dp 值。该值扣除了系统已通过调整窗口和导航栏安全区避让的高度。

## 功能边界

- 原生界面负责账号登录、会话列表、聊天与分支、模型参数、指令引用、相机、文件选择、录音和系统分享。手机使用可收起的左栏，平板根据当前窗口宽度布置侧栏，分屏时随窗口调整。
- 轻点会话标题可原位改名，长按标题或侧栏中的会话可打开操作菜单。每条消息的时间按北京时区显示，轻点可查看精确到秒的日期和时间。星形按钮展示该次回复的模型、用量、费用和首次延迟。
- 首次登录设置、用户设置、管理员后台、文件、知识库、指令库和项目使用原生页面，直接访问当前实例的 API。返回原对话时保留草稿及正在接收的回复。管理员入口按账号角色显示，页面选项同时受实例功能开关或账号权限控制。
- 文件库支持系统文件选择、上传、原生图片及文本预览、提取文本和系统分享。完整富文本阅读器使用本地 WebView，关闭时卸载视图。图表资源随安装包分发，可离线打开。进程内存测量见 [Android 运行与同步](../../docs/mobile-runtime.md)。
- 原生宿主管理短期会话和续期，refresh token 按实例存入系统安全存储。`packages/api-contract` 提供服务端类型，`packages/core` 提供设置目录、账号策略、会话恢复、NDJSON 事件解码、模型简称和账单解析。费用明细读取历史结算快照。
- 第三方登录使用系统授权会话，充值和订阅收银台使用 Android Custom Tabs 或 iOS Safari 控制器。关闭即回到原页面。收银台回程由服务端的 `PUBLIC_API_BASE_URL` 提供，App 按实例和账号恢复付款记录。继续付款沿用原订单，状态和入账以服务端收到的验签通知为准。移动端付款需服务端同时提供 `/api/v1/billing/payments/mobile-checkout/:attempt` 和 `/api/v1/billing/payments/mobile-return/:attempt`。
- Stripe Webhook 需订阅 `checkout.session.completed`、`checkout.session.expired`、`checkout.session.async_payment_succeeded` 和 `checkout.session.async_payment_failed`。已打开的 Stripe 收银台到期后仍可查账，直到渠道确认最终状态。易支付通过原订单号继续付款，收银台的取消行为由具体网关决定。
- 外观沿用 Web 的八种配色和明暗模式。在 App 设置页更换外观后，聊天与输入栏使用同一组颜色。更新 Web 主题后运行 `node apps/mobile/src/theme/extract-web-palette.mjs` 更新原生色值，追加 `--check` 可核对两端的一致性。
- 普通对话遵循 Web 的「保留对话草稿」设置。已输入的文字与已上传附件的文件引用按实例、账号和会话存在本机，新对话可按项目保留草稿。成功发送或移除附件后清理相应草稿。临时对话只保存在内存，系统回收前尚未上传的本地附件需重新选择。
- 加载对话期间切换模型，以用户的选择为准。Web 和 App 同时编辑同一标题或正文时，提交会核对编辑开始时的值。冲突时显示当前值并保留草稿，用户可以保留当前值，也可以基于当前值再次保存草稿。
- 思考和工具按事件顺序显示在回复正文上方，可逐步展开。搜索结果按站点合并，点击站点查看各篇原文。网页读取、命令、代码和图片生成在各自步骤中显示内容。展开已保存的单个工具步骤时按需加载其详细输入输出，临时对话直接使用当次事件中的数据。
- 服务端语音能力取决于实例配置，系统识别取决于设备服务。详见[语音接口](../../docs/speech-api.md)。iOS 工程配置保留平板支持，当前交付面向 Android。
- 空输入栏和语音模式均可按住说话。松手转写并发送一条语音文本消息，上移取消。已有草稿和附件保留，未发送的转写追加到当前草稿。录音条复用系统识别或录音采样的电平，切换会话、实例或离开聊天页时结束录音。

## 相机、拍题与题库

- 「相机」可拍照、长按录像或从相册选择。实例管理员在「图像理解」中为拍照建议选择支持图片输入的聊天模型后，照片预览可显示基于图片内容的建议，用户自行选择和提交。
- 「拍题」可拍摄或导入最多六页，选中、补画或调整题框。图像理解可辅助定位，仍可手动选择题框或按题号发起 AI 解答。AI 可解答单题或整页，使用当前对话中选定的支持图片输入的聊天模型，结果在拍题页查看。选中答案后可带题目与解答回对话追问。
- 移动云盘题库在拍题页单独绑定。选择「查题库」后，App 把当前选区的裁图发送给移动云盘，返回候选原题、答案和解析。通过系统文件选择器导入 JSON 授权文件，凭据按 DEEIX 实例和账号保存在系统安全存储。授权失效时重新导入，可从题库页解除绑定。AI 解答独立使用当前 DEEIX 实例。

图像分析与图片附件的接口边界见 [图片输入与附件修订](../../docs/image-input-pipeline.md#相机图像理解与拍题)。
