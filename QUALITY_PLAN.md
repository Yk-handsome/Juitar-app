# Juitar 质量规范、验收矩阵与后续路线图

## 1. 产品目标与核心质量标准

Juitar 是本地优先的离线手机吉他谱夹与练琴工具。核心体验闭环为：

**首次短练习上手 → 导入并整理多格式谱页 → 低干扰精准看谱与双手离屏 → 真实小节慢速循环与隔天续练 → 跨曲零串写数据保护 → 真实可带走备份与跨环境哈希校验恢复。**

## 2. 自动化与实测验证矩阵

### 第一层：真实入口与核心模块自动化测试（Vitest + Release Verify）

全部测试 100% 覆盖真实运行入口与有效模块（零死代码测试）：

- `src/app/workspace.integration.test.ts`：真实工作台挂载、导入、锚点与旋屏/切曲回归
- `src/domain/migrations.test.ts`：旧版存储迁移、备份快照、回滚与重复启动幂等
- `src/services/pdfIndexService.test.ts` & `pdfRenderManager.test.ts`：PDF 1..N 内页索引、可见窗口调度与远页画布回收
- `src/services/positionAnchorService.test.ts`：相对锚点换算与旋屏/缩放稳定定位
- `src/services/pageOrderService.test.ts`：自然排序、重排/删页锚点映射、标签筛选与难点热区
- `src/services/autoScrollService.test.ts`：拿琴倒数、手动介入让位、前后台暂停恢复
- `src/services/playbackService.test.ts` & `practiceSegmentService.test.ts`：60/90/120 BPM 原速与倍率、真实小节 tick 映射、A–B 循环、同曲多播放器独占隔离、练习片段
- `src/services/backupService.test.ts` & `consistencyService.test.ts`：ZIP SHA-256 校验、旧 ZIP/缺页/损坏/重名/XSS/配额回滚、共享 Blob 保护与跨曲防串写
- `src/services/onboardingService.test.ts` & `epochGuard.test.ts`：原创示例跳过/恢复、收尾卡、同曲多版本标识与 epoch 防过期回调

### 第二层：浏览器真实视口端到端验证（Edge Headless CDP）

- **场景 A（十页 PDF 旋屏与恢复）**：真实 1..10 内页导航、第 7 页中段标记+笔记、`393×873 ↔ 874×394` 旋屏/切曲/删前置页/冷重启定位偏差 ≤ 屏高 10%（实测 ≤ 0.05%）。
- **场景 B（真实播放与隔天续练）**：60/90/120 BPM 与降速推进比例核验、变速/变拍号/反复记号 A–B 循环 ≥ 3 遍、同曲多可播放页与静态页隔离、冷启动绝对不自动出声、1 步直达续练。
- **场景 C（双手持琴与长 PDF 治理）**：乱序多图自然排序、手调页序、缩放、沉浸模式与倒数滚谱、手动滚轮即时让位零争抢、30 页长 PDF 峰值高清画布受控回收。
- **场景 D（跨曲防串写与迁移回滚）**：两首迥异曲目 10 次交替编辑快切、渲染中离开、回收站删改恢复与冷重启零串写零丢失。
- **场景 E（备份恢复与异常边界）**：Android 真实 SAF 导出 ZIP 跨独立环境还原 100% 原始文件 SHA-256 一致 + 六类异常边界全通过。
- **五视口三主题与可访问性**：`393×873`、`874×394`、`360×640`、`768×1024`、`1280×800` 零遮挡零溢出，浅色/深色/低光护谱三态主题 + 大字模式、窄竖屏底栏热区与单行速度胶囊、底部安全区 Toast、全站零 Emoji 与可访问名称审计。

### 第三层：Android 模拟器深度系统验证（`Medium_Phone_API_37.0`）

- 隔离测试包 `com.juitar.app.dev` 与正式包 `com.juitar.app` 共存、同测试签名连续升级（R2→R3→R4→R5→R6→RC1）、`apksigner verify` v2/v3 签名核验；
- 3 次冷启动耗时（原始值与中位数）、离线 alphaTab/PDF.js worker/SoundFont 零报错（`JuitarWeb` 日志核验）；
- 真实 `ACTION_CREATE_DOCUMENT` SAF 取消与保存外部存储 `/sdcard/Download/` 验证；
- 明确区分 Intent 注册核查与真实跨应用 `ACTION_VIEW` / `ACTION_SEND` / `ACTION_SEND_MULTIPLE`（`content://` + `FLAG_GRANT_READ_URI_PERMISSION`）收发；
- API 35+ Edge-to-Edge `WindowInsets` 顶部状态栏安全区、真实系统软键盘（`mInputShown=true`）`adjustResize` 不遮挡输入区、`FLAG_KEEP_SCREEN_ON` 开关与系统 BACK 键层级。

## 3. RC1 隔离边界与已知限制（如实单列）

- **隔离测试 APK vs 正式发布 APK**：当前重构阶段所有构建与验证产物均为独立隔离测试包 `com.juitar.app.dev`（仓库外测试签名与仓库外输出目录），严禁覆盖已跟踪的 `release-apk/Juitar-v0.2.1-arm64.apk` 或触碰正式发布签名。正式发版需待最终授权后独立执行发布流程。
- **Guitar Pro 二进制样本（`.gp3` / `.gp4` / `.gp5` / `.gpx`）**：仓库及本地暂缺可授权再分发的二进制 GP 测试样本，已验证 AlphaTex 与 MusicXML 真实播放器链路、文件导入过滤与离线 alphaTab 引擎就绪；二进制 GP 实测待补入授权样本后专项复核，绝不以 AlphaTex/MusicXML 冒充 GP 实测结论。
- **第三方商业 App 分享链路（如微信 / QQ）**：模拟器未安装微信等第三方商业 App，暂未在模拟器直接测微信分享；已使用同等安全模型的独立 `ContentProvider` + `FLAG_GRANT_READ_URI_PERMISSION` 验证 Android 跨应用单/多文件接收协议。
- **真机实测（`verify:device`）**：本阶段未获真机授权，严格未运行真机脚本；真机覆盖升级、厂商 WebView 差异与微信分享列入发版前真机验证清单。

## 4. 后续迭代路线图（按用户价值排序）

1. **P0｜真机与第三方分享实测闭环**：在授权真机上完成微信/系统文件管理器单多文件分享、正式签名覆盖升级与长时间低电量/切后台稳定性复核。
2. **P1｜授权 GP3/4/5/GPX 实战曲谱验证与多轨混音增强**：引入授权 GP 二进制样本覆盖推弦/滑音/多轨鼓贝斯静音独奏边界，补齐逐轨音量微调。
3. **P2｜曲库级全量增量备份与冲突合并策略**：支持一键整库打包备份、导入时逐曲对比（保留原件 / 另存新版本 / 合并笔记）。
4. **P3｜外接蓝牙翻页踏板与节拍器细分音色**：支持常见蓝牙翻页器键盘事件映射（PageUp/PageDown/方向键翻页与启停滚谱）以及三连音/重音拍细分节拍器。
