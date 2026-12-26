# Juitar 开发环境与完整开发流程

本文档记录 Juitar 重构后的模块化源码架构、本地环境配置、日常开发、隔离测试 APK 构建、模拟器验证与发布保护边界。

## 1. 模块化运行时架构

真实运行入口为 `index.html` → `src/app/bootstrap.ts` → `src/app/workspace.ts`（旧单文件 `src/app.js`、`src/pdf-loader.js` 及未挂载的旧 Vue/Pinia 文件已于 R6 经零引用核实后彻底移除）：

- **域模型与迁移** (`src/domain/model.ts`, `src/domain/migrations.ts`)：统一 `schemaVersion: 3`，支持旧版 `localStorage` 与 v1/v2 ZIP 幂等兼容迁移，迁移前写入备份快照并在中途异常时自动回滚。
- **阅读与定位** (`pdfIndexService.ts`, `pdfRenderManager.ts`, `positionAnchorService.ts`, `pageOrderService.ts`, `autoScrollService.ts`)：
  - 多页 PDF 展开为真实内页 `1..N` 逻辑单元，仅渲染当前可见页及前后相邻页（`radius = 2`），远离视口的高清 canvas 主动释放并保留精确占位高度防止跳动；
  - 全部标记、笔记跳转与上次位置均基于相对锚点 `(songId, pageId, pdfPageNum, relY, relX)`，旋屏、缩放、大字模式、谱页重排/删页及冷重启均稳定恢复；
  - 拿琴倒数自动滚谱在检测到用户手势或滚轮时立即让位并暂停，提供一键恢复入口。
- **真实播放与隔天续练** (`playbackService.ts`, `practiceSegmentService.ts`)：
  - 基于 alphaTab `MidiTickLookup.masterBars` 的真实小节/tick 映射与真实原速/倍率控制（彻底消除固定 90 BPM 换算）；
  - 同曲多个结构化谱页 + 静态页共存时强制单活跃播放器独占，切换目标/静态页/切曲时立即停止并销毁旧实例；
  - 冷启动强制静默（`isPlaying === false`），点击续练胶囊或片段可一键还原 A–B 区间、速度倍率、预备拍与指法提醒。
- **数据一致、备份恢复与新手体验** (`backupService.ts`, `consistencyService.ts`, `onboardingService.ts`, `epochGuard.ts`, `blobStore.ts`)：
  - 每次备份 ZIP 写入原始文件 SHA-256 清单（`fileHashes`），导入时执行标识重映射、同名隔离（`（恢复）`）、缺失页部分恢复、损坏拒绝、路径穿越与 XSS 净化以及 `QuotaExceededError` 事务回滚；
  - 跨曲快切通过 `applySongEditById` 与 `songSwitchEpoch`/`renderEpoch` 防止异步回调串写；回收站通过引用计数保护共享 Blob 不被误删。
- **Android 原生外壳** (`android-lite/src/com/juitar/app/MainActivity.java`, `android-lite/AndroidManifest.xml`)：
  - 通过 `WebView` + `shouldInterceptRequest` 离线拦截 `https://appassets.androidplatform.net/assets/`（完整映射 `.mjs` → `text/javascript`、`.wasm`、`.woff2`、`.json` 等 MIME）；
  - 通过 `FrameLayout` + `OnApplyWindowInsetsListener` 同时处理 `systemBars() | displayCutout()` 与 `ime()`，保障 API 35+ Edge-to-Edge 状态栏不重叠且软键盘 `adjustResize` 完整推起输入区；
  - 提供 `ACTION_CREATE_DOCUMENT` SAF 备份导出桥接（返回 `saved` / `cancelled` / `error` 三态）、`EXTRA_ALLOW_MULTIPLE = true` 多文件选择、`ACTION_VIEW` / `ACTION_SEND` / `ACTION_SEND_MULTIPLE` 跨应用 `content://` 接收与 `FLAG_KEEP_SCREEN_ON` 屏幕常亮控制。

## 2. 开发工具链（仅在进程内按需配置）

| 工具 | 验证版本 / 说明 | 用途 |
|---|---|---|
| Node.js / npm | Node 24.x / npm 11.x | Vite、Vitest、发布验证脚本 |
| Vite / TypeScript / Vitest | Vite 8.x / TS 6.x / Vitest 4.x | 打包、类型检查、单元与集成测试 |
| JDK | JDK 21 LTS（`javac`、`keytool`） | 编译 `MainActivity.java` 与签名管理 |
| Android SDK | `platforms/android-37.0`、`build-tools/36.0.0`、`adb`、`emulator` | 隔离构建、签名验证与模拟器实测 |
| AVD | `Medium_Phone_API_37.0` | 固定回归模拟器 |

> 建议仅在当前 PowerShell 进程中临时设置 `JAVA_HOME`、`ANDROID_HOME`、`ANDROID_SDK_ROOT`，避免影响同机其他工具链（如 PlatformIO / ESP-IDF）。

## 3. 日常开发与测试

```powershell
# 启动开发服务
npm run dev -- --host 127.0.0.1

# 运行全部真实入口与核心模块单元测试
npm run test

# 类型检查与生产构建（须保持 0 警告）
npm run build

# 离线资产与防回归发布校验
npm run verify:release
```

## 4. 隔离测试 APK 构建与正式发布边界

为防止本地开发/测试污染正式安装包或覆盖正式用户数据，Juitar 严格区分两类构建目标：

| 维度 | 本地隔离测试构建（默认） | 正式发布构建（需明确授权） |
|---|---|---|
| Application ID | `com.juitar.app.dev`（`aapt2 --rename-manifest-package`） | `com.juitar.app` |
| 签名密钥 | 仓库外测试 keystore（通过 `JUITAR_KEYSTORE` 或 `-Keystore` 显式传入） | 独立正式发布 keystore（严禁入库或由测试脚本生成） |
| 输出路径 | 仓库外证据目录或 `android-lite/build/` | 正式归档路径（受保护，测试脚本禁止写入 `release-apk/`） |

单步构建隔离测试 APK：

```powershell
$env:JAVA_HOME = 'D:\jdk21\jdk-21.0.9'
$env:ANDROID_SDK_ROOT = 'D:\C-D\Android\SDK'
$env:JUITAR_KEYSTORE = '<out-of-repo-dev.keystore>'
$env:JUITAR_KEYSTORE_PASSWORD = '<password>'

powershell -ExecutionPolicy Bypass -File android-lite/build.ps1 `
  -SdkRoot $env:ANDROID_SDK_ROOT `
  -ApplicationId com.juitar.app.dev `
  -VersionCode 27 `
  -VersionName 0.3.0-rc1.dev `
  -Output '<out-of-repo-dir>\Juitar-v0.3.0-rc1-dev.apk'
```

一键全流程隔离验证（测试 → 构建 → 隔离 APK → 发布校验 → 指定序列号模拟器冒烟）：

```powershell
powershell -ExecutionPolicy Bypass -File scripts/verify-all.ps1 `
  -Serial emulator-5554 `
  -SdkRoot $env:ANDROID_SDK_ROOT `
  -Keystore $env:JUITAR_KEYSTORE `
  -KeystorePassword $env:JUITAR_KEYSTORE_PASSWORD `
  -ApplicationId com.juitar.app.dev `
  -VersionCode 27 `
  -VersionName 0.3.0-rc1.dev `
  -Output '<out-of-repo-dir>\Juitar-v0.3.0-rc1-dev.apk' `
  -Screenshot '<out-of-repo-dir>\android-smoke.png'
```

> 说明：`scripts/verify-all.ps1` 拒绝向 `release-apk/` 写入，且在缺少 `-Keystore` 或 `-Serial`（未加 `-SkipAndroidSmoke` 时）会明确报错退出，避免静默误选设备或误用正式密钥。真机脚本 `scripts/verify-real-device.ps1`（`npm run verify:device`）仅在获得设备授权后显式传入 `-Serial` 执行。

## 5. 常见问题与排查

- **直接双击 `dist/index.html` 提示需通过服务/APK 打开**：浏览器 `file://` 协议限制 ES Module 与 Worker 加载，请使用 `npm run dev` / `npm run preview` 或 Android APK。
- **Android WebView 日志排查**：使用 `adb -s <serial> logcat -T '<timestamp>' -s JuitarWeb '*:S'`（避免全局 `logcat -c` 清空其他调试上下文）。
- **多设备连接**：所有验证脚本均要求显式 `-Serial <id>`，不会在多设备下自动猜测首台设备。
