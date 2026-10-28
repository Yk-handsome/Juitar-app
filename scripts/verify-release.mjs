import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const version = packageJson.version
const required = [
  'dist/index.html',
  'dist/src/app.js',
  'dist/assets/alphaTab.worker.mjs',
  'dist/assets/alphaTab.worklet.mjs',
  'dist/fflate/fflate.js',
  'release-apk/Juitar-v' + version + '-arm64.apk',
]

const missing = required.filter((path) => !existsSync(join(root, path)))
const assetNames = readdirSync(join(root, 'dist/assets'))
if (!assetNames.some((name) => /^pdf\.worker\.min-.*\.mjs$/.test(name))) missing.push('dist/assets/pdf.worker.min-*.mjs')
if (!assetNames.some((name) => /^index-.*\.css$/.test(name))) missing.push('dist/assets/index-*.css')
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
const css = readFileSync(join(root, 'dist/assets', assetNames.find((name) => /^index-.*\.css$/.test(name))), 'utf8')
if (!css.includes('#bootFallback[hidden]')) {
  console.error('发布验收失败，启动提示隐藏样式缺失')
  process.exit(1)
}
for (const marker of ['./alphatab/alphaTab.min.js', './fflate/fflate.js', './src/app.js']) {
  if (!html.includes(marker)) {
    console.error('发布验收失败，入口缺少：' + marker)
    process.exit(1)
  }
}

const appBundle = readFileSync(join(root, 'dist/src/app.js'), 'utf8')
const runtimeMarkers = [
  ['文件导入入口', 'accept=".jpg,.jpeg,.png,.pdf,.gp3,.gp4,.gp5,.gpx,.xml,.musicxml,.atex'],
  ['曲库抽屉', 'library-drawer'],
  ['笔记抽屉', 'note-drawer'],
  ['真实谱面完成事件', 'renderFinished'],
  ['备份恢复', 'exportZip'],
  ['异常谱页提示', 'missing-page'],
  ['导入格式说明', '支持图片、PDF、GP3/4/5、GPX、MusicXML 和 AlphaTex'],
  ['多谱页导入说明', '一次可以选择多张谱页'],
  ['空曲目保护', '没有可导入的谱页文件'],
  ['备份缺失页记录', 'missingPages'],
  ['失败页替换逻辑', 'replaceMissingPage'],
  ['孤儿文件回收', 'cleanupOrphanBlobs'],
  ['过期垃圾回收', 'cleanupExpiredTrash'],
  ['备份谱页数量校验', 'pageCount'],
  ['PDF 资源释放', 'pdf.destroy'],
  ['横屏滑动翻页', 'handleLandscapeSwipe'],
  ['阅读控件自动隐藏', 'scheduleChromeHide'],
  ['PDF 分段渲染', 'requestIdleCallback'],
  ['启动提示关闭逻辑', 'hideBootFallback'],
  ['图片谱懒加载', 'image.loading = \'lazy\''],
  ['曲目封面替换', 'changeCover'],
  ['清除曲目封面', 'clearCover'],
  ['封面备份恢复', 'coverBlobId'],
  ['封面缺失提示', 'coverMissing'],
  ['永久删除垃圾记录', 'purgeTrash'],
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
]
for (const [label, marker] of forbiddenMarkers) {
  if (appBundle.includes(marker)) {
    console.error('发布验收失败，运行时代码包含已删除内容：' + label)
    process.exit(1)
  }
}

console.log('Juitar v' + version + ' release assets verified')
required.forEach((path) => console.log('✓ ' + path))
console.log('✓ fixed mobile workspace markers')
console.log('✓ legacy fake UI markers absent')

