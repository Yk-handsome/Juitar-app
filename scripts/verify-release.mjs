import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = packageJson.version

const required = [
  'dist/index.html',
  'dist/alphatab/alphaTab.min.js',
  'dist/alphatab/alphaTab.worker.min.mjs',
  'dist/alphatab/alphaTab.worklet.min.mjs',
  'dist/assets/alphaTab.worker.mjs',
  'dist/assets/alphaTab.worklet.mjs',
  'dist/fflate/fflate.js',
  'dist/font/Bravura.woff2',
  'dist/soundfont/sonivox.sf2',
  'release-apk/Juitar-v' + version + '-arm64.apk',
]

const missing = required.filter((path) => !existsSync(join(root, path)))
const assetNames = existsSync(join(root, 'dist/assets')) ? readdirSync(join(root, 'dist/assets')) : []
const indexJs = assetNames.find((name) => /^index-.*\.js$/.test(name))
const indexCss = assetNames.find((name) => /^index-.*\.css$/.test(name))
const pdfWorker = assetNames.find((name) => /^pdf\.worker\.min-.*\.mjs$/.test(name))

if (!indexJs) missing.push('dist/assets/index-*.js')
if (!indexCss) missing.push('dist/assets/index-*.css')
if (!pdfWorker) missing.push('dist/assets/pdf.worker.min-*.mjs')

if (missing.length) {
  console.error('发布验收失败，缺少文件：')
  missing.forEach((path) => console.error(' - ' + path))
  process.exit(1)
}

const html = readFileSync(join(root, 'dist/index.html'), 'utf8')
if (!html.includes('bootFallback')) {
  console.error('发布验收失败，缺少直接打开 HTML 的加载提示')
  process.exit(1)
}
if (!html.includes(`assets/${indexJs}`)) {
  console.error('发布验收失败，入口未引用打包后的主模块：' + indexJs)
  process.exit(1)
}

const css = readFileSync(join(root, 'dist/assets', indexCss), 'utf8')
if (!css.includes('#bootFallback[hidden]')) {
  console.error('发布验收失败，启动提示隐藏样式缺失')
  process.exit(1)
}

const appBundle = readFileSync(join(root, 'dist/assets', indexJs), 'utf8')
const runtimeMarkers = [
  ['文件导入入口', 'accept=".jpg,.jpeg,.png,.pdf,.gp3,.gp4,.gp5,.gpx,.xml,.musicxml,.atex'],
  ['曲库抽屉', 'library-drawer'],
  ['笔记抽屉', 'note-drawer'],
  ['谱架底栏', 'stand-dock'],
  ['续练胶囊', 'resumeCapsuleBar'],
  ['页内标记层', 'marker-layer'],
  ['真实谱面完成事件', 'renderFinished'],
  ['备份导出', 'manifest.json'],
  ['异常谱页提示', 'missing-page'],
  ['导入格式说明', '支持图片、PDF、GP3/4/5、GPX、MusicXML 和 AlphaTex'],
  ['多谱页导入说明', '一次可以选择多张谱页'],
  ['空曲目保护', '没有可导入的谱页文件'],
  ['备份缺失页记录', 'missingPages'],
  ['孤儿文件回收', 'cleanupOrphanBlobs'],
  ['备份谱页数量校验', 'pageCount'],
  ['PDF 内页标识', 'pdf-page-unit'],
  ['PDF 窗口化渲染', 'evictList'],
  ['自动滚谱状态机', 'autoScrollBanner'],
  ['难点热区回放', 'heatmapRail'],
  ['翻页预备跑道', 'pageTurnRunway'],
  ['真实播放慢练面板', 'practicePanel'],
  ['真实小节循环控制', 'loopToggleBtn'],
  ['备份安全哈希校验', 'fileHashes'],
  ['存储配额回滚保护', '存储空间不足'],
  ['首次原创示例指导', 'sampleGuideBar'],
  ['收琴收尾卡', 'wrapUpModal'],
  ['大字模式', 'data-font-scale-choice'],
  ['删除撤销按钮', 'statusUndoBtn'],
  ['封面备份恢复', 'coverBlobId'],
  ['封面缺失提示', 'coverMissing'],
  ['离线 alphaTab 路径', 'alphatab/alphaTab.min.js'],
  ['离线 SoundFont 路径', 'soundfont/sonivox.sf2'],
  ['离线 fflate 路径', 'fflate/fflate.js'],
]
for (const [label, marker] of runtimeMarkers) {
  if (!appBundle.includes(marker)) {
    console.error('发布验收失败，运行时代码缺少：' + label)
    process.exit(1)
  }
}

const forbiddenMarkers = [
  ['旧练习工作台标题', 'PRACTICE DESK'],
  ['旧打卡统计', '练习时长'],
  ['旧假小节矩阵', 'data-measure-index'],
  ['功能区 Emoji 文件夹', '📁'],
  ['功能区 Emoji 笔记', '📝'],
  ['功能区 Emoji 乐谱', '🎼'],
]
for (const [label, marker] of forbiddenMarkers) {
  if (appBundle.includes(marker)) {
    console.error('发布验收失败，运行时代码包含已禁止内容：' + label)
    process.exit(1)
  }
}

console.log('Juitar v' + version + ' release assets verified')
required.forEach((path) => console.log('✓ ' + path))
console.log('✓ dist/assets/' + indexJs)
console.log('✓ dist/assets/' + indexCss)
console.log('✓ dist/assets/' + pdfWorker)
console.log('✓ modular real-entry workspace markers & offline assets verified')
console.log('✓ legacy fake UI & emoji markers absent')
