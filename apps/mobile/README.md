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

安装包位于 `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`，包含离线 JavaScript 包和富文本阅读资源。本地构建使用测试签名，商店发布需要发行方自己的签名。开发调试使用 `corepack pnpm --filter @deeix/mobile android`。本地测试服务可用 `adb reverse tcp:端口 tcp:端口` 映射，并在登录页填写回环地址。复用页面需要该地址同时提供 Web 静态资源和 API。

Android 窗口通过 `AndroidSystemBars` 按页面背景更新系统栏图标。Android 7.0/7.1 的白色三键使用深色导航栏衬底。需要避让键盘的页面将该组件放在固定外框容器中，并在容器内部消费 `onKeyboardInset` 返回的 dp 值。该值是系统调整窗口后仍被键盘遮挡的高度，已扣除常驻的底部系统栏区域。

## 功能边界

- 原生界面负责账号登录、会话列表、聊天与分支、模型参数、指令引用、相机、文件选择、录音和系统分享。手机使用可收起的左栏，平板根据当前窗口宽度布置侧栏，分屏时随窗口调整。
- 设置、管理员面板、文件与高级 Web 功能沿用当前实例已部署的响应式页面。宿主只为受信实例提供短期会话，refresh token 按实例保存在系统安全存储。交互式内容与账号工作区使用不同的 WebView。
- `packages/api-contract` 提供服务端类型，`packages/core` 提供会话恢复、NDJSON 事件解码、模型简称和账单解析。费用明细读取历史结算快照。
- 外观沿用 Web 的八种配色和明暗模式。在 App 设置页更换外观后，聊天与输入栏使用同一组颜色。更新 Web 主题后运行 `node apps/mobile/src/theme/extract-web-palette.mjs` 更新原生色值，追加 `--check` 可核对两端的一致性。
- 普通对话遵循 Web 的「保留对话草稿」设置。已输入的文字与已上传附件的文件引用按实例、账号和会话存在本机。成功发送或移除附件后清理相应草稿。临时对话只保存在内存；系统回收前尚未上传的本地附件需重新选择。
- 拍题使用当前实例上支持图片的模型。服务端语音能力取决于实例配置，系统识别取决于设备服务。详见[语音接口](../../docs/speech-api.md)。iOS 工程配置保留平板支持，当前交付面向 Android。
