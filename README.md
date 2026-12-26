# Juitar

Juitar 是一款面向真实吉他练琴场景的**本地优先（Local-First）离线手机谱夹与练习工作台**：打开即回到上次谱面锚点，支持多图、长 PDF、AlphaTex、MusicXML 与 Guitar Pro 谱面，提供低干扰谱架阅读、双手离屏滚谱、真实小节 A–B 循环慢练、跨设备可验证备份恢复与 Android 深度系统集成。

## 核心能力

- **精准阅读与零漂移定位**：支持长 PDF 真实内页索引（`1..N`）、窗口化按需渲染与高清画布回收、相对位置锚点（旋屏/缩放/重排/删页/冷重启不漂移）、连续与分页双模式、浅色暖纸面 / 深色护眼 / 低光护谱三态主题与标准/大字字号。
- **独创练琴增强**：单条**续练胶囊**（一键直达上次难点或隔天片段）、**难点热区回放**（页边低调热区标示真实高频回练位置，不虚构掌握度评分）、**翻页预备跑道**（提前预看下一页头部并支持一键翻页）、**练习会话收尾卡**与**同曲多版本标识**（排练快速区分 Standard / Capo / 格式）。
- **双手离屏与真实跟谱播放**：支持拿琴倒数自动滚谱（手动触控/滚轮即时让位防争抢）、沉浸演出模式（Android 返回键优先退出沉浸）、真实原速与倍率表达（严禁固定 90 BPM 换算）、真实小节/tick 映射与变速/变拍号/反复记号 A–B 循环、预备拍/节拍器/逐轮提速、多音轨静音与独奏、冷启动绝不自动出声。
- **数据一致性与可带走备份**：`schemaVersion: 3` 原子迁移回滚、跨曲快切防串写锁、共享 Blob 引用计数回收站与删除一键撤销、Android 系统 SAF 真实导出（取消不谎报成功）与含原始文件 SHA-256 校验的 ZIP 恢复（兼容旧版 ZIP、缺文件部分恢复、损坏拒绝、重名隔离、路径与 XSS 净化、配额不足回滚）。
- **首次无痛上手**：内置原创无版权短练习《换把分解和弦短练（示例）》，提供教学目的、指法提示、练法步骤与自检方法，与个人曲库清晰分离，可随时跳过进入纯空库或一键恢复。

## 快速开始

```powershell
npm install
npm run dev -- --host 127.0.0.1
```

访问 `http://127.0.0.1:5173/`（请勿直接双击 `file://` 打开 HTML；离线 alphaTab / PDF.js worker 需要 HTTP 或 Android WebView 资产拦截服务）。

## 当前代码结构

```text
index.html                         单页入口与离线回退提示
src/
├── app/
│   ├── bootstrap.ts               真实运行入口：离线库按需加载与工作台挂载
│   ├── workspace.ts               核心谱架、曲库、笔记、播放与交互协调
│   └── workspace.integration.test.ts
├── domain/
│   ├── model.ts                   schemaVersion 3 数据模型与原创示例定义
│   └── migrations.ts              旧存储无损迁移、备份快照与失败回滚
├── services/
│   ├── pdfIndexService.ts         PDF 真实内页 1..N 逻辑分页索引
│   ├── pdfRenderManager.ts        可见窗口按需渲染与远页画布回收
│   ├── positionAnchorService.ts   相对位置锚点采样与旋屏/缩放恢复
│   ├── pageOrderService.ts        自然排序、谱页重排/删页、曲库筛选与热区
│   ├── autoScrollService.ts       拿琴倒数自动滚谱与手动介入让位状态机
│   ├── playbackService.ts         alphaTab 真实播放器、BPM/倍率、小节 tick 与多页独占隔离
│   ├── practiceSegmentService.ts  A–B 练习片段持久化与隔天续练上下文
│   ├── backupService.ts           ZIP 打包/SHA-256 哈希清单、兼容恢复与异常保护
│   ├── consistencyService.ts      跨曲防串写提交、共享 Blob 保护与原子迁移
│   ├── onboardingService.ts       原创示例管理、收琴收尾卡与同曲多版本标识
│   ├── epochGuard.ts              songSwitchEpoch / renderEpoch 防过期回调串写
│   └── blobStore.ts               IndexedDB 本地二进制存储与孤儿清理
├── ui/icons.ts                    统一无 Emoji 矢量 SVG 图标集
└── style.css                      三态主题令牌、安全区布局与大字/可访问性样式
android-lite/                      Android WebView 容器（WindowInsets/SAF/Intent/离线资产）与隔离构建脚本
public/                            离线 alphaTab、PDF.js、fflate、Bravura 字体与 Sonivox SoundFont
```

## 常用验证与隔离构建命令

```powershell
# 单元测试（全部对应真实入口与核心模块）
npm run test

# TypeScript 类型检查 + Vite 生产构建（零警告）
npm run build

# 离线构建产物与发布保护检查
npm run verify:release
```

本地隔离测试 APK 构建与模拟器冒烟验证（使用 `com.juitar.app.dev` 与仓库外测试签名，**绝不覆盖 `release-apk/` 或触碰正式签名 `com.juitar.app`**）：

```powershell
$env:ANDROID_SDK_ROOT = 'D:\C-D\Android\SDK'
$env:JUITAR_KEYSTORE = '<仓库外测试 keystore 路径>'
$env:JUITAR_KEYSTORE_PASSWORD = '<测试 keystore 密码>'

powershell -ExecutionPolicy Bypass -File scripts/verify-all.ps1 `
  -Serial emulator-5554 `
  -ApplicationId com.juitar.app.dev `
  -VersionCode 27 `
  -VersionName 0.3.0-rc1.dev `
  -Output '<仓库外输出目录>\Juitar-v0.3.0-rc1-dev.apk'
```

## 延伸文档

- **[DEVELOPMENT.md](DEVELOPMENT.md)**：开发环境、模块化架构、离线依赖、Android 隔离构建与调试流程
- **[QUALITY_PLAN.md](QUALITY_PLAN.md)**：测试与验收矩阵、RC1 验证记录、隔离边界、已知限制与后续路线图
- **[PRODUCT_SHOWCASE.md](PRODUCT_SHOWCASE.md)**：产品设计规范、重构前后实测对比与演进记录
