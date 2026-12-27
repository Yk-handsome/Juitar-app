import {
  DEFAULT_TEX,
  SCHEMA_VERSION,
  STORAGE_KEYS,
  clamp01,
  stripExt,
  uid,
  type FontScaleMode,
  type PageMarker,
  type PageSourceKind,
  type ReadingMode,
  type RelativeAnchor,
  type ScorePage,
  type SongDocument,
  type ThemeMode,
  type TrashEntry,
} from '../domain/model'
import { migrateLibraryFromStorage } from '../domain/migrations'
import { seedBundledSongs } from '../services/bundledSongsService'
import {
  dismissSampleSongs,
  formatWrapUpCapsuleText,
  restoreOriginalSampleSong,
  saveSessionWrapUp,
  summarizeSongVersion,
} from '../services/onboardingService'
import {
  buildLogicalPageIndex,
  countSongLogicalPages,
  findUnitByAnchor,
  formatCompactPageProgress,
  formatPageProgress,
  makeUnitKey,
  stepLogicalUnit,
  type LogicalPageUnit,
} from '../services/pdfIndexService'
import {
  captureViewportAnchor,
  computeScrollTopForAnchor,
  measurePageRectsFromDom,
} from '../services/positionAnchorService'
import {
  collectAllTags,
  computeDifficultyHotspots,
  filterLibrarySongs,
  parseTagsInput,
  removeSongPageSafely,
  reorderSongPages,
  sortFilesNaturally,
} from '../services/pageOrderService'
import {
  PdfRenderManager,
  type PdfDocumentLike,
  type PdfFrameEntry,
  type PdfRenderMetrics,
} from '../services/pdfRenderManager'
import { AutoScrollController, type AutoScrollSnapshot } from '../services/autoScrollService'
import {
  PlaybackCoordinator,
  formatTempoSummary,
  type AlphaTabPlayerApiLike,
  type PlaybackSnapshot,
  type TimelineBarEntry,
} from '../services/playbackService'
import {
  deletePracticeSegment,
  formatSegmentCapsuleText,
  resolveNextDayResumeContext,
  savePracticeSegment,
} from '../services/practiceSegmentService'
import {
  buildSongBackupArchive,
  computeBytesSha256,
  restoreSongFromBackupArchive,
} from '../services/backupService'
import {
  applySongEditById,
  canSafelyDeleteBlob,
  collectReferencedBlobIds,
  safePersistSnapshot,
} from '../services/consistencyService'
import { EpochGuard, type EpochToken } from '../services/epochGuard'
import { createIndexedDbBlobStore, type BlobStoreAdapter } from '../services/blobStore'
import { ICONS } from '../ui/icons'

interface AlphaTabGlobal {
  AlphaTabApi: new (host: HTMLElement, settings: Record<string, unknown>) => AlphaTabPlayerApiLike
  synth: { PlayerState: { Playing: number } }
}

interface FflateGlobal {
  zipSync(files: Record<string, Uint8Array>, options?: { level?: number }): Uint8Array
  unzipSync(data: Uint8Array): Record<string, Uint8Array>
}

export interface PdfJsLike {
  getDocument(src: { data: Uint8Array }): { promise: Promise<PdfDocumentLike> }
}

interface JuitarAndroidBridge {
  setKeepScreenOn?(enabled: boolean): void
  isKeepScreenOn?(): boolean
  incomingCount?(): number
  incomingBase64At?(index: number): string
  incomingNameAt?(index: number): string
  incomingMimeAt?(index: number): string
  consumeIncomingFile?(): void
  exportFile?(filename: string, mimeType: string, base64Data: string): boolean
}

declare global {
  interface Window {
    alphaTab?: AlphaTabGlobal
    fflate?: FflateGlobal
    pdfjsReady?: Promise<PdfJsLike>
    JuitarAndroid?: JuitarAndroidBridge
    handleAndroidBack?: () => boolean
    __juitarWorkspace?: WorkspaceHandle
  }
}

export interface WorkspaceOptions {
  root: HTMLElement
  storage?: Storage
  blobStore?: BlobStoreAdapter
  getPdfJs?: () => Promise<PdfJsLike>
  ensureExternalLibs?: () => Promise<void>
  assetUrl?: (path: string) => string
}

export interface WorkspaceHandle {
  getState: () => {
    currentSongId: string
    currentUnitKey: string | null
    activeAnchor: RelativeAnchor | null
    logicalUnits: LogicalPageUnit[]
    songs: SongDocument[]
    theme: ThemeMode
    fontScale: FontScaleMode
    immersive: boolean
    readingMode: ReadingMode
    zoomScale: number
    autoScroll: AutoScrollSnapshot
  }
  getPdfMetrics: () => PdfRenderMetrics | null
  getPlaybackState: () => PlaybackSnapshot
  getPlaybackTimeline: () => TimelineBarEntry[]
  renderCurrentSong: () => Promise<number>
  restoreAnchorNow: (anchor?: RelativeAnchor | null) => boolean
  addMarkerAtCurrentSpot: (note: string, bpm?: number) => PageMarker | null
  startAutoScroll: (countdownSec?: number) => void
  stopAutoScroll: () => void
  setZoomScale: (scale: number) => void
  setReadingMode: (mode: ReadingMode) => void
  setImmersive: (enabled: boolean) => void
  setTheme: (theme: ThemeMode) => void
  setFontScale: (scale: FontScaleMode) => void
  dismissSample: () => void
  restoreSample: () => void
  openWrapUpModal: () => void
  setPracticePanelOpen: (open: boolean) => void
  switchPlaybackTarget: (pageId: string) => Promise<boolean>
  exportCurrentSongBytes: () => Promise<{ fileName: string; zippedBytes: Uint8Array; fileHashes: Record<string, string> }>
  importBackupBytes: (zipBytes: Uint8Array) => Promise<{ songId: string; missingPagesCount: number; hashesMatched: boolean }>
  getSongBlobHashes: (songId?: string) => Promise<Record<string, string>>
  destroy: () => void
}

const VALID_THEMES: ThemeMode[] = ['light', 'dark', 'lowlight']
const THEME_LABELS: Record<ThemeMode, string> = {
  light: '浅色纸面',
  dark: '深色护眼',
  lowlight: '低光护谱',
}
const VALID_FONT_SCALES: FontScaleMode[] = ['standard', 'large']
const EMPTY_PLACEHOLDER_SONG: SongDocument = {
  schemaVersion: SCHEMA_VERSION,
  id: '__empty__',
  title: '我的谱夹',
  author: '',
  tags: [],
  tuning: 'Standard',
  capo: 0,
  defaultBpm: 80,
  favorite: false,
  imageScale: 1,
  zoomScale: 1,
  readingMode: 'continuous',
  runwayEnabled: true,
  note: '',
  coverBlobId: null,
  lastPageId: null,
  lastScrollTop: 0,
  lastAnchor: null,
  markers: [],
  segments: [],
  resume: null,
  createdAt: 0,
  updatedAt: 0,
  lastOpenedAt: 0,
  pages: [],
}

function escapeHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"]/g, (char) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char] || char
  ))
}

function fileKind(file: File): PageSourceKind | null {
  const name = file.name.toLowerCase()
  if (file.type.startsWith('image/') || /\.(jpg|jpeg|png)$/i.test(name)) return 'image'
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf'
  if (/\.(gp3|gp4|gp5|gpx)$/i.test(name)) return 'gp'
  if (/\.(xml|musicxml)$/i.test(name) || file.type.includes('xml')) return 'musicxml'
  if (name.endsWith('.atex') || name.endsWith('.alphatex') || file.type === 'text/x-alphatex') return 'alphatex'
  return null
}

async function fileHash(file: File): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return `${file.name}:${file.size}`
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

export function mountWorkspace(options: WorkspaceOptions): WorkspaceHandle {
  const root = options.root
  const storage = options.storage ?? window.localStorage
  const blobStore = options.blobStore ?? createIndexedDbBlobStore()
  const assetUrl = options.assetUrl ?? ((path: string) => new URL(path, document.baseURI).href)
  const ensureExternalLibs = options.ensureExternalLibs ?? (() => Promise.resolve())
  const getPdfJs = options.getPdfJs ?? (() => {
    if (window.pdfjsReady) return window.pdfjsReady
    return new Promise<PdfJsLike>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('PDF 引擎未就绪')), 10000)
      window.addEventListener('pdfjs-ready', () => {
        clearTimeout(timer)
        if (window.pdfjsReady) window.pdfjsReady.then(resolve, reject)
        else reject(new Error('PDF 引擎不可用'))
      }, { once: true })
    })
  })

  const isMobile = /Android|iPhone|iPad/i.test(navigator.userAgent) || window.innerWidth <= 760
  document.documentElement.classList.toggle('mobile-mode', isMobile)

  const migrated = migrateLibraryFromStorage(storage)
  const seededLibrary = seedBundledSongs(migrated.songs, migrated.currentSongId, storage)
  const savedTheme = storage.getItem(STORAGE_KEYS.theme) as ThemeMode | null
  const initialTheme: ThemeMode = savedTheme && VALID_THEMES.includes(savedTheme) ? savedTheme : 'light'
  const savedFontScale = storage.getItem(STORAGE_KEYS.fontScale) as FontScaleMode | null
  const initialFontScale: FontScaleMode = savedFontScale && VALID_FONT_SCALES.includes(savedFontScale) ? savedFontScale : 'standard'

  const epochGuard = new EpochGuard()

  const state: {
    songs: SongDocument[]
    currentSongId: string
    trash: TrashEntry[]
    logicalUnits: LogicalPageUnit[]
    currentUnitKey: string | null
    activeAnchor: RelativeAnchor | null
    staticVectorApis: Map<string, AlphaTabPlayerApiLike>
    targetPlayablePageId: string | null
    pdfManagers: Map<string, PdfRenderManager>
    hasVector: boolean
    bpm: number
    playing: boolean
    theme: ThemeMode
    fontScale: FontScaleMode
    sampleGuideExpanded: boolean
    undoTrashId: string | null
    objectUrls: string[]
    thumbnailUrls: string[]
    pendingFiles: File[]
    reimportPageId: string | null
    libraryQuery: string
    libraryFilter: 'all' | 'recent' | 'favorite'
    libraryTag: string | null
    songModalMode: 'create' | 'rename' | 'rename-page'
    renamePageId: string | null
    wakeLock: { release(): Promise<void> } | null
    keepAwakeManual: boolean
    immersive: boolean
    toolsOpen: boolean
    practicePanelOpen: boolean
    swipeStart: { x: number; y: number } | null
    scrollSaveTimer: number
    pdfWindowTimer: number
    statusTimer: number
    noteSaveTimer: number
    resizeRestoreTimer: number
    isRestoringAnchor: boolean
    lastViewportW: number
    lastViewportH: number
    lastAutoScrollTop: number
    pendingMarkerAnchor: RelativeAnchor | null
    editingMarkerId: string | null
  } = {
    songs: seededLibrary.songs,
    currentSongId: seededLibrary.currentSongId,
    trash: migrated.trash,
    logicalUnits: [],
    currentUnitKey: null,
    activeAnchor: null,
    staticVectorApis: new Map(),
    targetPlayablePageId: null,
    pdfManagers: new Map(),
    hasVector: false,
    bpm: 80,
    playing: false,
    theme: initialTheme,
    fontScale: initialFontScale,
    sampleGuideExpanded: false,
    undoTrashId: null,
    objectUrls: [],
    thumbnailUrls: [],
    pendingFiles: [],
    reimportPageId: null,
    libraryQuery: '',
    libraryFilter: 'all',
    libraryTag: null,
    songModalMode: 'create',
    renamePageId: null,
    wakeLock: null,
    keepAwakeManual: false,
    immersive: false,
    toolsOpen: false,
    practicePanelOpen: false,
    swipeStart: null,
    scrollSaveTimer: 0,
    pdfWindowTimer: 0,
    statusTimer: 0,
    noteSaveTimer: 0,
    resizeRestoreTimer: 0,
    isRestoringAnchor: false,
    lastViewportW: 0,
    lastViewportH: 0,
    lastAutoScrollTop: 0,
    pendingMarkerAnchor: null,
    editingMarkerId: null,
  }

  function applyTheme(theme: ThemeMode): void {
    state.theme = theme
    document.documentElement.dataset.theme = theme
    storage.setItem(STORAGE_KEYS.theme, theme)
    root.querySelectorAll<HTMLButtonElement>('[data-theme-choice]').forEach((btn) => {
      const active = btn.dataset.themeChoice === theme
      btn.classList.toggle('active', active)
      btn.setAttribute('aria-pressed', String(active))
    })
  }
  function applyFontScale(scale: FontScaleMode): void {
    state.fontScale = scale
    document.documentElement.dataset.fontScale = scale
    storage.setItem(STORAGE_KEYS.fontScale, scale)
    root.querySelectorAll<HTMLButtonElement>('[data-font-scale-choice]').forEach((btn) => {
      const active = btn.dataset.fontScaleChoice === scale
      btn.classList.toggle('active', active)
      btn.setAttribute('aria-pressed', String(active))
    })
  }
  applyTheme(state.theme)
  applyFontScale(state.fontScale)

  const bootFallback = document.querySelector<HTMLElement>('#bootFallback')
  function hideBootFallback(): void {
    if (bootFallback) {
      bootFallback.hidden = true
      bootFallback.style.display = 'none'
    }
  }

  root.innerHTML = `
    <div class="juitar-shell" id="juitarShell">
      <header class="topbar" id="topbar">
        <button type="button" class="icon-button" id="libraryButton" aria-label="打开谱夹">${ICONS.library}<span>谱夹</span></button>
        <div class="current-title-wrap">
          <div class="current-title" id="songTitle"></div>
          <span class="version-pill" id="songVersionPill" hidden></span>
        </div>
        <button type="button" class="import-button" id="importButton" aria-label="导入谱页文件" title="支持 JPG、PNG、PDF、GP3/4/5、GPX、MusicXML、AlphaTex">${ICONS.plus}<span>导入</span></button>
        <input id="fileInput" type="file" hidden multiple accept=".jpg,.jpeg,.png,.pdf,.gp3,.gp4,.gp5,.gpx,.xml,.musicxml,.atex,.alphatex,image/jpeg,image/png,application/pdf,application/octet-stream,application/xml,text/xml,text/x-alphatex" />
        <input id="zipInput" type="file" hidden accept=".zip,application/zip" />
        <input id="coverInput" type="file" hidden accept="image/jpeg,image/png,.jpg,.jpeg,.png" />
      </header>

      <section class="sample-guide-bar" id="sampleGuideBar" aria-label="首次原创示例练习指导" hidden>
        <div class="sample-guide-head">
          <span class="sample-tag">示例练习</span>
          <span class="sample-head-copy">原创短曲 · 含教学目的、指法、练法与自检</span>
          <div class="sample-head-actions">
            <button type="button" class="sample-btn sample-btn-accent" id="toggleSampleGuideBtn" aria-expanded="false">展开练法</button>
            <button type="button" class="sample-btn" id="dismissSampleBtn">跳过示例</button>
          </div>
        </div>
        <div class="sample-guide-body" id="sampleGuideBody" hidden>
          <div class="sample-guide-grid">
            <div><strong>教学目的</strong><p id="sampleGoalText"></p></div>
            <div><strong>指法提示</strong><p id="sampleFingeringText"></p></div>
            <div><strong>练法步骤</strong><p id="sampleStepsText"></p></div>
            <div><strong>自检方法</strong><p id="sampleSelfCheckText"></p></div>
          </div>
          <div class="sample-guide-footer">
            <button type="button" class="tool-chip tool-accent" id="sampleStartSlowBtn">0.75× 循环第 1–4 小节</button>
            <button type="button" class="tool-chip" id="sampleOpenWrapUpBtn">打开收琴收尾卡</button>
            <button type="button" class="tool-chip" id="sampleSkipFromBodyBtn">跳过示例进入空库</button>
          </div>
        </div>
      </section>

      <div class="resume-bar" id="resumeCapsuleBar" hidden>
        <button type="button" class="resume-capsule" id="resumeCapsuleBtn" aria-label="一键回到续练位置">
          <span class="resume-capsule-icon">${ICONS.resume}</span>
          <span class="resume-capsule-text" id="resumeCapsuleText"></span>
          <span class="resume-capsule-cta">回到标记</span>
        </button>
      </div>

      <div class="autoscroll-bar" id="autoScrollBanner" hidden>
        <span class="autoscroll-status" id="autoScrollStatusText"></span>
        <div class="autoscroll-controls">
          <button type="button" class="as-btn" id="asSpeedDown" aria-label="减慢滚谱">-</button>
          <span class="as-speed" id="asSpeedLabel">36</span>
          <button type="button" class="as-btn" id="asSpeedUp" aria-label="加快滚谱">+</button>
          <button type="button" class="as-btn as-primary" id="autoScrollPauseBtn" hidden>暂停</button>
          <button type="button" class="as-btn as-primary" id="autoScrollResumeBtn" hidden>继续滚谱</button>
          <button type="button" class="as-btn" id="autoScrollStopBtn">停止</button>
        </div>
      </div>

      <main class="score-main" id="scoreMain">
        <div class="score-scroll" id="scoreScroll">
          <div class="score-host" id="scoreHost" aria-live="polite"></div>
        </div>
        <aside class="heatmap-rail" id="heatmapRail" aria-label="难点热区回放" hidden></aside>
        <div class="score-status" id="scoreStatus" role="status" aria-live="polite">
          <span id="scoreStatusText"></span>
          <button type="button" class="status-undo-btn" id="statusUndoBtn" hidden>撤销</button>
        </div>
        <button type="button" class="exit-immersive-btn" id="exitImmersiveButton" aria-label="退出沉浸模式" hidden>
          ${ICONS.exitFullscreen}<span>退出沉浸</span>
        </button>
      </main>

      <button type="button" class="page-turn-runway" id="pageTurnRunway" aria-label="翻页预备跑道：点按进入下一页" hidden>
        <span class="runway-tag">下一页预备</span>
        <span class="runway-preview" id="runwayPreviewText"></span>
        <span class="runway-cta">点按翻页 ›</span>
      </button>

      <div class="reader-tools-panel" id="readerToolsPanel" hidden>
        <div class="tools-row">
          <button type="button" class="tool-chip tool-accent" id="autoScrollToggleBtn">${ICONS.autoScroll}<span>倒数滚谱</span></button>
          <button type="button" class="tool-chip" id="quickImmersiveBtn">${ICONS.fullscreen}<span>沉浸演出</span></button>
          <button type="button" class="tool-chip" id="readingModeToggle">${ICONS.continuous}<span id="readingModeLabel">连续阅读</span></button>
          <button type="button" class="tool-chip" id="runwayToggleBtn"><span>翻页跑道：开</span></button>
        </div>
        <div class="tools-row">
          <div class="zoom-group" role="group" aria-label="谱面缩放">
            <button type="button" class="tool-chip" id="zoomOutBtn" aria-label="缩小谱面">${ICONS.zoomOut}</button>
            <button type="button" class="tool-chip" id="zoomResetBtn" aria-label="恢复适宽">100% 适宽</button>
            <button type="button" class="tool-chip" id="zoomInBtn" aria-label="放大谱面">${ICONS.zoomIn}</button>
          </div>
          <div class="speed-group" role="group" aria-label="滚谱速度">
            <button type="button" class="tool-chip" id="scrollSpeedDown" aria-label="减慢滚谱速度">-6</button>
            <span class="speed-readout" id="toolsSpeedReadout">36 px/s</span>
            <button type="button" class="tool-chip" id="scrollSpeedUp" aria-label="加快滚谱速度">+6</button>
          </div>
        </div>
        <div class="tools-row">
          <div class="theme-group" role="group" aria-label="主题切换">
            <button type="button" class="tool-chip" data-theme-choice="light" aria-label="切换浅色纸面主题">浅色</button>
            <button type="button" class="tool-chip" data-theme-choice="dark" aria-label="切换深色护眼主题">深色</button>
            <button type="button" class="tool-chip" data-theme-choice="lowlight" aria-label="切换低光护谱主题">低光</button>
          </div>
          <div class="font-group" role="group" aria-label="字号切换">
            <button type="button" class="tool-chip" data-font-scale-choice="standard" aria-label="标准字号">标准字</button>
            <button type="button" class="tool-chip" data-font-scale-choice="large" aria-label="大字模式">大字</button>
          </div>
          <button type="button" class="tool-chip tool-accent" id="openWrapUpFromToolsBtn" aria-label="打开练习会话收尾卡">收琴收尾卡</button>
        </div>
      </div>

      <div class="practice-panel" id="practicePanel" hidden>
        <div class="practice-row">
          <span class="tempo-summary" id="tempoSummaryText">原速 90 BPM · 1.0× · 实际 90 BPM</span>
          <div class="practice-inline-group">
            <button type="button" class="tool-chip" data-speed-ratio="0.5">0.5×</button>
            <button type="button" class="tool-chip" data-speed-ratio="0.75">0.75×</button>
            <button type="button" class="tool-chip" data-speed-ratio="0.85">0.85×</button>
            <button type="button" class="tool-chip tool-accent" id="resetTempoBtn">原速 1.0×</button>
            <button type="button" class="tool-chip" id="stopPlaybackBtn">停止</button>
          </div>
        </div>
        <div class="practice-row">
          <div class="practice-inline-group">
            <button type="button" class="tool-chip" id="prevBarBtn" aria-label="上一小节">‹ 小节</button>
            <span class="bar-readout" id="barPositionText">小节 1 / 1</span>
            <button type="button" class="tool-chip" id="nextBarBtn" aria-label="下一小节">小节 ›</button>
          </div>
          <div class="practice-inline-group">
            <label class="loop-label">A<input id="loopStartInput" type="number" min="1" max="999" value="1" /></label>
            <label class="loop-label">B<input id="loopEndInput" type="number" min="1" max="999" value="2" /></label>
            <button type="button" class="tool-chip tool-accent" id="loopToggleBtn">A–B 循环</button>
            <span class="loop-badge" id="loopCountBadge" hidden>0 遍</span>
          </div>
        </div>
        <div class="practice-row">
          <div class="practice-inline-group">
            <button type="button" class="tool-chip" id="countInToggleBtn">预备拍：关</button>
            <button type="button" class="tool-chip" id="metronomeToggleBtn">节拍器：关</button>
            <button type="button" class="tool-chip" id="stepUpToggleBtn">逐轮提速：关</button>
          </div>
          <div class="practice-inline-group" id="playbackTargetBar" hidden></div>
        </div>
        <div class="track-controls-list" id="trackControlsList" hidden></div>
        <div class="practice-row segment-save-row">
          <input id="segmentNoteInput" type="text" maxlength="160" aria-label="本段指法提醒" placeholder="写下本段指法提醒（下次冷启动直接续练）…" />
          <button type="button" class="tool-chip tool-accent" id="saveSegmentBtn">保存续练片段</button>
          <button type="button" class="tool-chip" id="openWrapUpBtn" aria-label="记录本次收琴收尾卡">收尾卡</button>
        </div>
        <div class="saved-segments-list" id="savedSegmentsList" hidden></div>
      </div>

      <footer class="stand-dock" id="standDock" aria-label="谱架底栏">
        <button type="button" class="dock-btn dock-landscape-only" id="landscapeLibraryBtn" aria-label="打开谱夹">${ICONS.library}</button>
        <div class="dock-nav" role="group" aria-label="翻页控制">
          <button type="button" class="dock-btn" id="prevPage" aria-label="上一页">${ICONS.chevronLeft}</button>
          <span class="dock-page-progress" id="scoreProgress">第 1 / 1 页</span>
          <span class="dock-page-compact" id="landscapePage">1 / 1</span>
          <button type="button" class="dock-btn" id="nextPage" aria-label="下一页">${ICONS.chevronRight}</button>
        </div>
        <button type="button" class="dock-pill dock-landscape-only" id="landscapeResumeBtn" aria-label="回到续练标记" hidden>${ICONS.resume}<span>续练</span></button>
        <div class="dock-player" id="floatPlayer" hidden>
          <button type="button" class="dock-play-btn" id="playButton" aria-label="播放或暂停">${ICONS.play}</button>
          <button type="button" class="dock-step-btn" id="bpmDown" aria-label="降低速度倍率">-5%</button>
          <button type="button" class="dock-bpm" id="bpmValue" aria-label="打开循环与变速练习面板" aria-expanded="false">90 BPM</button>
          <button type="button" class="dock-step-btn" id="bpmUp" aria-label="提高速度倍率">+5%</button>
        </div>
        <div class="dock-actions">
          <button type="button" class="dock-btn dock-accent-btn" id="addMarkerButton" aria-label="在当前位置添加标记">${ICONS.marker}<span>标记</span></button>
          <button type="button" class="dock-btn" id="noteFab" aria-label="打开笔记与标记列表">${ICONS.note}<span>笔记</span></button>
          <button type="button" class="dock-btn" id="readerToolsBtn" aria-label="阅读与 hands-free 工具" aria-expanded="false">${ICONS.sliders}</button>
          <button type="button" class="dock-btn dock-landscape-only" id="landscapeImportBtn" aria-label="导入谱页">${ICONS.plus}</button>
        </div>
      </footer>

      <div class="drawer-scrim" id="drawerScrim" hidden></div>

      <aside class="library-drawer" id="libraryDrawer" aria-hidden="true">
        <div class="drawer-head">
          <strong>我的谱夹</strong>
          <button type="button" class="close-button" id="closeLibrary" aria-label="关闭谱夹">${ICONS.close}</button>
        </div>
        <button type="button" class="new-song-button" id="newSongButton">${ICONS.plus}<span>新建曲子</span></button>
        <section class="recent-strip" id="recentStrip"></section>
        <div class="library-tools">
          <input id="librarySearch" type="search" placeholder="搜索曲目、作者、调弦或标签" />
          <button type="button" data-library-filter="all" class="active">全部</button>
          <button type="button" data-library-filter="recent">最近</button>
          <button type="button" data-library-filter="favorite">收藏</button>
        </div>
        <div class="library-tag-strip" id="libraryTagStrip"></div>
        <p class="drawer-hint">打开即回到上次锚点位置，所有修改本地离线保存。</p>
        <div class="library-list" id="libraryList"></div>
        <section class="song-meta" id="songMeta">
          <div class="song-meta-head"><strong>曲目资料与版本标识</strong><span>自动保存</span></div>
          <div class="song-meta-grid">
            <label>版本备注<input id="songVersionLabel" placeholder="例如：原版独奏 / 排练伴奏" /></label>
            <label>作者<input id="songAuthor" /></label>
            <label>调弦<input id="songTuning" placeholder="Standard / 未知留空" /></label>
            <label>变调夹<input id="songCapo" type="number" min="0" max="24" /></label>
            <label>默认 BPM<input id="songDefaultBpm" type="number" min="40" max="240" /></label>
            <label class="song-tags-field">标签（逗号分隔）<input id="songTags" placeholder="例如：指弹, 演出, 慢练" /></label>
          </div>
        </section>
        <section class="page-manager" id="pageManager"></section>
        <section class="library-actions">
          <button type="button" id="themeToggleButton">${ICONS.theme}<span id="themeToggleLabel">主题：浅色纸面</span></button>
          <button type="button" id="fontScaleToggleButton"><span id="fontScaleToggleLabel">字号：标准</span></button>
          <button type="button" id="immersiveButton">${ICONS.fullscreen}<span>沉浸模式</span></button>
          <button type="button" id="wakeLockButton">保持屏幕常亮</button>
          <button type="button" id="renameSongButton">重命名当前曲目</button>
          <button type="button" id="changeCoverButton">更换曲目封面</button>
          <button type="button" id="clearCoverButton">清除曲目封面</button>
          <button type="button" id="deleteSongButton">删除当前曲目</button>
          <button type="button" id="exportZipButton">导出曲目备份</button>
          <button type="button" id="importZipButton">导入曲目备份</button>
          <button type="button" id="restoreSampleButton">恢复示例练习</button>
          <button type="button" id="recentDeleteButton">最近删除</button>
        </section>
        <section class="trash-panel" id="trashPanel" hidden></section>
      </aside>

      <aside class="note-drawer" id="noteDrawer" aria-hidden="true">
        <div class="drawer-handle"></div>
        <div class="note-head">
          <strong>《<span id="noteSongTitle"></span>》笔记与标记</strong>
          <div class="note-head-right">
            <span id="noteSaved">自动保存</span>
            <button type="button" class="close-button" id="closeNoteDrawer" aria-label="关闭笔记">${ICONS.close}</button>
          </div>
        </div>
        <div class="marker-list-section" id="markerListSection">
          <div class="marker-list-head">
            <span>页内位置标记</span>
            <button type="button" class="inline-action-btn" id="addMarkerFromDrawer">${ICONS.marker}<span>在当前处加标记</span></button>
          </div>
          <div class="marker-list" id="markerList"></div>
        </div>
        <textarea id="noteEditor" placeholder="写下练习感受、指法、难点或下次要注意的地方…"></textarea>
        <div class="note-footer">
          <button type="button" class="note-anchor" id="restorePositionButton">回到上次阅读位置</button>
          <span>点击遮罩或关闭按钮收起</span>
        </div>
      </aside>

      <div class="marker-modal" id="markerModal" hidden>
        <div class="modal-card">
          <div class="modal-head">
            <strong id="markerModalTitle">添加页内指法标记</strong>
            <button type="button" class="close-button" id="cancelMarkerModal" aria-label="关闭">${ICONS.close}</button>
          </div>
          <p class="modal-subtitle" id="markerAnchorSummary">将锚定到当前谱面位置</p>
          <label class="field-label" for="markerNoteInput">指法提醒 / 难点说明</label>
          <textarea id="markerNoteInput" rows="3" maxlength="200" placeholder="例如：第7页中段换把，食指提前按3品横按"></textarea>
          <label class="field-label" for="markerBpmInput">本段目标速度（BPM）</label>
          <input id="markerBpmInput" type="number" min="40" max="240" value="90" />
          <div class="modal-actions">
            <button type="button" class="secondary-button" id="cancelMarkerBottom">取消</button>
            <button type="button" class="primary-button" id="saveMarkerButton">保存标记并生成续练</button>
          </div>
        </div>
      </div>

      <div class="import-modal" id="importModal" hidden>
        <div class="modal-card">
          <div class="modal-head">
            <strong>导入谱页</strong>
            <button type="button" class="close-button" id="cancelImport" aria-label="关闭">${ICONS.close}</button>
          </div>
          <p class="modal-subtitle">支持图片、PDF、GP3/4/5、GPX、MusicXML 和 AlphaTex；一次可以选择多张谱页。</p>
          <p class="modal-subtitle">已选择 <span id="importCount">0</span> 个文件。请选择放入位置。</p>
          <div class="import-file-list" id="importFileList"></div>
          <div class="modal-actions">
            <button type="button" class="secondary-button" id="importAsNew">新建曲目并加入</button>
            <button type="button" class="primary-button" id="importIntoCurrent">加入当前曲目</button>
          </div>
        </div>
      </div>

      <div class="new-song-modal" id="newSongModal" hidden>
        <div class="modal-card">
          <div class="modal-head">
            <strong id="songModalTitle">新建曲子</strong>
            <button type="button" class="close-button" id="cancelNewSong" aria-label="关闭">${ICONS.close}</button>
          </div>
          <p class="modal-subtitle" id="songModalHint">新曲目会先带一份可直接查看的六线谱模板，之后可以继续添加多张谱页。</p>
          <label class="field-label" for="newSongName">曲名</label>
          <input id="newSongName" type="text" maxlength="80" placeholder="例如：Hotel California" />
          <div class="modal-actions">
            <button type="button" class="secondary-button" id="cancelNewSongBottom">取消</button>
            <button type="button" class="primary-button" id="createNewSong">创建并打开</button>
          </div>
        </div>
      </div>

      <div class="wrapup-modal" id="wrapUpModal" hidden>
        <div class="modal-card">
          <div class="modal-head">
            <strong>练习会话收尾卡</strong>
            <button type="button" class="close-button" id="cancelWrapUp" aria-label="关闭收尾卡">${ICONS.close}</button>
          </div>
          <p class="modal-subtitle" id="wrapUpSummary">收琴前记录当前锚点、速度与下一次开练提醒，不虚构掌握度评分。</p>
          <label class="field-label" for="wrapUpBpmInput">本次稳定速度（BPM）</label>
          <input id="wrapUpBpmInput" type="number" min="40" max="240" value="80" />
          <label class="field-label" for="wrapUpRepsInput">本次完成遍数（如实计数）</label>
          <input id="wrapUpRepsInput" type="number" min="0" max="999" value="3" />
          <label class="field-label" for="wrapUpFocusInput">下次先练什么（一句话提醒）</label>
          <input id="wrapUpFocusInput" type="text" maxlength="120" placeholder="例如：明天先用 60 BPM 慢练第 3 小节换把" />
          <div class="modal-actions">
            <button type="button" class="secondary-button" id="cancelWrapUpBottom">取消</button>
            <button type="button" class="primary-button" id="saveWrapUpButton">保存收尾并更新续练</button>
          </div>
        </div>
      </div>
    </div>
  `

  const q = <T extends HTMLElement>(sel: string): T => {
    const el = root.querySelector<T>(sel)
    if (!el) throw new Error(`Missing required element: ${sel}`)
    return el
  }

  const els = {
    shell: q<HTMLElement>('#juitarShell'),
    title: q<HTMLElement>('#songTitle'),
    versionPill: q<HTMLElement>('#songVersionPill'),
    sampleGuideBar: q<HTMLElement>('#sampleGuideBar'),
    sampleGuideBody: q<HTMLElement>('#sampleGuideBody'),
    toggleSampleGuideBtn: q<HTMLButtonElement>('#toggleSampleGuideBtn'),
    sampleGoalText: q<HTMLElement>('#sampleGoalText'),
    sampleFingeringText: q<HTMLElement>('#sampleFingeringText'),
    sampleStepsText: q<HTMLElement>('#sampleStepsText'),
    sampleSelfCheckText: q<HTMLElement>('#sampleSelfCheckText'),
    noteTitle: q<HTMLElement>('#noteSongTitle'),
    scoreMain: q<HTMLElement>('#scoreMain'),
    scroll: q<HTMLElement>('#scoreScroll'),
    host: q<HTMLElement>('#scoreHost'),
    heatmapRail: q<HTMLElement>('#heatmapRail'),
    status: q<HTMLElement>('#scoreStatus'),
    statusText: q<HTMLElement>('#scoreStatusText'),
    statusUndoBtn: q<HTMLButtonElement>('#statusUndoBtn'),
    resumeBar: q<HTMLElement>('#resumeCapsuleBar'),
    resumeBtn: q<HTMLButtonElement>('#resumeCapsuleBtn'),
    resumeText: q<HTMLElement>('#resumeCapsuleText'),
    resumeCta: q<HTMLElement>('.resume-capsule-cta'),
    landscapeResumeBtn: q<HTMLButtonElement>('#landscapeResumeBtn'),
    practicePanel: q<HTMLElement>('#practicePanel'),
    tempoSummaryText: q<HTMLElement>('#tempoSummaryText'),
    resetTempoBtn: q<HTMLButtonElement>('#resetTempoBtn'),
    stopPlaybackBtn: q<HTMLButtonElement>('#stopPlaybackBtn'),
    prevBarBtn: q<HTMLButtonElement>('#prevBarBtn'),
    nextBarBtn: q<HTMLButtonElement>('#nextBarBtn'),
    barPositionText: q<HTMLElement>('#barPositionText'),
    loopStartInput: q<HTMLInputElement>('#loopStartInput'),
    loopEndInput: q<HTMLInputElement>('#loopEndInput'),
    loopToggleBtn: q<HTMLButtonElement>('#loopToggleBtn'),
    loopCountBadge: q<HTMLElement>('#loopCountBadge'),
    countInToggleBtn: q<HTMLButtonElement>('#countInToggleBtn'),
    metronomeToggleBtn: q<HTMLButtonElement>('#metronomeToggleBtn'),
    stepUpToggleBtn: q<HTMLButtonElement>('#stepUpToggleBtn'),
    playbackTargetBar: q<HTMLElement>('#playbackTargetBar'),
    trackControlsList: q<HTMLElement>('#trackControlsList'),
    segmentNoteInput: q<HTMLInputElement>('#segmentNoteInput'),
    saveSegmentBtn: q<HTMLButtonElement>('#saveSegmentBtn'),
    savedSegmentsList: q<HTMLElement>('#savedSegmentsList'),
    autoScrollBanner: q<HTMLElement>('#autoScrollBanner'),
    autoScrollStatusText: q<HTMLElement>('#autoScrollStatusText'),
    asSpeedLabel: q<HTMLElement>('#asSpeedLabel'),
    autoScrollPauseBtn: q<HTMLButtonElement>('#autoScrollPauseBtn'),
    autoScrollResumeBtn: q<HTMLButtonElement>('#autoScrollResumeBtn'),
    autoScrollStopBtn: q<HTMLButtonElement>('#autoScrollStopBtn'),
    pageTurnRunway: q<HTMLButtonElement>('#pageTurnRunway'),
    runwayPreviewText: q<HTMLElement>('#runwayPreviewText'),
    readerToolsPanel: q<HTMLElement>('#readerToolsPanel'),
    readerToolsBtn: q<HTMLButtonElement>('#readerToolsBtn'),
    autoScrollToggleBtn: q<HTMLButtonElement>('#autoScrollToggleBtn'),
    quickImmersiveBtn: q<HTMLButtonElement>('#quickImmersiveBtn'),
    readingModeToggle: q<HTMLButtonElement>('#readingModeToggle'),
    readingModeLabel: q<HTMLElement>('#readingModeLabel'),
    runwayToggleBtn: q<HTMLButtonElement>('#runwayToggleBtn'),
    zoomOutBtn: q<HTMLButtonElement>('#zoomOutBtn'),
    zoomResetBtn: q<HTMLButtonElement>('#zoomResetBtn'),
    zoomInBtn: q<HTMLButtonElement>('#zoomInBtn'),
    toolsSpeedReadout: q<HTMLElement>('#toolsSpeedReadout'),
    exitImmersiveBtn: q<HTMLButtonElement>('#exitImmersiveButton'),
    standDock: q<HTMLElement>('#standDock'),
    file: q<HTMLInputElement>('#fileInput'),
    zipFile: q<HTMLInputElement>('#zipInput'),
    coverFile: q<HTMLInputElement>('#coverInput'),
    player: q<HTMLElement>('#floatPlayer'),
    play: q<HTMLButtonElement>('#playButton'),
    bpm: q<HTMLButtonElement>('#bpmValue'),
    progress: q<HTMLElement>('#scoreProgress'),
    landscapePage: q<HTMLElement>('#landscapePage'),
    prevPage: q<HTMLButtonElement>('#prevPage'),
    nextPage: q<HTMLButtonElement>('#nextPage'),
    addMarkerButton: q<HTMLButtonElement>('#addMarkerButton'),
    noteFab: q<HTMLButtonElement>('#noteFab'),
    scrim: q<HTMLElement>('#drawerScrim'),
    library: q<HTMLElement>('#libraryDrawer'),
    libraryList: q<HTMLElement>('#libraryList'),
    libraryTagStrip: q<HTMLElement>('#libraryTagStrip'),
    recentStrip: q<HTMLElement>('#recentStrip'),
    librarySearch: q<HTMLInputElement>('#librarySearch'),
    songMeta: q<HTMLElement>('#songMeta'),
    versionLabel: q<HTMLInputElement>('#songVersionLabel'),
    author: q<HTMLInputElement>('#songAuthor'),
    tuning: q<HTMLInputElement>('#songTuning'),
    capo: q<HTMLInputElement>('#songCapo'),
    defaultBpm: q<HTMLInputElement>('#songDefaultBpm'),
    tagsInput: q<HTMLInputElement>('#songTags'),
    pageManager: q<HTMLElement>('#pageManager'),
    trashPanel: q<HTMLElement>('#trashPanel'),
    themeToggle: q<HTMLButtonElement>('#themeToggleButton'),
    themeToggleLabel: q<HTMLElement>('#themeToggleLabel'),
    fontScaleToggle: q<HTMLButtonElement>('#fontScaleToggleButton'),
    fontScaleToggleLabel: q<HTMLElement>('#fontScaleToggleLabel'),
    restoreSampleBtn: q<HTMLButtonElement>('#restoreSampleButton'),
    immersive: q<HTMLButtonElement>('#immersiveButton'),
    wakeLock: q<HTMLButtonElement>('#wakeLockButton'),
    renameSong: q<HTMLButtonElement>('#renameSongButton'),
    changeCover: q<HTMLButtonElement>('#changeCoverButton'),
    clearCover: q<HTMLButtonElement>('#clearCoverButton'),
    deleteSong: q<HTMLButtonElement>('#deleteSongButton'),
    exportZip: q<HTMLButtonElement>('#exportZipButton'),
    importZip: q<HTMLButtonElement>('#importZipButton'),
    recentDelete: q<HTMLButtonElement>('#recentDeleteButton'),
    noteDrawer: q<HTMLElement>('#noteDrawer'),
    noteEditor: q<HTMLTextAreaElement>('#noteEditor'),
    noteSaved: q<HTMLElement>('#noteSaved'),
    markerList: q<HTMLElement>('#markerList'),
    markerModal: q<HTMLElement>('#markerModal'),
    markerModalTitle: q<HTMLElement>('#markerModalTitle'),
    markerAnchorSummary: q<HTMLElement>('#markerAnchorSummary'),
    markerNoteInput: q<HTMLTextAreaElement>('#markerNoteInput'),
    markerBpmInput: q<HTMLInputElement>('#markerBpmInput'),
    saveMarkerButton: q<HTMLButtonElement>('#saveMarkerButton'),
    importModal: q<HTMLElement>('#importModal'),
    importFileList: q<HTMLElement>('#importFileList'),
    importCount: q<HTMLElement>('#importCount'),
    newSongModal: q<HTMLElement>('#newSongModal'),
    newSongName: q<HTMLInputElement>('#newSongName'),
    songModalTitle: q<HTMLElement>('#songModalTitle'),
    songModalHint: q<HTMLElement>('#songModalHint'),
    wrapUpModal: q<HTMLElement>('#wrapUpModal'),
    wrapUpSummary: q<HTMLElement>('#wrapUpSummary'),
    wrapUpBpmInput: q<HTMLInputElement>('#wrapUpBpmInput'),
    wrapUpRepsInput: q<HTMLInputElement>('#wrapUpRepsInput'),
    wrapUpFocusInput: q<HTMLInputElement>('#wrapUpFocusInput'),
  }

  els.themeToggleLabel.textContent = `主题：${THEME_LABELS[state.theme]}`
  els.fontScaleToggleLabel.textContent = `字号：${state.fontScale === 'large' ? '大字' : '标准'}`
  applyTheme(state.theme)
  applyFontScale(state.fontScale)

  function hasSongs(): boolean {
    return state.songs.length > 0
  }

  function currentSong(): SongDocument {
    return state.songs.find((song) => song.id === state.currentSongId) || state.songs[0] || EMPTY_PLACEHOLDER_SONG
  }

  function saveSongs(): boolean {
    const res = safePersistSnapshot(storage, state.songs, state.currentSongId, state.trash)
    if (!res.ok) {
      setStatus(res.error || '存储空间不足，已回滚本次保存', true)
      return false
    }
    return true
  }

  function setStatus(text: string, error = false, undoTrashId: string | null = null): void {
    els.statusText.textContent = text
    state.undoTrashId = undoTrashId
    els.statusUndoBtn.hidden = !undoTrashId
    els.status.classList.toggle('has-action', Boolean(undoTrashId))
    els.status.classList.toggle('error', error)
    els.status.classList.toggle('visible', Boolean(text))
    window.clearTimeout(state.statusTimer)
    if (!error && text) {
      state.statusTimer = window.setTimeout(() => {
        els.status.classList.remove('visible')
        state.undoTrashId = null
        els.statusUndoBtn.hidden = true
        els.status.classList.remove('has-action')
      }, undoTrashId ? 6000 : 2200)
    }
  }

  function renderSampleGuideBar(): void {
    if (!hasSongs()) {
      els.sampleGuideBar.hidden = true
      return
    }
    const song = currentSong()
    if (!song.isSample || !song.sampleGuide) {
      els.sampleGuideBar.hidden = true
      return
    }
    els.sampleGuideBar.hidden = false
    els.sampleGoalText.textContent = song.sampleGuide.goal
    els.sampleFingeringText.textContent = song.sampleGuide.fingering
    els.sampleStepsText.textContent = song.sampleGuide.steps
    els.sampleSelfCheckText.textContent = song.sampleGuide.selfCheck
    els.sampleGuideBody.hidden = !state.sampleGuideExpanded
    els.toggleSampleGuideBtn.textContent = state.sampleGuideExpanded ? '收起练法' : '展开练法'
    els.toggleSampleGuideBtn.setAttribute('aria-expanded', String(state.sampleGuideExpanded))
  }

  function setTitle(title: string): void {
    els.title.textContent = title
    els.title.title = title
    els.noteTitle.textContent = title
    document.title = `Juitar · ${title}`
    if (!hasSongs()) {
      els.versionPill.hidden = true
      return
    }
    const song = currentSong()
    const summary = summarizeSongVersion(song, state.songs)
    const showPill = Boolean(summary.hasDuplicateTitle || song.versionLabel || song.capo > 0 || (song.tuning && song.tuning !== 'Standard'))
    if (showPill) {
      els.versionPill.textContent = summary.compactLine
      els.versionPill.title = summary.compactLine
      els.versionPill.hidden = false
    } else {
      els.versionPill.hidden = true
    }
  }

  async function applyKeepAwake(desired: boolean): Promise<void> {
    if (desired) {
      window.JuitarAndroid?.setKeepScreenOn?.(true)
      const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }
      if (!state.wakeLock && nav.wakeLock) {
        try {
          state.wakeLock = await nav.wakeLock.request('screen')
        } catch { /* ignore unsupported/hidden wakeLock */ }
      }
      return
    }
    if (state.keepAwakeManual) return
    window.JuitarAndroid?.setKeepScreenOn?.(false)
    if (state.wakeLock) {
      await state.wakeLock.release().catch(() => {})
      state.wakeLock = null
    }
  }

  const autoScroll = new AutoScrollController({
    getScrollPosition: () => ({
      scrollTop: els.scroll.scrollTop,
      maxScrollTop: Math.max(0, els.scroll.scrollHeight - els.scroll.clientHeight),
    }),
    applyScrollTop: (nextTop) => {
      state.lastAutoScrollTop = nextTop
      els.scroll.scrollTop = nextTop
    },
    onStateChange: (snapshot) => {
      syncAutoScrollUi(snapshot)
    },
    onWakeLockHint: (keep) => {
      void applyKeepAwake(keep || state.keepAwakeManual)
    },
  })

  function syncAutoScrollUi(snapshot: AutoScrollSnapshot): void {
    els.asSpeedLabel.textContent = String(snapshot.speedPxPerSec)
    els.toolsSpeedReadout.textContent = `${snapshot.speedPxPerSec} px/s`
    if (snapshot.phase === 'idle') {
      els.autoScrollBanner.hidden = true
      els.autoScrollToggleBtn.classList.remove('active')
      return
    }
    els.autoScrollBanner.hidden = false
    els.autoScrollToggleBtn.classList.add('active')
    els.autoScrollPauseBtn.hidden = snapshot.phase !== 'scrolling'
    els.autoScrollResumeBtn.hidden = !(
      snapshot.phase === 'paused_user' ||
      snapshot.phase === 'paused_manual' ||
      snapshot.phase === 'paused_background'
    )
    if (snapshot.phase === 'countdown') {
      els.autoScrollStatusText.textContent = `拿琴倒数 ${snapshot.countdownRemaining}s`
    } else if (snapshot.phase === 'scrolling') {
      els.autoScrollStatusText.textContent = `自动滚谱中 · ${snapshot.speedPxPerSec} px/s`
    } else if (snapshot.phase === 'paused_user') {
      els.autoScrollStatusText.textContent = '手动滚动已让位 · 自动滚谱已暂停'
    } else if (snapshot.phase === 'paused_background') {
      els.autoScrollStatusText.textContent = '切回前台 · 自动滚谱已暂停'
    } else if (snapshot.phase === 'paused_manual') {
      els.autoScrollStatusText.textContent = '自动滚谱已暂停'
    } else {
      els.autoScrollStatusText.textContent = '已滚动到谱面末尾'
    }
  }

  function setToolsPanelOpen(open: boolean): void {
    state.toolsOpen = open
    els.readerToolsPanel.hidden = !open
    els.readerToolsBtn.setAttribute('aria-expanded', open ? 'true' : 'false')
    els.readerToolsBtn.classList.toggle('active', open)
  }

  function applyReadingModeAndZoomUi(): void {
    const song = currentSong()
    const isPaged = song.readingMode === 'paged'
    els.shell.classList.toggle('paged-mode', isPaged)
    els.readingModeLabel.textContent = isPaged ? '分页阅读' : '连续阅读'
    els.readingModeToggle.innerHTML = `${isPaged ? ICONS.paged : ICONS.continuous}<span id="readingModeLabel">${isPaged ? '分页阅读' : '连续阅读'}</span>`
    els.runwayToggleBtn.textContent = `翻页跑道：${song.runwayEnabled ? '开' : '关'}`

    const scale = Math.max(1, Math.min(2.5, Number(song.zoomScale) || 1))
    els.host.style.setProperty('--zoom-scale', String(scale))
    els.host.classList.toggle('zoomed', scale > 1.01)
    els.zoomResetBtn.textContent = scale <= 1.01 ? '100% 适宽' : `${Math.round(scale * 100)}%`

    if (isPaged) {
      const activeKey = state.currentUnitKey || state.logicalUnits[0]?.unitKey || ''
      els.host.querySelectorAll<HTMLElement>('.logical-page').forEach((node) => {
        node.classList.toggle('is-current-page', node.dataset.unitKey === activeKey)
      })
    } else {
      els.host.querySelectorAll<HTMLElement>('.logical-page').forEach((node) => {
        node.classList.remove('is-current-page')
      })
    }
    updatePageTurnRunway()
  }

  function updatePageTurnRunway(): void {
    const song = currentSong()
    if (!song.runwayEnabled || state.immersive || state.logicalUnits.length <= 1) {
      els.pageTurnRunway.hidden = true
      return
    }
    const idx = Math.max(0, state.logicalUnits.findIndex((u) => u.unitKey === state.currentUnitKey))
    const next = state.logicalUnits[idx + 1]
    if (!next) {
      els.pageTurnRunway.hidden = true
      return
    }
    // Show runway in paged mode or whenever user has >1 page and runway is enabled (only in paged mode or near page bottom in continuous mode so portrait score area stays >=84%!)
    if (song.readingMode !== 'paged') {
      els.pageTurnRunway.hidden = true
      return
    }
    const nextLabel = next.pdfPageNum
      ? `第 ${next.displayPageNum} / ${next.totalDisplayPages} 页 · PDF #${next.pdfPageNum}`
      : `第 ${next.displayPageNum} / ${next.totalDisplayPages} 页 · ${next.pageName}`
    els.runwayPreviewText.textContent = nextLabel
    els.pageTurnRunway.hidden = false
  }

  function renderHeatmapRail(): void {
    const song = currentSong()
    const hotspots = computeDifficultyHotspots(song, state.logicalUnits)
    if (!hotspots.length) {
      els.heatmapRail.hidden = true
      els.heatmapRail.replaceChildren()
      return
    }
    els.heatmapRail.hidden = false
    els.heatmapRail.innerHTML = hotspots
      .map((spot) => `
        <button
          type="button"
          class="heatmap-pip intensity-${spot.intensity}"
          style="top: ${spot.trackPercent}%"
          data-hotspot-marker="${escapeHtml(spot.marker.id)}"
          data-hits="${spot.practiceHits}"
          aria-label="难点热区：第 ${spot.displayPageNum} 页，${escapeHtml(spot.marker.note || spot.marker.label)}（已回放 ${spot.practiceHits} 次）"
          title="第 ${spot.displayPageNum} 页 · ${escapeHtml(spot.marker.note || spot.marker.label)}（已练 ${spot.practiceHits} 次）"
        ></button>
      `)
      .join('')

    els.heatmapRail.querySelectorAll<HTMLButtonElement>('[data-hotspot-marker]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const marker = song.markers.find((m) => m.id === btn.dataset.hotspotMarker)
        if (!marker) return
        marker.practiceHits = Math.max(1, (marker.practiceHits || 1) + 1)
        marker.updatedAt = Date.now()
        song.resume = {
          anchor: { ...marker.anchor },
          bpm: marker.bpm || song.defaultBpm,
          markerId: marker.id,
          notePreview: marker.note,
          updatedAt: Date.now(),
        }
        saveSongs()
        restoreAnchorNow(marker.anchor)
        pulseMarker(marker.id)
        renderHeatmapRail()
        updateResumeCapsule()
        setStatus(`已跳转难点热区（第 ${marker.practiceHits} 次回放）`)
      })
    })
  }

  function revokeObjectUrls(): void {
    state.objectUrls.forEach((url) => URL.revokeObjectURL(url))
    state.objectUrls = []
  }

  function revokeThumbnailUrls(): void {
    state.thumbnailUrls.forEach((url) => URL.revokeObjectURL(url))
    state.thumbnailUrls = []
  }

  const playback = new PlaybackCoordinator({
    playingStateValue: 1,
    onSnapshotChange: (snap) => syncPlaybackUi(snap),
    onBarChanged: (_barIndex, _barNum, pageId) => {
      if (state.playing && pageId) {
        const cursor = els.host.querySelector<HTMLElement>('.at-cursor-beat, .at-cursor-bar')
        if (cursor) {
          const sr = els.scroll.getBoundingClientRect()
          const cr = cursor.getBoundingClientRect()
          if (cr.top < sr.top + 36 || cr.bottom > sr.bottom - 36) {
            cursor.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        }
      }
    },
    onLoopCompleted: (cycle, snap) => {
      setStatus(`A–B 循环完成第 ${cycle.cycleIndex} 遍（${snap.effectiveBpm} BPM）`)
    },
    onError: (msg) => setStatus(`谱面错误：${msg}`, true),
  })

  function setPracticePanelOpen(open: boolean): void {
    state.practicePanelOpen = open
    if (open) setToolsPanelOpen(false)
    els.practicePanel.hidden = !open
    els.bpm.setAttribute('aria-expanded', open ? 'true' : 'false')
    els.bpm.classList.toggle('active', open)
    if (open) renderSavedSegmentsList()
  }

  function syncPlaybackUi(snap: PlaybackSnapshot): void {
    state.playing = snap.isPlaying
    state.bpm = snap.effectiveBpm
    els.play.classList.toggle('playing', snap.isPlaying)
    els.play.innerHTML = snap.isPlaying ? ICONS.pause : ICONS.play
    const ratioShort = `${snap.speedRatio.toFixed(2).replace(/\.00$/, '.0').replace(/(\.\d)0$/, '$1')}×`
    const narrowPortrait = window.innerWidth <= 430
    els.bpm.textContent = narrowPortrait
      ? `${snap.effectiveBpm}·${ratioShort}`
      : `${snap.effectiveBpm} BPM · ${ratioShort}`
    els.bpm.setAttribute(
      'aria-label',
      `速度 ${snap.effectiveBpm} BPM，倍率 ${ratioShort}，原速 ${snap.originalBpm} BPM，点击展开循环与变速练习面板`,
    )
    els.tempoSummaryText.textContent = formatTempoSummary(snap.originalBpm, snap.speedRatio, snap.sectionBpm)
    els.barPositionText.textContent = `小节 ${snap.currentBarNumber} / ${snap.totalBars}`
    els.loopStartInput.max = String(Math.max(1, snap.totalBars))
    els.loopEndInput.max = String(Math.max(1, snap.totalBars))
    if (snap.loopStartBar && document.activeElement !== els.loopStartInput) {
      els.loopStartInput.value = String(snap.loopStartBar)
    }
    if (snap.loopEndBar && document.activeElement !== els.loopEndInput) {
      els.loopEndInput.value = String(snap.loopEndBar)
    }
    els.loopToggleBtn.classList.toggle('active', snap.loopEnabled)
    els.loopToggleBtn.textContent = snap.loopEnabled
      ? `循环中 ${snap.loopStartBar}–${snap.loopEndBar}`
      : 'A–B 循环'
    els.loopCountBadge.hidden = !snap.loopEnabled && snap.loopCompletedCount === 0
    els.loopCountBadge.textContent = `已循环 ${snap.loopCompletedCount} 遍`

    els.countInToggleBtn.classList.toggle('active', snap.countInEnabled)
    els.countInToggleBtn.textContent = `预备拍：${snap.countInEnabled ? '开' : '关'}`
    els.metronomeToggleBtn.classList.toggle('active', snap.metronomeEnabled)
    els.metronomeToggleBtn.textContent = `节拍器：${snap.metronomeEnabled ? '开' : '关'}`
    els.stepUpToggleBtn.classList.toggle('active', snap.stepUpEnabled)
    els.stepUpToggleBtn.textContent = `逐轮提速：${snap.stepUpEnabled ? '+5%' : '关'}`

    els.practicePanel.querySelectorAll<HTMLButtonElement>('[data-speed-ratio]').forEach((btn) => {
      const val = Number(btn.dataset.speedRatio)
      btn.classList.toggle('active', Math.abs(val - snap.speedRatio) < 0.015)
    })

    // Multi-track controls (only when >=2 tracks)
    if (snap.tracks.length > 1) {
      els.trackControlsList.hidden = false
      els.trackControlsList.innerHTML = snap.tracks.map((t) => `
        <div class="track-row">
          <button type="button" class="track-name-btn ${t.visible ? 'active' : ''}" data-track-select="${t.index}">${escapeHtml(t.name)}</button>
          <button type="button" class="track-mini-btn ${t.muted ? 'active' : ''}" data-track-mute="${t.index}" aria-label="静音 ${escapeHtml(t.name)}">M</button>
          <button type="button" class="track-mini-btn ${t.solo ? 'active' : ''}" data-track-solo="${t.index}" aria-label="独奏 ${escapeHtml(t.name)}">S</button>
        </div>
      `).join('') + `<button type="button" class="track-mini-btn" data-track-all>全部音轨</button>`
      els.trackControlsList.querySelectorAll<HTMLButtonElement>('[data-track-mute]').forEach((b) => {
        b.addEventListener('click', () => playback.toggleTrackMute(Number(b.dataset.trackMute)))
      })
      els.trackControlsList.querySelectorAll<HTMLButtonElement>('[data-track-solo]').forEach((b) => {
        b.addEventListener('click', () => playback.toggleTrackSolo(Number(b.dataset.trackSolo)))
      })
      els.trackControlsList.querySelectorAll<HTMLButtonElement>('[data-track-select]').forEach((b) => {
        b.addEventListener('click', () => playback.selectVisibleTrack(Number(b.dataset.trackSelect)))
      })
      els.trackControlsList.querySelector('[data-track-all]')?.addEventListener('click', () => playback.selectVisibleTrack('all'))
    } else {
      els.trackControlsList.hidden = true
      els.trackControlsList.replaceChildren()
    }

    // Playable target page switcher (when song has >=2 playable structured pages)
    const song = currentSong()
    const playablePages = song.pages.filter((p) => p.type === 'alphatex' || p.type === 'musicxml' || p.type === 'gp')
    if (playablePages.length > 1) {
      els.playbackTargetBar.hidden = false
      els.playbackTargetBar.innerHTML = playablePages.map((p, idx) => `
        <button type="button" class="tool-chip ${p.id === snap.activePageId ? 'active' : ''}" data-switch-target="${escapeHtml(p.id)}">目标${idx + 1}: ${escapeHtml(stripExt(p.name).slice(0, 12))}</button>
      `).join('')
      els.playbackTargetBar.querySelectorAll<HTMLButtonElement>('[data-switch-target]').forEach((b) => {
        b.addEventListener('click', () => { void switchPlaybackTarget(b.dataset.switchTarget || '') })
      })
    } else {
      els.playbackTargetBar.hidden = true
      els.playbackTargetBar.replaceChildren()
    }
  }

  function renderSavedSegmentsList(): void {
    const song = currentSong()
    if (!song.segments.length) {
      els.savedSegmentsList.hidden = true
      els.savedSegmentsList.replaceChildren()
      return
    }
    els.savedSegmentsList.hidden = false
    els.savedSegmentsList.innerHTML = song.segments.map((seg) => `
      <div class="segment-item" data-load-segment="${escapeHtml(seg.id)}">
        <div class="segment-copy">
          <strong>${escapeHtml(seg.title)} · ${seg.bpm} BPM (${Math.round((seg.speedRatio || 1) * 100)}%)${seg.countInBeats > 0 ? ' · 预备拍' : ''}</strong>
          ${seg.note ? `<small>${escapeHtml(seg.note)}</small>` : ''}
        </div>
        <button type="button" class="segment-del-btn" data-del-segment="${escapeHtml(seg.id)}" aria-label="删除片段">${ICONS.trash}</button>
      </div>
    `).join('')
    els.savedSegmentsList.querySelectorAll<HTMLElement>('[data-load-segment]').forEach((row) => {
      row.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).closest('[data-del-segment]')) return
        const seg = song.segments.find((s) => s.id === row.dataset.loadSegment)
        if (!seg) return
        void applySavedSegment(seg.id, false)
      })
    })
    els.savedSegmentsList.querySelectorAll<HTMLButtonElement>('[data-del-segment]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        if (deletePracticeSegment(song, btn.dataset.delSegment || '')) {
          saveSongs()
          renderSavedSegmentsList()
          updateResumeCapsule()
          setStatus('已删除练习片段')
        }
      })
    })
  }

  async function applySavedSegment(segmentId: string, startPlaying = false): Promise<void> {
    const song = currentSong()
    const seg = song.segments.find((s) => s.id === segmentId)
    if (!seg) return
    if (seg.anchor.pageId && seg.anchor.pageId !== playback.getActivePageId()) {
      const targetPage = song.pages.find((p) => p.id === seg.anchor.pageId)
      if (targetPage && (targetPage.type === 'alphatex' || targetPage.type === 'musicxml' || targetPage.type === 'gp')) {
        await switchPlaybackTarget(targetPage.id)
      }
    }
    playback.setSpeedRatio(seg.speedRatio || 1)
    playback.setCountIn((seg.countInBeats || 0) > 0)
    if (seg.loopA && seg.loopB) {
      playback.setLoopRange(seg.loopA, seg.loopB, true)
    }
    els.segmentNoteInput.value = seg.note || ''
    restoreAnchorNow(seg.anchor)
    song.resume = {
      anchor: { ...seg.anchor },
      bpm: seg.bpm,
      segmentId: seg.id,
      notePreview: seg.note || seg.title,
      updatedAt: Date.now(),
    }
    saveSongs()
    updateResumeCapsule()
    if (startPlaying) {
      playback.playPause()
      setStatus(`已按上次设置开练：${seg.title}`)
    } else {
      setStatus(`已载入片段：${seg.title}`)
    }
  }

  function destroyApi(): void {
    playback.deactivateAll()
    for (const staticApi of state.staticVectorApis.values()) {
      try { staticApi.destroy?.() } catch { /* ignore */ }
    }
    state.staticVectorApis.clear()
  }

  function clearScore(nextToken: EpochToken): void {
    void nextToken
    autoScroll.stop()
    setPracticePanelOpen(false)
    destroyApi()
    for (const mgr of state.pdfManagers.values()) mgr.destroy()
    state.pdfManagers.clear()
    revokeObjectUrls()
    els.host.replaceChildren()
    els.host.className = 'score-host'
    state.hasVector = false
    state.playing = false
    els.player.hidden = true
    els.standDock.classList.remove('has-player')
    els.heatmapRail.hidden = true
    els.pageTurnRunway.hidden = true
  }

  function updateResumeCapsule(): void {
    if (!hasSongs()) {
      els.resumeBar.hidden = true
      els.landscapeResumeBtn.hidden = true
      return
    }
    const song = currentSong()
    const resume = song.resume
    if (!resume) {
      els.resumeBar.hidden = true
      els.landscapeResumeBtn.hidden = true
      return
    }
    if (song.lastWrapUp && song.lastWrapUp.recordedAt >= resume.updatedAt) {
      els.resumeText.textContent = formatWrapUpCapsuleText(song.lastWrapUp)
      els.resumeCta.textContent = '继续上次'
      els.resumeBar.hidden = false
      els.landscapeResumeBtn.hidden = false
      return
    }
    const seg = resume.segmentId ? song.segments.find((s) => s.id === resume.segmentId) : undefined
    if (seg) {
      els.resumeText.textContent = formatSegmentCapsuleText(seg)
      els.resumeCta.textContent = '一键开练'
      els.resumeBar.hidden = false
      els.landscapeResumeBtn.hidden = false
      return
    }
    const unit = findUnitByAnchor(state.logicalUnits, resume.anchor)
    const pageLabel = unit
      ? `第 ${unit.displayPageNum} / ${unit.totalDisplayPages} 页`
      : resume.anchor.pdfPageNum
        ? `第 ${resume.anchor.pdfPageNum} 页`
        : '上次位置'
    const preview = (resume.notePreview || '').trim()
    const compactText = preview
      ? `续练 · ${pageLabel} · ${preview.slice(0, 22)}${preview.length > 22 ? '…' : ''} · ${resume.bpm} BPM`
      : `续练 · ${pageLabel} · ${resume.bpm} BPM`
    els.resumeText.textContent = compactText
    els.resumeCta.textContent = '回到标记'
    els.resumeBar.hidden = false
    els.landscapeResumeBtn.hidden = false
  }

  function refreshProgressDisplay(): void {
    const total = state.logicalUnits.length
    els.standDock.classList.toggle('single-page', total <= 1)
    if (total === 0) {
      els.progress.textContent = '暂无谱页'
      els.landscapePage.textContent = '0 / 0'
      els.prevPage.disabled = true
      els.nextPage.disabled = true
      els.pageTurnRunway.hidden = true
      return
    }
    const activeIndex = Math.max(0, state.logicalUnits.findIndex((u) => u.unitKey === state.currentUnitKey))
    const displayNum = activeIndex + 1
    els.progress.textContent = formatPageProgress(displayNum, total)
    els.landscapePage.textContent = formatCompactPageProgress(displayNum, total)
    els.prevPage.disabled = activeIndex <= 0
    els.nextPage.disabled = activeIndex >= total - 1
    if (currentSong().readingMode === 'paged') applyReadingModeAndZoomUi()
    else updatePageTurnRunway()
  }

  function renderMarkersOnScore(): void {
    const song = currentSong()
    els.host.querySelectorAll('.marker-layer').forEach((layer) => layer.replaceChildren())
    for (const marker of song.markers) {
      const unitKey = makeUnitKey(marker.anchor.pageId, marker.anchor.pdfPageNum)
      const pageEl =
        els.host.querySelector<HTMLElement>(`.logical-page[data-unit-key="${CSS.escape(unitKey)}"]`) ||
        els.host.querySelector<HTMLElement>(`.logical-page[data-page-id="${CSS.escape(marker.anchor.pageId)}"]`)
      if (!pageEl) continue
      const layer = pageEl.querySelector<HTMLElement>('.marker-layer')
      if (!layer) continue
      const pin = document.createElement('div')
      pin.className = 'page-marker-pin'
      pin.dataset.markerId = marker.id
      if (marker.anchor.pdfPageNum) pin.dataset.pdfPage = String(marker.anchor.pdfPageNum)
      pin.dataset.relY = String(marker.anchor.relY)
      pin.style.top = `${(clamp01(marker.anchor.relY) * 100).toFixed(2)}%`
      pin.innerHTML = `
        <span class="marker-guide-line"></span>
        <button type="button" class="marker-badge" data-marker-open="${escapeHtml(marker.id)}" aria-label="查看标记：${escapeHtml(marker.note || marker.label)}">
          <span class="marker-badge-icon">${ICONS.marker}</span>
          <span class="marker-badge-text">${escapeHtml(marker.note || marker.label)}</span>
        </button>
      `
      pin.querySelector<HTMLButtonElement>('[data-marker-open]')?.addEventListener('click', (event) => {
        event.stopPropagation()
        openMarkerModal(marker.anchor, marker)
      })
      layer.append(pin)
    }
    renderHeatmapRail()
  }

  function renderMarkerListInDrawer(): void {
    const song = currentSong()
    if (!song.markers.length) {
      els.markerList.innerHTML = '<div class="marker-empty">暂无位置标记，滑到难点后点击底栏「标记」即可锚定页内位置。</div>'
      return
    }
    els.markerList.innerHTML = song.markers
      .map((marker) => {
        const unit = findUnitByAnchor(state.logicalUnits, marker.anchor)
        const where = unit
          ? `第 ${unit.displayPageNum} / ${unit.totalDisplayPages} 页 · ${Math.round(marker.anchor.relY * 100)}%`
          : marker.anchor.pdfPageNum
            ? `第 ${marker.anchor.pdfPageNum} 页 · ${Math.round(marker.anchor.relY * 100)}%`
            : `${Math.round(marker.anchor.relY * 100)}%`
        const hits = Math.max(1, Number(marker.practiceHits) || 1)
        return `
          <div class="marker-list-item" data-marker-jump="${escapeHtml(marker.id)}">
            <div class="marker-list-copy">
              <strong>${escapeHtml(where)}${marker.bpm ? ` · ${marker.bpm} BPM` : ''} · 已练 ${hits} 次</strong>
              <p>${escapeHtml(marker.note || marker.label)}</p>
            </div>
            <button type="button" class="marker-list-del" data-marker-delete="${escapeHtml(marker.id)}" aria-label="删除标记">${ICONS.trash}</button>
          </div>
        `
      })
      .join('')

    els.markerList.querySelectorAll<HTMLElement>('[data-marker-jump]').forEach((row) => {
      row.addEventListener('click', (event) => {
        if ((event.target as HTMLElement).closest('[data-marker-delete]')) return
        const marker = song.markers.find((m) => m.id === row.dataset.markerJump)
        if (!marker) return
        marker.practiceHits = Math.max(1, (marker.practiceHits || 1) + 1)
        saveSongs()
        closeNotes()
        restoreAnchorNow(marker.anchor)
        pulseMarker(marker.id)
        renderHeatmapRail()
      })
    })
    els.markerList.querySelectorAll<HTMLButtonElement>('[data-marker-delete]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.stopPropagation()
        const id = btn.dataset.markerDelete
        song.markers = song.markers.filter((m) => m.id !== id)
        if (song.resume?.markerId === id) {
          const fallback = song.markers[0]
          song.resume = fallback
            ? { anchor: fallback.anchor, bpm: fallback.bpm || song.defaultBpm, markerId: fallback.id, notePreview: fallback.note, updatedAt: Date.now() }
            : null
        }
        song.updatedAt = Date.now()
        saveSongs()
        renderMarkersOnScore()
        renderMarkerListInDrawer()
        updateResumeCapsule()
        setStatus('已删除位置标记')
      })
    })
  }

  function pulseMarker(markerId: string): void {
    const pin = els.host.querySelector<HTMLElement>(`.page-marker-pin[data-marker-id="${CSS.escape(markerId)}"]`)
    if (!pin) return
    pin.classList.remove('pulse')
    void pin.offsetWidth
    pin.classList.add('pulse')
  }

  function syncVisiblePdfWindows(): void {
    if (!state.pdfManagers.size) return
    const scrollRect = els.scroll.getBoundingClientRect()
    const song = currentSong()
    for (const [pageId, mgr] of state.pdfManagers.entries()) {
      const visiblePages: number[] = []
      if (song.readingMode === 'paged') {
        const activeUnit = state.logicalUnits.find((u) => u.unitKey === state.currentUnitKey && u.pageId === pageId)
        if (activeUnit?.pdfPageNum) visiblePages.push(activeUnit.pdfPageNum)
      } else {
        const units = els.host.querySelectorAll<HTMLElement>(`.logical-page.pdf-page-unit[data-page-id="${CSS.escape(pageId)}"]`)
        units.forEach((node) => {
          const rect = node.getBoundingClientRect()
          if (rect.bottom >= scrollRect.top - 120 && rect.top <= scrollRect.bottom + 120) {
            const p = Number(node.dataset.pdfPage)
            if (Number.isFinite(p) && p >= 1) visiblePages.push(p)
          }
        })
      }
      if (visiblePages.length) {
        void mgr.updateVisiblePages(visiblePages)
      }
    }
  }

  function captureAndRecordCurrentAnchor(persistImmediately = false): RelativeAnchor | null {
    const song = currentSong()
    if (song.readingMode === 'paged') {
      const unit = state.logicalUnits.find((u) => u.unitKey === state.currentUnitKey) || state.logicalUnits[0]
      if (!unit) return null
      const anchor: RelativeAnchor = {
        songId: song.id,
        pageId: unit.pageId,
        pdfPageNum: unit.pdfPageNum,
        relY: state.activeAnchor?.pageId === unit.pageId && state.activeAnchor?.pdfPageNum === unit.pdfPageNum
          ? state.activeAnchor.relY
          : 0.5,
        relX: 0.5,
      }
      state.activeAnchor = anchor
      song.lastAnchor = anchor
      song.lastPageId = anchor.pageId
      song.lastPdfPageNum = anchor.pdfPageNum
      if (persistImmediately) saveSongs()
      return anchor
    }

    const rects = measurePageRectsFromDom(els.scroll, '.logical-page')
    if (!rects.length) return null
    const captured = captureViewportAnchor(
      song.id,
      els.scroll.scrollTop,
      els.scroll.clientHeight || window.innerHeight,
      rects,
    )
    if (!captured) return null

    state.currentUnitKey = captured.unitKey
    state.activeAnchor = captured.anchor
    song.lastPageId = captured.anchor.pageId
    song.lastPdfPageNum = captured.anchor.pdfPageNum
    song.lastScrollTop = Math.round(els.scroll.scrollTop)
    song.lastAnchor = captured.anchor

    refreshProgressDisplay()
    window.clearTimeout(state.scrollSaveTimer)
    if (persistImmediately) saveSongs()
    else state.scrollSaveTimer = window.setTimeout(saveSongs, 240)
    return captured.anchor
  }

  function restoreAnchorNow(targetAnchor?: RelativeAnchor | null): boolean {
    const song = currentSong()
    const anchor = targetAnchor ?? state.activeAnchor ?? song.lastAnchor ?? song.resume?.anchor
    if (!anchor) return false

    const targetUnitKey = makeUnitKey(anchor.pageId, anchor.pdfPageNum)
    state.activeAnchor = { ...anchor }
    state.currentUnitKey = targetUnitKey
    song.lastPageId = anchor.pageId
    song.lastPdfPageNum = anchor.pdfPageNum
    song.lastAnchor = { ...anchor }

    if (song.readingMode === 'paged') {
      applyReadingModeAndZoomUi()
      els.scroll.scrollTop = 0
      refreshProgressDisplay()
      syncVisiblePdfWindows()
      saveSongs()
      return true
    }

    const rects = measurePageRectsFromDom(els.scroll, '.logical-page')
    if (!rects.length) return false

    const targetScrollTop = computeScrollTopForAnchor(
      anchor,
      els.scroll.clientHeight || window.innerHeight,
      els.scroll.scrollHeight,
      rects,
    )
    if (targetScrollTop === null) return false

    state.isRestoringAnchor = true
    els.scroll.scrollTop = targetScrollTop
    song.lastScrollTop = targetScrollTop
    state.lastViewportW = els.scroll.clientWidth
    state.lastViewportH = els.scroll.clientHeight
    refreshProgressDisplay()
    syncVisiblePdfWindows()
    saveSongs()

    requestAnimationFrame(() => {
      state.isRestoringAnchor = false
    })
    return true
  }

  function stepPage(delta: number): void {
    const nextUnit = stepLogicalUnit(state.logicalUnits, state.currentUnitKey, delta)
    if (!nextUnit) return
    const targetAnchor: RelativeAnchor = {
      songId: currentSong().id,
      pageId: nextUnit.pageId,
      pdfPageNum: nextUnit.pdfPageNum,
      relY: 0.12,
      relX: 0.5,
    }
    const restored = restoreAnchorNow(targetAnchor)
    if (!restored) {
      const node = els.host.querySelector<HTMLElement>(`.logical-page[data-unit-key="${CSS.escape(nextUnit.unitKey)}"]`)
      node?.scrollIntoView({ behavior: 'auto', block: 'start' })
      captureAndRecordCurrentAnchor(true)
    }
  }

  function jumpToPageId(pageId: string): void {
    const unit = state.logicalUnits.find((u) => u.pageId === pageId)
    if (!unit) return
    restoreAnchorNow({
      songId: currentSong().id,
      pageId: unit.pageId,
      pdfPageNum: unit.pdfPageNum,
      relY: 0.12,
      relX: 0.5,
    })
  }

  function setZoomScale(nextScale: number): void {
    const song = currentSong()
    const holdAnchor = state.activeAnchor || captureAndRecordCurrentAnchor(false) || song.lastAnchor
    const clamped = Math.max(1, Math.min(2.5, Number(nextScale.toFixed(2))))
    song.zoomScale = clamped
    song.imageScale = clamped
    song.updatedAt = Date.now()
    saveSongs()
    applyReadingModeAndZoomUi()
    for (const mgr of state.pdfManagers.values()) {
      void mgr.setZoomScale(clamped)
    }
    if (holdAnchor) {
      requestAnimationFrame(() => restoreAnchorNow(holdAnchor))
    }
    setStatus(clamped <= 1.01 ? '已恢复 100% 适宽' : `谱面缩放 ${Math.round(clamped * 100)}%`)
  }

  function setReadingMode(mode: ReadingMode): void {
    const song = currentSong()
    const holdAnchor = state.activeAnchor || captureAndRecordCurrentAnchor(false) || song.lastAnchor
    song.readingMode = mode
    song.updatedAt = Date.now()
    if (mode === 'paged') autoScroll.stop()
    saveSongs()
    applyReadingModeAndZoomUi()
    if (holdAnchor) {
      requestAnimationFrame(() => restoreAnchorNow(holdAnchor))
    }
    setStatus(mode === 'paged' ? '已切换为分页阅读' : '已切换为连续阅读')
  }

  function addMarkerAtCurrentSpot(note: string, bpm?: number): PageMarker | null {
    const song = currentSong()
    const anchor = state.pendingMarkerAnchor || state.activeAnchor || captureAndRecordCurrentAnchor(true) || (
      song.pages[0]
        ? { songId: song.id, pageId: song.pages[0].id, pdfPageNum: song.pages[0].type === 'pdf' ? 1 : undefined, relY: 0.5, relX: 0.5 }
        : null
    )
    if (!anchor) return null

    const cleanNote = note.trim() || '重点练习位置'
    const resolvedBpm = Math.max(40, Math.min(240, Number(bpm) || state.bpm || song.defaultBpm || 90))
    const unit = findUnitByAnchor(state.logicalUnits, anchor)
    const label = unit
      ? `第 ${unit.displayPageNum} / ${unit.totalDisplayPages} 页`
      : anchor.pdfPageNum
        ? `第 ${anchor.pdfPageNum} 页`
        : '谱面标记'
    const now = Date.now()

    let savedMarker: PageMarker
    if (state.editingMarkerId) {
      const existing = song.markers.find((m) => m.id === state.editingMarkerId)
      if (existing) {
        existing.note = cleanNote
        existing.bpm = resolvedBpm
        existing.label = label
        existing.practiceHits = Math.max(1, (existing.practiceHits || 1) + 1)
        existing.updatedAt = now
        savedMarker = existing
      } else {
        savedMarker = { id: uid('marker'), anchor: { ...anchor }, label, note: cleanNote, bpm: resolvedBpm, practiceHits: 1, createdAt: now, updatedAt: now }
        song.markers.unshift(savedMarker)
      }
    } else {
      savedMarker = { id: uid('marker'), anchor: { ...anchor }, label, note: cleanNote, bpm: resolvedBpm, practiceHits: 1, createdAt: now, updatedAt: now }
      song.markers.unshift(savedMarker)
    }

    if (!song.note.trim()) {
      song.note = `${label}：${cleanNote}`
      els.noteEditor.value = song.note
    }

    song.resume = {
      anchor: { ...savedMarker.anchor },
      bpm: resolvedBpm,
      markerId: savedMarker.id,
      notePreview: cleanNote,
      updatedAt: now,
    }
    song.lastAnchor = { ...savedMarker.anchor }
    song.lastPageId = savedMarker.anchor.pageId
    song.lastPdfPageNum = savedMarker.anchor.pdfPageNum
    song.updatedAt = now
    state.activeAnchor = { ...savedMarker.anchor }

    saveSongs()
    renderMarkersOnScore()
    renderMarkerListInDrawer()
    updateResumeCapsule()
    pulseMarker(savedMarker.id)
    setStatus(`已标记 ${label} 并更新续练`)
    return savedMarker
  }

  function openMarkerModal(anchor?: RelativeAnchor | null, existing?: PageMarker | null): void {
    const resolved = anchor || captureAndRecordCurrentAnchor(false) || state.activeAnchor
    if (!resolved) { setStatus('当前曲目没有可标记的谱页', true); return }
    state.pendingMarkerAnchor = { ...resolved }
    state.editingMarkerId = existing ? existing.id : null
    const unit = findUnitByAnchor(state.logicalUnits, resolved)
    const where = unit
      ? `第 ${unit.displayPageNum} / ${unit.totalDisplayPages} 页 · 纵向 ${Math.round(resolved.relY * 100)}%`
      : resolved.pdfPageNum
        ? `第 ${resolved.pdfPageNum} 页 · 纵向 ${Math.round(resolved.relY * 100)}%`
        : `纵向 ${Math.round(resolved.relY * 100)}%`
    els.markerModalTitle.textContent = existing ? '编辑页内指法标记' : '添加页内指法标记'
    els.markerAnchorSummary.textContent = `锚定位置：${where}（旋屏与重开自动保持）`
    els.markerNoteInput.value = existing ? existing.note : ''
    els.markerBpmInput.value = String(existing?.bpm || state.bpm || currentSong().defaultBpm || 90)
    els.markerModal.hidden = false
    requestAnimationFrame(() => els.markerNoteInput.focus())
  }

  function closeMarkerModal(): void {
    els.markerModal.hidden = true
    state.pendingMarkerAnchor = null
    state.editingMarkerId = null
  }

  function createLogicalPageShell(unit: LogicalPageUnit, extraClass: string): HTMLElement {
    const section = document.createElement('section')
    section.className = `score-page logical-page ${extraClass}`
    section.dataset.unitKey = unit.unitKey
    section.dataset.pageId = unit.pageId
    if (unit.pdfPageNum) section.dataset.pdfPage = String(unit.pdfPageNum)
    section.dataset.displayPage = String(unit.displayPageNum)

    const badge = document.createElement('div')
    badge.className = 'page-label'
    badge.textContent = unit.pdfPageNum
      ? `第 ${unit.displayPageNum} / ${unit.totalDisplayPages} 页 · PDF #${unit.pdfPageNum}`
      : `第 ${unit.displayPageNum} / ${unit.totalDisplayPages} 页 · ${unit.pageName}`

    const markerLayer = document.createElement('div')
    markerLayer.className = 'marker-layer'

    section.append(badge, markerLayer)
    return section
  }

  function appendImagePage(page: ScorePage, blob: Blob, unit: LogicalPageUnit): void {
    const stage = createLogicalPageShell(unit, 'image-stage')
    const image = document.createElement('img')
    image.alt = page.name
    image.draggable = false
    image.loading = 'lazy'
    image.decoding = 'async'
    const url = URL.createObjectURL(blob)
    state.objectUrls.push(url)
    image.src = url
    stage.append(image)
    els.host.append(stage)
    stage.addEventListener('dblclick', () => {
      const song = currentSong()
      setZoomScale(song.zoomScale > 1.05 ? 1 : 1.25)
    })
  }

  function appendMissingPage(page: ScorePage, index: number, message = '谱页文件不可用'): void {
    const unit: LogicalPageUnit = {
      unitKey: makeUnitKey(page.id),
      unitIndex: index,
      displayPageNum: index + 1,
      totalDisplayPages: Math.max(1, state.logicalUnits.length),
      pageId: page.id,
      pageIndex: index,
      pageType: page.type,
      pageName: page.name,
    }
    const stage = createLogicalPageShell(unit, 'missing-page')
    const body = document.createElement('div')
    body.className = 'missing-page-copy'
    body.innerHTML = `
      <strong>${escapeHtml(page.name || '未命名谱页')}</strong>
      <p>${escapeHtml(message)}</p>
      <small>请重试加载、重新导入这一页，或从备份恢复曲目。</small>
      <div class="missing-page-actions">
        <button class="missing-retry" type="button">重试加载</button>
        <button class="missing-reimport" type="button">重新导入谱页</button>
      </div>
    `
    body.querySelector<HTMLButtonElement>('.missing-retry')?.addEventListener('click', () => {
      void renderSong(currentSong())
    })
    body.querySelector<HTMLButtonElement>('.missing-reimport')?.addEventListener('click', () => {
      state.reimportPageId = page.id
      els.file.click()
      setStatus(`请选择替换《${page.name || '此谱页'}》的文件`)
    })
    stage.append(body)
    els.host.append(stage)
  }

  async function appendPdfPage(
    song: SongDocument,
    page: ScorePage,
    blob: Blob,
    token: EpochToken,
    targetAnchor: RelativeAnchor | null,
  ): Promise<void> {
    const pdfjs = await getPdfJs()
    if (!epochGuard.isCurrent(token)) return
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise
    if (!epochGuard.isCurrent(token)) {
      pdf.destroy().catch(() => {})
      return
    }

    if (page.pageCount !== pdf.numPages) {
      page.pageCount = pdf.numPages
      saveSongs()
    }

    state.logicalUnits = buildLogicalPageIndex(song.pages)
    refreshProgressDisplay()
    updateResumeCapsule()

    const firstPdfPage = await pdf.getPage(1)
    if (!epochGuard.isCurrent(token)) {
      pdf.destroy().catch(() => {})
      return
    }
    const defaultViewport = firstPdfPage.getViewport({ scale: 1 })
    const defaultRatio = defaultViewport.width / Math.max(1, defaultViewport.height)

    const pdfUnits = state.logicalUnits.filter((u) => u.pageId === page.id)
    const frames = new Map<number, PdfFrameEntry>()
    for (const unit of pdfUnits) {
      const shell = createLogicalPageShell(unit, 'pdf-stage pdf-page-unit')
      const frame = document.createElement('div')
      frame.className = 'pdf-page-frame'
      frame.style.aspectRatio = `${defaultRatio.toFixed(4)}`
      shell.append(frame)
      els.host.append(shell)
      const pNum = unit.pdfPageNum || 1
      frames.set(pNum, { pageNum: pNum, shell, frame })
    }

    const mgr = new PdfRenderManager({
      pdf,
      pageName: page.name,
      frames,
      getRenderWidth: () => Math.max(320, els.scroll.clientWidth || window.innerWidth || 393),
      radius: 2,
      onFirstPageThumbnail: (canvas) => {
        if (page.thumbnail) return
        try {
          const thumb = document.createElement('canvas')
          const thumbW = 220
          const thumbH = Math.max(1, Math.round(canvas.height * (thumbW / Math.max(1, canvas.width))))
          thumb.width = thumbW
          thumb.height = thumbH
          thumb.getContext('2d')?.drawImage(canvas, 0, 0, thumbW, thumbH)
          page.thumbnail = thumb.toDataURL('image/jpeg', 0.55)
          song.updatedAt = Date.now()
          saveSongs()
          renderLibrary()
        } catch { /* ignore headless/mocked canvas */ }
      },
    })
    state.pdfManagers.set(page.id, mgr)
    epochGuard.registerCleanup(() => {
      mgr.destroy()
      state.pdfManagers.delete(page.id)
    })

    renderMarkersOnScore()
    if (targetAnchor && targetAnchor.pageId === page.id) {
      restoreAnchorNow(targetAnchor)
    }

    const initialFocusPage = targetAnchor?.pageId === page.id && targetAnchor.pdfPageNum
      ? Math.max(1, Math.min(pdf.numPages, targetAnchor.pdfPageNum))
      : 1
    await mgr.updateVisiblePages([initialFocusPage])
    if (epochGuard.isCurrent(token) && targetAnchor && targetAnchor.pageId === page.id) {
      restoreAnchorNow(targetAnchor)
    }
  }

  function createAlphaTabApi(
    host: HTMLElement,
    kind: PageSourceKind,
    enablePlayer: boolean,
  ): AlphaTabPlayerApiLike {
    const alphaTab = window.alphaTab
    if (!alphaTab?.AlphaTabApi) {
      throw new Error('当前页面未加载 alphaTab，请使用 npm run dev 或 APK')
    }
    return new alphaTab.AlphaTabApi(host, {
      core: {
        engine: 'svg',
        scriptFile: assetUrl('alphatab/alphaTab.min.js'),
        fontDirectory: assetUrl('font/'),
      },
      display: {
        scale: isMobile ? 0.86 : 1.05,
        staveProfile: kind === 'musicxml' ? 'default' : 'tab',
        layoutMode: 'page',
      },
      player: enablePlayer
        ? {
            enablePlayer: true,
            enableCursor: true,
            enableUserInteraction: true,
            scrollElement: els.scroll,
            scrollMode: 'Off',
            soundFont: assetUrl('soundfont/sonivox.sf2'),
          }
        : {
            enablePlayer: false,
            enableCursor: false,
            enableUserInteraction: false,
          },
    })
  }

  async function appendVectorPage(
    page: ScorePage,
    blob: Blob | null,
    unit: LogicalPageUnit,
    token: EpochToken,
    isActiveTarget: boolean,
  ): Promise<boolean> {
    await ensureExternalLibs()
    if (!epochGuard.isCurrent(token)) return false

    const stage = createLogicalPageShell(unit, `score-vector-page ${isActiveTarget ? 'is-playback-target' : ''}`)
    const headerBar = document.createElement('div')
    headerBar.className = 'vector-target-bar'
    headerBar.innerHTML = isActiveTarget
      ? `<span class="target-pill active">当前播放目标</span>`
      : `<button type="button" class="target-pill" data-activate-player="${escapeHtml(page.id)}">设为播放目标</button>`
    headerBar.querySelector<HTMLButtonElement>('[data-activate-player]')?.addEventListener('click', () => {
      void switchPlaybackTarget(page.id)
    })

    const host = document.createElement('div')
    host.className = 'vector-host'
    stage.append(headerBar, host)
    els.host.append(stage)

    const api = createAlphaTabApi(host, page.type, isActiveTarget)
    if (isActiveTarget) {
      const resumeCtx = resolveNextDayResumeContext(currentSong())
      const matchesResume = resumeCtx && resumeCtx.pageId === page.id
      playback.activateTarget(page.id, page.name, api, matchesResume
        ? {
            speedRatio: resumeCtx.speedRatio,
            loopStartBar: resumeCtx.loopA ?? null,
            loopEndBar: resumeCtx.loopB ?? null,
            loopEnabled: Boolean(resumeCtx.loopA && resumeCtx.loopB),
            countInEnabled: resumeCtx.countInEnabled,
          }
        : undefined)
      if (matchesResume && resumeCtx.note) {
        els.segmentNoteInput.value = resumeCtx.note
      }
      state.hasVector = true
      els.player.hidden = false
      els.standDock.classList.add('has-player')
    } else {
      state.staticVectorApis.set(page.id, api)
    }

    const rendered = new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (ok: boolean) => { if (settled) return; settled = true; resolve(ok) }
      api.renderFinished.on(() => finish(true))
      api.error.on(() => finish(false))
      window.setTimeout(() => finish(false), 12000)
    })

    if (page.type === 'alphatex') {
      const text = page.text || (blob ? await blob.text() : DEFAULT_TEX)
      api.tex(text)
    } else if (blob) {
      api.load(new Uint8Array(await blob.arrayBuffer()))
    } else {
      return false
    }

    const ok = await rendered
    if (!ok) {
      if (isActiveTarget) playback.deactivateAll()
      else {
        try { api.destroy?.() } catch { /* ignore */ }
        state.staticVectorApis.delete(page.id)
      }
      stage.remove()
    }
    return ok
  }

  async function switchPlaybackTarget(pageId: string): Promise<boolean> {
    const song = currentSong()
    const target = song.pages.find((p) => p.id === pageId && (p.type === 'alphatex' || p.type === 'musicxml' || p.type === 'gp'))
    if (!target) return false
    if (state.targetPlayablePageId === pageId && playback.getActivePageId() === pageId) return true
    state.targetPlayablePageId = pageId
    await renderSong(song, false)
    jumpToPageId(pageId)
    setStatus(`已切换播放目标：${target.name}`)
    return true
  }

  async function renderSong(song: SongDocument, isSongSwitch = false): Promise<number> {
    const token = isSongSwitch ? epochGuard.nextSong() : epochGuard.nextRender()
    clearScore(token)
    renderSampleGuideBar()

    if (!hasSongs()) {
      setTitle('我的谱夹（空）')
      state.logicalUnits = []
      state.activeAnchor = null
      state.currentUnitKey = null
      refreshProgressDisplay()
      updateResumeCapsule()
      els.host.innerHTML = `
        <div class="empty-score" id="emptyLibraryState">
          <div class="empty-score-card">
            <strong>谱夹还是空的</strong>
            <p>导入图片、PDF、GP、MusicXML 或 AlphaTex 开始练琴；所有文件离线保存在本机。</p>
            <div class="empty-score-actions">
              <button type="button" class="primary-button" id="emptyImportBtn">导入我的谱子</button>
              <button type="button" class="secondary-button" id="emptyRestoreSampleBtn">恢复示例练习</button>
            </div>
          </div>
        </div>
      `
      els.host.querySelector<HTMLButtonElement>('#emptyImportBtn')?.addEventListener('click', () => {
        state.reimportPageId = null
        els.file.click()
      })
      els.host.querySelector<HTMLButtonElement>('#emptyRestoreSampleBtn')?.addEventListener('click', () => {
        restoreSampleNow()
      })
      hideBootFallback()
      return 0
    }

    setTitle(song.title)
    setStatus(`正在打开《${song.title}》…`)

    const playablePages = song.pages.filter((p) => p.type === 'alphatex' || p.type === 'musicxml' || p.type === 'gp')
    const resumeCtx = resolveNextDayResumeContext(song)
    if (!playablePages.length) {
      state.targetPlayablePageId = null
    } else if (isSongSwitch || !state.targetPlayablePageId || !playablePages.some((p) => p.id === state.targetPlayablePageId)) {
      state.targetPlayablePageId =
        (resumeCtx && playablePages.some((p) => p.id === resumeCtx.pageId) ? resumeCtx.pageId : null) ||
        playablePages[0].id
    }

    state.logicalUnits = buildLogicalPageIndex(song.pages)
    const preferredAnchor = song.lastAnchor || song.resume?.anchor || null
    state.activeAnchor = preferredAnchor ? { ...preferredAnchor } : null
    state.currentUnitKey = preferredAnchor
      ? makeUnitKey(preferredAnchor.pageId, preferredAnchor.pdfPageNum)
      : (state.logicalUnits[0]?.unitKey ?? null)
    refreshProgressDisplay()
    updateResumeCapsule()
    renderMarkerListInDrawer()
    renderSavedSegmentsList()
    applyReadingModeAndZoomUi()

    if (!song.pages.length) {
      els.host.innerHTML = '<div class="empty-score"><strong>还没有谱页</strong><p>点击右上角「导入」，一次选择多张图片或 PDF。</p></div>'
      hideBootFallback()
      return 0
    }

    let failedPages = 0
    for (let index = 0; index < song.pages.length; index += 1) {
      const page = song.pages[index]
      const blob = page.blobId ? await blobStore.readBlob(page.blobId) : null
      if (!epochGuard.isCurrent(token)) return failedPages
      const unit = state.logicalUnits.find((u) => u.pageId === page.id) || {
        unitKey: makeUnitKey(page.id),
        unitIndex: index,
        displayPageNum: index + 1,
        totalDisplayPages: Math.max(1, state.logicalUnits.length),
        pageId: page.id,
        pageIndex: index,
        pageType: page.type,
        pageName: page.name,
      }
      try {
        if (page.type === 'image') {
          if (blob) appendImagePage(page, blob, unit)
          else { failedPages += 1; appendMissingPage(page, index) }
        } else if (page.type === 'pdf') {
          if (blob) await appendPdfPage(song, page, blob, token, preferredAnchor)
          else { failedPages += 1; appendMissingPage(page, index) }
        } else if (page.type === 'gp' || page.type === 'musicxml' || page.type === 'alphatex') {
          if (page.type === 'alphatex' || blob) {
            const ok = await appendVectorPage(page, blob, unit, token, page.id === state.targetPlayablePageId)
            if (!ok) { failedPages += 1; appendMissingPage(page, index, '谱面渲染失败，请重新导入文件') }
          } else { failedPages += 1; appendMissingPage(page, index, '矢量谱文件不可用') }
        } else {
          failedPages += 1
          appendMissingPage(page, index, '暂不支持此谱页格式')
        }
      } catch (error) {
        failedPages += 1
        appendMissingPage(page, index, `加载失败：${error instanceof Error ? error.message : '文件可能已损坏'}`)
      }
    }

    if (!epochGuard.isCurrent(token)) return failedPages

    state.logicalUnits = buildLogicalPageIndex(song.pages)
    applyReadingModeAndZoomUi()
    renderMarkersOnScore()
    renderMarkerListInDrawer()
    updateResumeCapsule()
    hideBootFallback()

    setStatus(
      `${state.logicalUnits.length} 页谱面已打开${failedPages ? `，${failedPages} 页需要重新导入` : ''}`,
      failedPages > 0,
    )

    requestAnimationFrame(() => {
      if (!epochGuard.isCurrent(token)) return
      const restored = restoreAnchorNow(preferredAnchor)
      if (!restored) {
        els.scroll.scrollTop = Number(song.lastScrollTop) || 0
        captureAndRecordCurrentAnchor(false)
      }
      state.lastViewportW = els.scroll.clientWidth
      state.lastViewportH = els.scroll.clientHeight
      refreshProgressDisplay()
      syncVisiblePdfWindows()
    })

    return failedPages
  }

  function syncSongMeta(): void {
    const song = currentSong()
    els.versionLabel.value = song.versionLabel || ''
    els.author.value = song.author || ''
    els.tuning.value = song.tuning || ''
    els.capo.value = String(song.capo || 0)
    els.defaultBpm.value = String(song.defaultBpm || 80)
    els.tagsInput.value = (song.tags || []).join(', ')
  }

  function dismissSampleNow(): void {
    const prevCount = state.songs.length
    state.songs = dismissSampleSongs(state.songs, storage)
    if (state.songs.length === prevCount) {
      setStatus('当前没有示例曲目')
      return
    }
    state.sampleGuideExpanded = false
    state.currentSongId = state.songs[0]?.id || ''
    saveSongs()
    renderLibrary()
    if (hasSongs()) setSong(currentSong())
    void renderSong(currentSong(), true)
    setStatus('已跳过示例练习，可随时在谱夹或空库页恢复')
  }

  function restoreSampleNow(): void {
    const res = restoreOriginalSampleSong(state.songs, storage)
    state.songs = res.songs
    state.currentSongId = res.sampleSong.id
    saveSongs()
    setSong(res.sampleSong)
    closeLibrary()
    void renderSong(res.sampleSong, true)
    setStatus(res.alreadyPresent ? '已切换到示例练习' : '已恢复原创示例练习')
  }

  function openWrapUpModal(): void {
    if (!hasSongs()) { setStatus('请先导入或恢复一首曲目', true); return }
    const song = currentSong()
    const snap = playback.getSnapshot()
    const curBpm = snap.activePageId ? snap.effectiveBpm : (song.lastWrapUp?.bpm || song.defaultBpm || 80)
    const unit = findUnitByAnchor(state.logicalUnits, state.activeAnchor || song.lastAnchor)
    const where = unit ? `第 ${unit.displayPageNum}/${unit.totalDisplayPages} 页` : '当前谱面位置'
    els.wrapUpSummary.textContent = `锚定位置：${where} · 将同步更新续练胶囊（不编造掌握度评分）`
    els.wrapUpBpmInput.value = String(curBpm)
    els.wrapUpRepsInput.value = String(Math.max(snap.loopCompletedCount || 0, song.lastWrapUp?.completedReps || 3))
    els.wrapUpFocusInput.value = song.lastWrapUp?.nextFocus || ''
    els.wrapUpModal.hidden = false
    els.wrapUpFocusInput.focus()
  }

  function closeWrapUpModal(): void {
    els.wrapUpModal.hidden = true
  }

  function commitWrapUpModal(): void {
    if (!hasSongs()) return
    const song = currentSong()
    const snap = playback.getSnapshot()
    const anchor = captureAndRecordCurrentAnchor(false) || state.activeAnchor || song.lastAnchor || {
      songId: song.id,
      pageId: song.pages[0]?.id || 'page-1',
      relY: 0,
      relX: 0.5,
    }
    const bpm = Math.max(40, Math.min(240, Number(els.wrapUpBpmInput.value) || song.defaultBpm || 80))
    const reps = Math.max(0, Math.floor(Number(els.wrapUpRepsInput.value) || 0))
    const nextFocus = els.wrapUpFocusInput.value.trim()
    const ratio = snap.activePageId ? snap.speedRatio : Number((bpm / Math.max(40, song.defaultBpm || 80)).toFixed(2))
    saveSessionWrapUp(song, { anchor, bpm, speedRatio: ratio, completedReps: reps, nextFocus })
    saveSongs()
    updateResumeCapsule()
    closeWrapUpModal()
    setStatus(`收尾已记下（${bpm} BPM · ${reps} 遍），下次可一键续练`)
  }

  function setSong(song: SongDocument): void {
    const prev = currentSong()
    if (prev && prev.id !== song.id && state.activeAnchor && state.activeAnchor.songId === prev.id) {
      prev.lastAnchor = { ...state.activeAnchor }
      prev.lastPageId = state.activeAnchor.pageId
      prev.lastPdfPageNum = state.activeAnchor.pdfPageNum
      prev.lastScrollTop = Math.round(els.scroll.scrollTop)
    }

    state.currentSongId = song.id
    state.bpm = Number(song.defaultBpm) || 90
    els.bpm.textContent = `${state.bpm} BPM`
    song.lastOpenedAt = Date.now()
    song.updatedAt = Date.now()
    saveSongs()
    setTitle(song.title)
    els.noteEditor.value = song.note || ''
    syncSongMeta()
    renderLibrary()
  }

  function isBlobReferencedElsewhere(blobId: string, skipSongId: string | null = null): boolean {
    return !canSafelyDeleteBlob(blobId, state.songs, state.trash, { skipSongId })
  }

  async function cleanupExpiredTrashAndOrphans(): Promise<void> {
    const referenced = collectReferencedBlobIds(state.songs, state.trash)
    await blobStore.cleanupOrphanBlobs(referenced)
  }

  function renderTrash(): void {
    if (!state.trash.length) {
      els.trashPanel.innerHTML = '<div class="trash-empty">最近删除为空</div>'
      return
    }
    els.trashPanel.innerHTML = `
      <div class="trash-head"><strong>最近删除</strong><button type="button" id="closeTrash">收起</button></div>
      ${state.trash.map((item) => `
        <div class="trash-item">
          <span>${item.kind === 'page' ? '谱页' : '曲目'}</span>
          <strong>${escapeHtml(item.page?.name || item.song?.title || '未命名')}</strong>
          <button type="button" data-restore="${escapeHtml(item.id)}">恢复</button>
          <button type="button" data-purge="${escapeHtml(item.id)}">永久删除</button>
        </div>
      `).join('')}
    `
    els.trashPanel.querySelector('#closeTrash')?.addEventListener('click', () => { els.trashPanel.hidden = true })
    els.trashPanel.querySelectorAll<HTMLButtonElement>('[data-restore]').forEach((btn) => {
      btn.addEventListener('click', () => restoreTrash(btn.dataset.restore || ''))
    })
    els.trashPanel.querySelectorAll<HTMLButtonElement>('[data-purge]').forEach((btn) => {
      btn.addEventListener('click', () => { void purgeTrash(btn.dataset.purge || '') })
    })
  }

  function restoreTrash(id: string): void {
    const item = state.trash.find((e) => e.id === id)
    if (!item) return
    if (item.kind === 'page' && item.page) {
      const song = state.songs.find((e) => e.id === item.songId)
      if (song) song.pages.splice(Math.min(item.index ?? song.pages.length, song.pages.length), 0, item.page)
    }
    if (item.kind === 'song' && item.song) {
      state.songs.unshift(item.song)
      state.currentSongId = item.song.id
    }
    state.trash = state.trash.filter((e) => e.id !== id)
    saveSongs()
    if (hasSongs()) setSong(currentSong())
    renderLibrary()
    renderTrash()
    void renderSong(currentSong(), true)
    setStatus('已撤销删除并恢复')
  }

  async function purgeTrash(id: string): Promise<void> {
    const item = state.trash.find((e) => e.id === id)
    if (!item || !window.confirm('永久删除后无法恢复，确定继续吗？')) return
    const pages = item.kind === 'page' ? [item.page] : (item.song?.pages || [])
    state.trash = state.trash.filter((e) => e.id !== id)
    if (item.kind === 'song' && item.song?.coverBlobId && !isBlobReferencedElsewhere(item.song.coverBlobId)) {
      await blobStore.deleteBlob(item.song.coverBlobId)
    }
    for (const p of pages) {
      if (p?.blobId && !isBlobReferencedElsewhere(p.blobId)) await blobStore.deleteBlob(p.blobId)
    }
    saveSongs()
    renderTrash()
    setStatus('已永久删除并释放文件空间')
  }

  function renderLibrary(): void {
    const hasAny = hasSongs()
    const current = currentSong()
    els.clearCover.hidden = !hasAny || !current.coverBlobId
    els.songMeta.hidden = !hasAny
    els.pageManager.hidden = !hasAny
    els.restoreSampleBtn.hidden = state.songs.some((s) => s.isSample)
    els.deleteSong.disabled = !hasAny
    els.renameSong.disabled = !hasAny
    els.exportZip.disabled = !hasAny
    const recentSongs = [...state.songs].sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0)).slice(0, 3)

    els.recentStrip.innerHTML = recentSongs.length ? `
      <div class="recent-strip-head"><strong>最近打开</strong><span>${recentSongs.length} 首</span></div>
      <div class="recent-strip-list">
        ${recentSongs.map((song) => `
          <button type="button" class="recent-card ${song.id === current.id ? 'active' : ''}" data-recent-song="${escapeHtml(song.id)}">
            <span class="recent-card-icon">${song.favorite ? ICONS.starFilled : ICONS.music}</span>
            <strong>${escapeHtml(song.title)}</strong>
            <small>${countSongLogicalPages(song.pages)} 页</small>
          </button>
        `).join('')}
      </div>
    ` : ''
    els.recentStrip.querySelectorAll<HTMLButtonElement>('[data-recent-song]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const song = state.songs.find((item) => item.id === btn.dataset.recentSong)
        if (!song) return
        setSong(song)
        closeLibrary()
        await renderSong(song, true)
      })
    })

    const allTags = collectAllTags(state.songs)
    if (state.libraryTag && !allTags.includes(state.libraryTag)) state.libraryTag = null
    els.libraryTagStrip.innerHTML = allTags.length
      ? `<button type="button" class="tag-pill ${!state.libraryTag ? 'active' : ''}" data-tag-filter="">全部标签</button>` +
        allTags.map((tag) => `<button type="button" class="tag-pill ${state.libraryTag === tag ? 'active' : ''}" data-tag-filter="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`).join('')
      : ''
    els.libraryTagStrip.querySelectorAll<HTMLButtonElement>('[data-tag-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.libraryTag = btn.dataset.tagFilter || null
        renderLibrary()
      })
    })

    revokeThumbnailUrls()
    const songs = filterLibrarySongs(state.songs, state.libraryQuery, state.libraryFilter, state.libraryTag)
    const userSongs = songs.filter((s) => !s.isSample)
    const sampleSongs = songs.filter((s) => s.isSample)

    const renderSongCard = (song: SongDocument): string => {
      const ver = summarizeSongVersion(song, state.songs)
      return `
        <button type="button" class="library-item ${song.id === current.id ? 'active' : ''}" data-song-id="${escapeHtml(song.id)}">
          <span class="library-thumb" data-song-thumb="${escapeHtml(song.id)}"><span>${song.favorite ? ICONS.starFilled : ICONS.music}</span></span>
          <span class="library-copy">
            <strong>${escapeHtml(song.title)}${song.isSample ? '<span class="song-badge-sample">示例</span>' : ''}</strong>
            <small>${escapeHtml(ver.compactLine)} · ${song.defaultBpm || 80} BPM${song.markers.length ? ` · ${song.markers.length} 标记` : ''}</small>
          </span>
          <span class="library-arrow">${ICONS.chevronRight}</span>
        </button>
      `
    }

    if (!state.songs.length) {
      els.libraryList.innerHTML = `
        <div class="library-empty">
          <div>曲库当前为空，可直接导入谱子或恢复内置原创示例练习。</div>
          <button type="button" class="library-empty-btn" data-empty-restore-sample>一键恢复示例练习</button>
        </div>
      `
      els.libraryList.querySelector('[data-empty-restore-sample]')?.addEventListener('click', restoreSampleNow)
    } else if (!songs.length) {
      els.libraryList.innerHTML = `
        <div class="library-empty">
          <div>未找到「${escapeHtml(state.libraryQuery || state.libraryTag || '当前筛选')}」相关曲目</div>
          <button type="button" class="library-empty-btn" data-clear-library-filter>清空搜索与筛选</button>
        </div>
      `
      els.libraryList.querySelector('[data-clear-library-filter]')?.addEventListener('click', () => {
        state.libraryQuery = ''
        state.libraryFilter = 'all'
        state.libraryTag = null
        els.librarySearch.value = ''
        renderLibrary()
      })
    } else {
      const blocks: string[] = []
      if (userSongs.length) {
        if (sampleSongs.length) blocks.push(`<div class="library-group-label">我的曲库（${userSongs.length}）</div>`)
        blocks.push(...userSongs.map(renderSongCard))
      }
      if (sampleSongs.length) {
        blocks.push('<div class="library-group-label">内置示例练习（与个人曲库分离）</div>')
        blocks.push(...sampleSongs.map(renderSongCard))
      }
      els.libraryList.innerHTML = blocks.join('')
    }

    els.libraryList.querySelectorAll<HTMLButtonElement>('[data-song-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const song = state.songs.find((item) => item.id === btn.dataset.songId)
        if (!song) return
        setSong(song)
        closeLibrary()
        await renderSong(song, true)
      })
    })

    if (!hasAny) {
      els.pageManager.innerHTML = ''
      els.library.querySelectorAll<HTMLButtonElement>('[data-library-filter]').forEach((btn) => btn.classList.toggle('active', btn.dataset.libraryFilter === state.libraryFilter))
      renderTrash()
      return
    }

    els.pageManager.innerHTML = `
      <div class="page-manager-head">
        <strong>《${escapeHtml(current.title)}》的谱页</strong>
        <span>${countSongLogicalPages(current.pages)} 页 <button type="button" class="fav-btn" data-favorite-song aria-label="收藏当前曲目">${current.favorite ? ICONS.starFilled : ICONS.star}</button></span>
      </div>
      ${current.pages.map((page, index) => `
        <div class="page-manager-item" data-page-jump="${escapeHtml(page.id)}">
          <span class="page-thumb" data-page-thumb="${escapeHtml(page.id)}"></span>
          <span class="page-manager-index">${index + 1}</span>
          <span class="page-manager-name">${escapeHtml(page.name || page.type.toUpperCase())}${page.type === 'pdf' && page.pageCount ? ` (${page.pageCount} 页)` : ''}</span>
          <button type="button" data-page-rename="${escapeHtml(page.id)}" aria-label="重命名谱页">${ICONS.edit}</button>
          <button type="button" data-page-up="${escapeHtml(page.id)}" aria-label="上移谱页">${ICONS.arrowUp}</button>
          <button type="button" data-page-down="${escapeHtml(page.id)}" aria-label="下移谱页">${ICONS.arrowDown}</button>
          <button type="button" data-page-remove="${escapeHtml(page.id)}" aria-label="删除谱页">${ICONS.close}</button>
        </div>
      `).join('')}
    `

    els.pageManager.querySelectorAll<HTMLButtonElement>('[data-page-up]').forEach((btn) => btn.addEventListener('click', () => movePage(btn.dataset.pageUp || '', -1)))
    els.pageManager.querySelectorAll<HTMLButtonElement>('[data-page-down]').forEach((btn) => btn.addEventListener('click', () => movePage(btn.dataset.pageDown || '', 1)))
    els.pageManager.querySelectorAll<HTMLButtonElement>('[data-page-remove]').forEach((btn) => btn.addEventListener('click', () => removePage(btn.dataset.pageRemove || '')))
    els.pageManager.querySelectorAll<HTMLButtonElement>('[data-page-rename]').forEach((btn) => btn.addEventListener('click', (e) => { e.stopPropagation(); openRenamePage(btn.dataset.pageRename || '') }))
    els.pageManager.querySelectorAll<HTMLElement>('[data-page-jump]').forEach((item) => item.addEventListener('click', (e) => { if (!(e.target as HTMLElement).closest('button')) { closeLibrary(); jumpToPageId(item.dataset.pageJump || '') } }))
    els.pageManager.querySelector('[data-favorite-song]')?.addEventListener('click', () => { current.favorite = !current.favorite; saveSongs(); renderLibrary() })
    els.library.querySelectorAll<HTMLButtonElement>('[data-library-filter]').forEach((btn) => btn.classList.toggle('active', btn.dataset.libraryFilter === state.libraryFilter))
    renderTrash()
    void hydrateThumbnails(songs, current)
  }

  async function hydrateThumbnails(songs: SongDocument[], current: SongDocument): Promise<void> {
    const token = epochGuard.current()
    for (const song of songs) {
      if (!epochGuard.isSameSong(token)) return
      const target = els.libraryList.querySelector<HTMLElement>(`[data-song-thumb="${CSS.escape(song.id)}"]`)
      if (!target) continue
      if (song.coverBlobId) {
        const blob = await blobStore.readBlob(song.coverBlobId)
        if (!blob || !epochGuard.isSameSong(token)) continue
        const url = URL.createObjectURL(blob)
        state.thumbnailUrls.push(url)
        target.style.backgroundImage = `url("${url}")`
        target.classList.add('has-image')
        continue
      }
      const page = song.pages.find((entry) => entry.thumbnail || (entry.type === 'image' && entry.blobId))
      if (!page) continue
      if (page.thumbnail) {
        target.style.backgroundImage = `url("${page.thumbnail}")`
        target.classList.add('has-image')
      } else if (page.blobId) {
        const blob = await blobStore.readBlob(page.blobId)
        if (!blob || !epochGuard.isSameSong(token)) continue
        const url = URL.createObjectURL(blob)
        state.thumbnailUrls.push(url)
        target.style.backgroundImage = `url("${url}")`
        target.classList.add('has-image')
      }
    }
    for (const page of current.pages) {
      if (!epochGuard.isSameSong(token)) return
      const target = els.pageManager.querySelector<HTMLElement>(`[data-page-thumb="${CSS.escape(page.id)}"]`)
      if (!target) continue
      if (page.thumbnail) {
        target.style.backgroundImage = `url("${page.thumbnail}")`
        target.classList.add('has-image')
      } else if (page.type === 'image' && page.blobId) {
        const blob = await blobStore.readBlob(page.blobId)
        if (!blob || !epochGuard.isSameSong(token)) continue
        const url = URL.createObjectURL(blob)
        state.thumbnailUrls.push(url)
        target.style.backgroundImage = `url("${url}")`
        target.classList.add('has-image')
      }
    }
  }

  function movePage(pageId: string, delta: number): void {
    const song = currentSong()
    if (!reorderSongPages(song, pageId, delta)) return
    saveSongs()
    renderLibrary()
    void renderSong(song)
  }

  function removePage(pageId: string): void {
    const song = currentSong()
    if (song.pages.length <= 1) { setStatus('至少保留一页谱面', true); return }
    if (!window.confirm('移到最近删除？')) return
    const result = removeSongPageSafely(song, pageId)
    if (!result) return
    const trashId = uid('trash')
    state.trash.unshift({
      id: trashId,
      kind: 'page',
      songId: song.id,
      page: result.removedPage,
      index: result.removedIndex,
      deletedAt: Date.now(),
    })
    saveSongs()
    renderLibrary()
    void renderSong(song)
    setStatus('谱页已移到最近删除', false, trashId)
  }

  function deleteCurrentSong(): void {
    if (!hasSongs()) return
    const song = currentSong()
    if (!window.confirm(`将《${song.title}》移到最近删除？可随时撤销或恢复`)) return
    const trashId = uid('trash')
    state.trash.unshift({ id: trashId, kind: 'song', song: { ...song, pages: song.pages.map((p) => ({ ...p })) }, deletedAt: Date.now() })
    state.songs = state.songs.filter((item) => item.id !== song.id)
    if (song.isSample) storage.setItem(STORAGE_KEYS.sampleDismissed, '1')
    state.currentSongId = state.songs[0]?.id || ''
    saveSongs()
    renderLibrary()
    if (hasSongs()) setSong(currentSong())
    void renderSong(currentSong(), true)
    setStatus(`已将《${song.title}》移到最近删除`, false, trashId)
  }

  function openImportPreview(files: File[]): void {
    state.pendingFiles = sortFilesNaturally(files)
    els.importCount.textContent = String(state.pendingFiles.length)
    const labels: Record<PageSourceKind, string> = { image: '图片谱', pdf: 'PDF', gp: 'Guitar Pro', musicxml: 'MusicXML', alphatex: 'AlphaTex' }
    els.importFileList.innerHTML =
      '<div class="import-sort-hint">已按文件名中的数字自动自然排序</div>' +
      state.pendingFiles.map((file, idx) => {
        const type = fileKind(file)
        return `<div class="import-file-row ${type ? '' : 'unsupported'}"><span>${idx + 1}</span><strong>${escapeHtml(file.name)}</strong><small>${type ? labels[type] : '不支持的格式'} · ${Math.round(file.size / 1024)} KB</small></div>`
      }).join('')
    els.importModal.hidden = false
  }

  function closeImportPreview(): void {
    els.importModal.hidden = true
    state.pendingFiles = []
  }

  async function replaceMissingPage(file: File): Promise<void> {
    const song = currentSong()
    const page = song.pages.find((item) => item.id === state.reimportPageId)
    const type = fileKind(file)
    if (!page || !type) { state.reimportPageId = null; setStatus('替换失败，请选择支持的谱页格式', true); return }
    const hash = await fileHash(file)
    if (song.pages.some((item) => item.id !== page.id && item.hash === hash)) {
      state.reimportPageId = null
      setStatus('这个文件已经存在于当前曲目中', true)
      return
    }
    const oldBlobId = page.blobId
    page.type = type
    page.name = file.name
    page.hash = hash
    page.blobId = uid('blob')
    delete page.thumbnail
    delete page.pageCount
    if (type === 'alphatex') page.text = await file.text()
    else delete page.text
    await blobStore.saveBlob(page.blobId, file)
    if (oldBlobId) await blobStore.deleteBlob(oldBlobId)
    song.updatedAt = Date.now()
    saveSongs()
    state.reimportPageId = null
    closeImportPreview()
    renderLibrary()
    const failed = await renderSong(song)
    setStatus(`谱页已替换${failed ? `，仍有 ${failed} 页需要重新导入` : ''}`, failed > 0)
  }

  async function createSongFromPendingFiles(): Promise<void> {
    const files = state.pendingFiles.slice()
    if (!files.length) return
    if (!files.some((file) => fileKind(file))) {
      closeImportPreview()
      setStatus('没有可导入的谱页文件，请选择图片、PDF、GP、MusicXML 或 AlphaTex', true)
      return
    }
    const title = stripExt(files[0].name) || '新曲目'
    const now = Date.now()
    const song: SongDocument = {
      schemaVersion: SCHEMA_VERSION,
      id: uid('song'),
      title,
      author: '',
      tags: [],
      tuning: 'Standard',
      capo: 0,
      defaultBpm: 90,
      favorite: false,
      imageScale: 1,
      zoomScale: 1,
      readingMode: 'continuous',
      runwayEnabled: true,
      note: '',
      coverBlobId: null,
      lastPageId: null,
      lastPdfPageNum: undefined,
      lastScrollTop: 0,
      lastAnchor: null,
      markers: [],
      segments: [],
      resume: null,
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
      pages: [],
    }
    state.songs = [song, ...state.songs]
    setSong(song)
    closeImportPreview()
    await addFilesToCurrentSong(files, true)
  }

  async function addFilesToCurrentSong(files: File[], isNewSong = false): Promise<void> {
    const song = currentSong()
    const accepted: ScorePage[] = []
    let duplicates = 0
    let unsupported = 0
    for (const file of files) {
      const type = fileKind(file)
      if (!type) { unsupported += 1; continue }
      const hash = await fileHash(file)
      if (song.pages.some((p) => p.hash && p.hash === hash)) { duplicates += 1; continue }
      const page: ScorePage = { id: uid('page'), type, name: file.name, hash, blobId: uid('blob') }
      if (type === 'alphatex') page.text = await file.text()
      await blobStore.saveBlob(page.blobId!, file)
      accepted.push(page)
    }
    if (!accepted.length) {
      setStatus(duplicates ? '这些谱页已经存在，未重复添加' : '没有识别到支持的谱页格式', true)
      return
    }
    song.pages.push(...accepted)
    song.updatedAt = Date.now()
    saveSongs()
    renderLibrary()
    const failedPages = await renderSong(song, isNewSong)
    const skipped: string[] = []
    if (duplicates) skipped.push(`重复 ${duplicates} 个`)
    if (unsupported) skipped.push(`不支持格式 ${unsupported} 个`)
    if (failedPages) skipped.push(`渲染失败 ${failedPages} 页`)
    setStatus(`${accepted.length} 个谱页已添加到《${song.title}》${skipped.length ? `，跳过 ${skipped.join('、')}` : ''}`, skipped.length > 0)
  }

  async function changeCover(file: File): Promise<void> {
    const song = currentSong()
    const isImage = Boolean(file && (file.type?.startsWith('image/') || /\.(jpe?g|png)$/i.test(file.name || '')))
    if (!song || !isImage) { setStatus('请选择 JPG 或 PNG 图片', true); return }
    const old = song.coverBlobId
    song.coverBlobId = uid('cover')
    await blobStore.saveBlob(song.coverBlobId, file)
    if (old && !isBlobReferencedElsewhere(old, song.id)) await blobStore.deleteBlob(old)
    song.updatedAt = Date.now()
    saveSongs()
    renderLibrary()
    setStatus('曲目封面已更新')
  }

  async function clearCover(): Promise<void> {
    const song = currentSong()
    if (!song?.coverBlobId || !window.confirm('清除当前曲目封面？')) return
    const old = song.coverBlobId
    song.coverBlobId = null
    if (!isBlobReferencedElsewhere(old, song.id)) await blobStore.deleteBlob(old)
    song.updatedAt = Date.now()
    saveSongs()
    renderLibrary()
    setStatus('已恢复默认曲目封面')
  }

  async function toggleWakeLock(): Promise<void> {
    if (state.keepAwakeManual) {
      state.keepAwakeManual = false
      await applyKeepAwake(autoScroll.getSnapshot().phase === 'scrolling')
      els.wakeLock.textContent = '保持屏幕常亮'
      setStatus('已关闭屏幕常亮')
      return
    }
    state.keepAwakeManual = true
    await applyKeepAwake(true)
    els.wakeLock.textContent = '关闭屏幕常亮'
    setStatus('屏幕将保持常亮')
  }

  async function exportZip(): Promise<void> {
    await ensureExternalLibs()
    const song = currentSong()
    if (!window.fflate?.zipSync) { setStatus('备份组件未加载', true); return }
    const built = await buildSongBackupArchive(song, blobStore, window.fflate)

    if (window.JuitarAndroid?.exportFile) {
      const started = window.JuitarAndroid.exportFile(built.fileName, 'application/zip', bytesToBase64(built.zippedBytes))
      if (started) { setStatus('请选择保存备份的位置…'); return }
    }

    const blobBytes = new Uint8Array(built.zippedBytes.byteLength)
    blobBytes.set(built.zippedBytes)
    const url = URL.createObjectURL(new Blob([blobBytes], { type: 'application/zip' }))
    const link = document.createElement('a')
    link.href = url
    link.download = built.fileName
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    setStatus(`曲目备份已导出${built.missingPages.length ? `，${built.missingPages.length} 页文件缺失` : ''}`, built.missingPages.length > 0)
  }

  async function importBackupBytesInternal(zipBytes: Uint8Array): Promise<{ songId: string; missingPagesCount: number; hashesMatched: boolean }> {
    await ensureExternalLibs()
    if (!window.fflate?.unzipSync) throw new Error('备份组件未加载')
    const restored = await restoreSongFromBackupArchive(zipBytes, state.songs, blobStore, window.fflate)
    const prevSongs = state.songs
    const prevCurrent = state.currentSongId
    state.songs = [restored.song, ...state.songs]
    if (!saveSongs()) {
      // Roll back in-memory list & blobs if localStorage hit quota
      state.songs = prevSongs
      state.currentSongId = prevCurrent
      if (restored.song.coverBlobId) await blobStore.deleteBlob(restored.song.coverBlobId).catch(() => {})
      for (const p of restored.song.pages) if (p.blobId) await blobStore.deleteBlob(p.blobId).catch(() => {})
      throw new Error('存储空间不足，已回滚本次恢复')
    }
    setSong(restored.song)
    closeLibrary()
    await renderSong(restored.song, true)
    const warnings: string[] = []
    if (restored.missingPagesCount) warnings.push(`${restored.missingPagesCount} 页文件缺失`)
    if (restored.coverMissing) warnings.push('封面文件缺失')
    setStatus(`备份已恢复为《${restored.song.title}》${warnings.length ? `，${warnings.join('、')}` : ''}`, warnings.length > 0)
    return {
      songId: restored.song.id,
      missingPagesCount: restored.missingPagesCount,
      hashesMatched: restored.hashesMatched,
    }
  }

  async function importZipFile(file: File): Promise<void> {
    try {
      await importBackupBytesInternal(new Uint8Array(await file.arrayBuffer()))
    } catch (error) {
      setStatus(`备份恢复失败：${error instanceof Error ? error.message : String(error)}`, true)
    }
  }

  function setImmersive(enabled: boolean): void {
    state.immersive = enabled
    if (enabled) setToolsPanelOpen(false)
    document.documentElement.classList.toggle('immersive-mode', enabled)
    els.exitImmersiveBtn.hidden = !enabled
    els.immersive.innerHTML = enabled ? `${ICONS.exitFullscreen}<span>退出沉浸</span>` : `${ICONS.fullscreen}<span>沉浸模式</span>`
    updatePageTurnRunway()
    scheduleAnchorRestoreOnResize()
  }

  function openLibrary(): void {
    setToolsPanelOpen(false)
    closeNotes()
    renderLibrary()
    els.library.classList.add('open')
    els.library.setAttribute('aria-hidden', 'false')
    els.scrim.hidden = false
  }

  function closeLibrary(): void {
    els.library.classList.remove('open')
    els.library.setAttribute('aria-hidden', 'true')
    if (!els.noteDrawer.classList.contains('open')) els.scrim.hidden = true
  }

  function openNotes(): void {
    setToolsPanelOpen(false)
    closeLibrary()
    renderMarkerListInDrawer()
    els.noteDrawer.classList.add('open')
    els.noteDrawer.setAttribute('aria-hidden', 'false')
    els.scrim.hidden = false
  }

  function closeNotes(): void {
    els.noteDrawer.classList.remove('open')
    els.noteDrawer.setAttribute('aria-hidden', 'true')
    if (!els.library.classList.contains('open')) els.scrim.hidden = true
  }

  function openNewSong(): void {
    closeLibrary()
    state.songModalMode = 'create'
    els.songModalTitle.textContent = '新建曲子'
    els.songModalHint.textContent = '新曲目会先带一份可直接查看的六线谱模板，之后可以继续添加多张谱页。'
    els.newSongModal.hidden = false
    els.newSongName.value = ''
    requestAnimationFrame(() => els.newSongName.focus())
  }

  function openRenameSong(): void {
    const song = currentSong()
    state.songModalMode = 'rename'
    els.songModalTitle.textContent = '重命名曲目'
    els.songModalHint.textContent = '只修改曲目名称，谱页、标记和笔记会保留。'
    els.newSongName.value = song.title
    els.newSongModal.hidden = false
    requestAnimationFrame(() => { els.newSongName.focus(); els.newSongName.select() })
  }

  function openRenamePage(pageId: string): void {
    const page = currentSong().pages.find((item) => item.id === pageId)
    if (!page) return
    state.songModalMode = 'rename-page'
    state.renamePageId = pageId
    els.songModalTitle.textContent = '重命名谱页'
    els.songModalHint.textContent = '给这张谱页起一个容易记住的名字。'
    els.newSongName.value = page.name || ''
    els.newSongModal.hidden = false
    requestAnimationFrame(() => { els.newSongName.focus(); els.newSongName.select() })
  }

  function closeNewSong(): void { els.newSongModal.hidden = true }

  async function createNewSong(): Promise<void> {
    const title = els.newSongName.value.trim() || '我的新曲子'
    if (state.songModalMode === 'rename-page') {
      const page = currentSong().pages.find((item) => item.id === state.renamePageId)
      if (page) page.name = title
      currentSong().updatedAt = Date.now()
      saveSongs()
      closeNewSong()
      renderLibrary()
      setStatus('谱页已重命名')
      state.songModalMode = 'create'
      state.renamePageId = null
      return
    }
    if (state.songModalMode === 'rename') {
      const song = currentSong()
      song.title = title
      song.updatedAt = Date.now()
      saveSongs()
      setTitle(title)
      closeNewSong()
      renderLibrary()
      setStatus('曲目已重命名')
      state.songModalMode = 'create'
      return
    }
    const text = DEFAULT_TEX.replace("\\title 'Californian Evening'", `\\title '${title.replace(/'/g, "\\'")}'`)
    const page: ScorePage = { id: uid('page'), type: 'alphatex', name: '默认六线谱', blobId: uid('blob'), text }
    await blobStore.saveBlob(page.blobId!, new File([text], `${title}.atex`, { type: 'text/x-alphatex' }))
    const now = Date.now()
    const song: SongDocument = {
      schemaVersion: SCHEMA_VERSION,
      id: uid('song'),
      title,
      author: '',
      tags: [],
      tuning: 'Standard',
      capo: 0,
      defaultBpm: 90,
      favorite: false,
      imageScale: 1,
      zoomScale: 1,
      readingMode: 'continuous',
      runwayEnabled: true,
      note: '',
      coverBlobId: null,
      lastPageId: page.id,
      lastPdfPageNum: undefined,
      lastScrollTop: 0,
      lastAnchor: { songId: '', pageId: page.id, relY: 0, relX: 0.5 },
      markers: [],
      segments: [],
      resume: null,
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: now,
      pages: [page],
    }
    song.lastAnchor!.songId = song.id
    state.songs = [song, ...state.songs]
    setSong(song)
    closeNewSong()
    await renderSong(song, true)
    setStatus(`曲目《${title}》已创建`)
    state.songModalMode = 'create'
  }

  function saveNote(): void {
    const targetSongId = state.currentSongId
    applySongEditById(state.songs, targetSongId, (song) => {
      song.note = els.noteEditor.value
    })
    saveSongs()
    els.noteSaved.textContent = '已保存'
    window.clearTimeout(state.noteSaveTimer)
    state.noteSaveTimer = window.setTimeout(() => { els.noteSaved.textContent = '自动保存' }, 900)
  }

  function adjustPlaybackSpeedRatio(delta: number): void {
    const snap = playback.getSnapshot()
    const nextSnap = playback.setSpeedRatio(snap.speedRatio + delta)
    const song = currentSong()
    song.defaultBpm = nextSnap.effectiveBpm
    song.updatedAt = Date.now()
    saveSongs()
  }

  function syncOrientationClass(): void {
    const landscape = window.innerWidth > window.innerHeight && window.innerHeight < 580
    document.documentElement.classList.toggle('landscape-mode', landscape)
    const snap = playback.getSnapshot()
    if (snap.activePageId) {
      const ratioShort = `${snap.speedRatio.toFixed(2).replace(/\.00$/, '.0').replace(/(\.\d)0$/, '$1')}×`
      els.bpm.textContent = window.innerWidth <= 430
        ? `${snap.effectiveBpm}·${ratioShort}`
        : `${snap.effectiveBpm} BPM · ${ratioShort}`
    }
  }

  function scheduleAnchorRestoreOnResize(): void {
    syncOrientationClass()
    const anchorToHold = state.activeAnchor || currentSong().lastAnchor || currentSong().resume?.anchor
    if (!anchorToHold) return
    state.isRestoringAnchor = true
    window.clearTimeout(state.resizeRestoreTimer)
    state.resizeRestoreTimer = window.setTimeout(() => {
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          restoreAnchorNow(anchorToHold)
        })
      })
    }, 45)
  }

  function handleUserScrollInterrupt(): void {
    if (autoScroll.notifyUserScroll()) {
      setStatus('检测到手动滚动，自动滚谱已让位')
    }
  }

  function handleScroll(): void {
    if (state.isRestoringAnchor) return
    const curW = els.scroll.clientWidth
    const curH = els.scroll.clientHeight
    if (state.lastViewportW > 0 && state.lastViewportH > 0 && (Math.abs(curW - state.lastViewportW) > 4 || Math.abs(curH - state.lastViewportH) > 4)) {
      scheduleAnchorRestoreOnResize()
      return
    }
    state.lastViewportW = curW
    state.lastViewportH = curH

    // Detect non-programmatic scroll jump during active auto-scroll
    if (!autoScroll.isProgrammaticScroll() && autoScroll.getSnapshot().phase === 'scrolling') {
      if (Math.abs(els.scroll.scrollTop - state.lastAutoScrollTop) > 10) {
        handleUserScrollInterrupt()
      }
    }

    captureAndRecordCurrentAnchor(false)
    window.clearTimeout(state.pdfWindowTimer)
    state.pdfWindowTimer = window.setTimeout(syncVisiblePdfWindows, 80)
  }

  function handleLandscapeSwipe(event: TouchEvent): void {
    if (!state.swipeStart || !event.changedTouches?.[0]) return
    const touch = event.changedTouches[0]
    const dx = touch.clientX - state.swipeStart.x
    const dy = touch.clientY - state.swipeStart.y
    state.swipeStart = null
    const isPaged = currentSong().readingMode === 'paged'
    const isLandscape = document.documentElement.classList.contains('landscape-mode')
    if (!isLandscape && !isPaged) return
    if (Math.abs(dx) < 48 || Math.abs(dx) <= Math.abs(dy)) return
    stepPage(dx < 0 ? 1 : -1)
  }

  // Event bindings
  q('#importButton').addEventListener('click', () => { state.reimportPageId = null; els.file.click() })
  q('#landscapeImportBtn').addEventListener('click', () => { state.reimportPageId = null; els.file.click() })
  els.file.addEventListener('change', async (event) => {
    const input = event.target as HTMLInputElement
    const files = Array.from(input.files || [])
    input.value = ''
    if (!files.length) return
    if (state.reimportPageId) { await replaceMissingPage(files[0]); return }
    openImportPreview(files)
  })
  q('#libraryButton').addEventListener('click', openLibrary)
  q('#landscapeLibraryBtn').addEventListener('click', openLibrary)
  q('#closeLibrary').addEventListener('click', closeLibrary)
  q('#newSongButton').addEventListener('click', openNewSong)
  els.librarySearch.addEventListener('input', () => { state.libraryQuery = els.librarySearch.value; renderLibrary() })
  els.library.querySelectorAll<HTMLButtonElement>('[data-library-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.libraryFilter = (btn.dataset.libraryFilter as 'all' | 'recent' | 'favorite') || 'all'
      renderLibrary()
    })
  })
  els.themeToggle.addEventListener('click', () => {
    const next = VALID_THEMES[(VALID_THEMES.indexOf(state.theme) + 1) % VALID_THEMES.length]
    applyTheme(next)
    els.themeToggleLabel.textContent = `主题：${THEME_LABELS[next]}`
    setStatus(`已切换为${THEME_LABELS[next]}`)
  })
  els.fontScaleToggle.addEventListener('click', () => {
    const next: FontScaleMode = state.fontScale === 'large' ? 'standard' : 'large'
    applyFontScale(next)
    els.fontScaleToggleLabel.textContent = `字号：${next === 'large' ? '大字' : '标准'}`
    setStatus(next === 'large' ? '已开启大字模式' : '已恢复标准字号')
  })
  root.querySelectorAll<HTMLButtonElement>('[data-theme-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.themeChoice as ThemeMode
      if (!VALID_THEMES.includes(next)) return
      applyTheme(next)
      els.themeToggleLabel.textContent = `主题：${THEME_LABELS[next]}`
      setStatus(`已切换为${THEME_LABELS[next]}`)
    })
  })
  root.querySelectorAll<HTMLButtonElement>('[data-font-scale-choice]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.fontScaleChoice as FontScaleMode
      if (!VALID_FONT_SCALES.includes(next)) return
      applyFontScale(next)
      els.fontScaleToggleLabel.textContent = `字号：${next === 'large' ? '大字' : '标准'}`
      setStatus(next === 'large' ? '已开启大字模式' : '已恢复标准字号')
    })
  })
  els.restoreSampleBtn.addEventListener('click', restoreSampleNow)
  els.toggleSampleGuideBtn.addEventListener('click', () => {
    state.sampleGuideExpanded = !state.sampleGuideExpanded
    renderSampleGuideBar()
  })
  q('#dismissSampleBtn').addEventListener('click', dismissSampleNow)
  q('#sampleSkipFromBodyBtn').addEventListener('click', dismissSampleNow)
  q('#sampleStartSlowBtn').addEventListener('click', () => {
    playback.setSpeedRatio(0.75)
    playback.setCountIn(true)
    playback.setLoopRange(1, 4, true)
    setPracticePanelOpen(true)
    setStatus('已设为 0.75×（60 BPM）+ 预备拍 + 第 1–4 小节循环，点播放即可开练')
  })
  q('#sampleOpenWrapUpBtn').addEventListener('click', openWrapUpModal)
  q('#openWrapUpBtn').addEventListener('click', openWrapUpModal)
  q('#openWrapUpFromToolsBtn').addEventListener('click', () => { setToolsPanelOpen(false); openWrapUpModal() })
  q('#cancelWrapUp').addEventListener('click', closeWrapUpModal)
  q('#cancelWrapUpBottom').addEventListener('click', closeWrapUpModal)
  q('#saveWrapUpButton').addEventListener('click', commitWrapUpModal)
  els.statusUndoBtn.addEventListener('click', () => {
    if (state.undoTrashId) {
      const id = state.undoTrashId
      state.undoTrashId = null
      els.statusUndoBtn.hidden = true
      restoreTrash(id)
    }
  })
  els.immersive.addEventListener('click', () => { closeLibrary(); setImmersive(!state.immersive) })
  els.quickImmersiveBtn.addEventListener('click', () => setImmersive(!state.immersive))
  els.exitImmersiveBtn.addEventListener('click', () => setImmersive(false))
  els.wakeLock.addEventListener('click', () => { void toggleWakeLock() })
  els.renameSong.addEventListener('click', openRenameSong)
  els.changeCover.addEventListener('click', () => els.coverFile.click())
  els.clearCover.addEventListener('click', () => { void clearCover() })
  els.coverFile.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (f) void changeCover(f)
  })
  els.deleteSong.addEventListener('click', deleteCurrentSong)
  els.exportZip.addEventListener('click', () => { void exportZip() })
  els.importZip.addEventListener('click', () => els.zipFile.click())
  els.zipFile.addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement
    const f = input.files?.[0]
    input.value = ''
    if (f) void importZipFile(f)
  })
  els.recentDelete.addEventListener('click', () => {
    els.trashPanel.hidden = !els.trashPanel.hidden
    if (!els.trashPanel.hidden) renderTrash()
  })

  // Reader tools & hands-free controls
  els.readerToolsBtn.addEventListener('click', () => setToolsPanelOpen(!state.toolsOpen))
  els.autoScrollToggleBtn.addEventListener('click', () => {
    if (currentSong().readingMode === 'paged') setReadingMode('continuous')
    setToolsPanelOpen(false)
    if (autoScroll.isActiveOrPaused()) autoScroll.stop()
    else autoScroll.startWithCountdown(3)
  })
  q('#asSpeedDown').addEventListener('click', () => autoScroll.adjustSpeed(-6))
  q('#asSpeedUp').addEventListener('click', () => autoScroll.adjustSpeed(6))
  q('#scrollSpeedDown').addEventListener('click', () => autoScroll.adjustSpeed(-6))
  q('#scrollSpeedUp').addEventListener('click', () => autoScroll.adjustSpeed(6))
  els.autoScrollPauseBtn.addEventListener('click', () => autoScroll.pauseManual())
  els.autoScrollResumeBtn.addEventListener('click', () => autoScroll.resume())
  els.autoScrollStopBtn.addEventListener('click', () => autoScroll.stop())

  els.readingModeToggle.addEventListener('click', () => {
    setReadingMode(currentSong().readingMode === 'paged' ? 'continuous' : 'paged')
  })
  els.runwayToggleBtn.addEventListener('click', () => {
    const song = currentSong()
    song.runwayEnabled = !song.runwayEnabled
    saveSongs()
    applyReadingModeAndZoomUi()
    setStatus(song.runwayEnabled ? '已开启翻页预备跑道' : '已关闭翻页预备跑道')
  })
  els.pageTurnRunway.addEventListener('click', () => stepPage(1))
  els.zoomInBtn.addEventListener('click', () => setZoomScale((currentSong().zoomScale || 1) + 0.25))
  els.zoomOutBtn.addEventListener('click', () => setZoomScale((currentSong().zoomScale || 1) - 0.25))
  els.zoomResetBtn.addEventListener('click', () => setZoomScale(1))

  q('#cancelNewSong').addEventListener('click', closeNewSong)
  q('#cancelNewSongBottom').addEventListener('click', closeNewSong)
  q('#createNewSong').addEventListener('click', () => { void createNewSong() })
  els.newSongName.addEventListener('keydown', (e) => { if (e.key === 'Enter') void createNewSong() })

  q('#cancelImport').addEventListener('click', closeImportPreview)
  q('#importIntoCurrent').addEventListener('click', async () => {
    const files = state.pendingFiles.slice()
    closeImportPreview()
    await addFilesToCurrentSong(files)
  })
  q('#importAsNew').addEventListener('click', () => { void createSongFromPendingFiles() })

  els.addMarkerButton.addEventListener('click', () => openMarkerModal())
  q('#addMarkerFromDrawer').addEventListener('click', () => { closeNotes(); openMarkerModal() })
  q('#cancelMarkerModal').addEventListener('click', closeMarkerModal)
  q('#cancelMarkerBottom').addEventListener('click', closeMarkerModal)
  els.saveMarkerButton.addEventListener('click', () => {
    addMarkerAtCurrentSpot(els.markerNoteInput.value, Number(els.markerBpmInput.value))
    closeMarkerModal()
  })

  const jumpToResume = () => {
    const song = currentSong()
    const resume = song.resume
    if (!resume) return
    if (resume.segmentId && song.segments.some((s) => s.id === resume.segmentId)) {
      void applySavedSegment(resume.segmentId, true)
      return
    }
    if (resume.markerId) {
      const m = song.markers.find((item) => item.id === resume.markerId)
      if (m) { m.practiceHits = Math.max(1, (m.practiceHits || 1) + 1); saveSongs(); renderHeatmapRail() }
    }
    restoreAnchorNow(resume.anchor)
    if (resume.markerId) pulseMarker(resume.markerId)
    setStatus('已回到续练标记位置')
  }
  els.resumeBtn.addEventListener('click', jumpToResume)
  els.landscapeResumeBtn.addEventListener('click', jumpToResume)

  els.noteFab.addEventListener('click', openNotes)
  q('#closeNoteDrawer').addEventListener('click', closeNotes)
  els.scrim.addEventListener('click', () => { closeLibrary(); closeNotes() })
  q('#restorePositionButton').addEventListener('click', () => {
    const song = currentSong()
    restoreAnchorNow(song.resume?.anchor || song.lastAnchor)
    closeNotes()
  })

  els.prevPage.addEventListener('click', () => stepPage(-1))
  els.nextPage.addEventListener('click', () => stepPage(1))
  els.play.addEventListener('click', () => playback.playPause())
  els.bpm.addEventListener('click', () => setPracticePanelOpen(!state.practicePanelOpen))
  q('#bpmDown').addEventListener('click', () => adjustPlaybackSpeedRatio(-0.05))
  q('#bpmUp').addEventListener('click', () => adjustPlaybackSpeedRatio(0.05))
  els.resetTempoBtn.addEventListener('click', () => { playback.resetToOriginalTempo(); setStatus('已恢复原速 1.0×') })
  els.stopPlaybackBtn.addEventListener('click', () => { playback.stop(); setStatus('已停止播放') })
  els.practicePanel.querySelectorAll<HTMLButtonElement>('[data-speed-ratio]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ratio = Number(btn.dataset.speedRatio)
      if (Number.isFinite(ratio)) playback.setSpeedRatio(ratio)
    })
  })
  els.prevBarBtn.addEventListener('click', () => playback.seekToBar(playback.getSnapshot().currentBarNumber - 1))
  els.nextBarBtn.addEventListener('click', () => playback.seekToBar(playback.getSnapshot().currentBarNumber + 1))
  els.loopToggleBtn.addEventListener('click', () => {
    const snap = playback.getSnapshot()
    if (snap.loopEnabled) {
      playback.clearLoop()
      setStatus('已关闭 A–B 循环')
    } else {
      const a = Math.max(1, Number(els.loopStartInput.value) || 1)
      const b = Math.max(a, Number(els.loopEndInput.value) || Math.min(snap.totalBars, a + 1))
      playback.setLoopRange(a, b, true)
      setStatus(`已开启小节 ${a}–${b} A–B 循环`)
    }
  })
  els.countInToggleBtn.addEventListener('click', () => {
    const next = !playback.getSnapshot().countInEnabled
    playback.setCountIn(next)
    setStatus(next ? '已开启预备拍' : '已关闭预备拍')
  })
  els.metronomeToggleBtn.addEventListener('click', () => {
    const next = !playback.getSnapshot().metronomeEnabled
    playback.setMetronome(next)
    setStatus(next ? '已开启节拍器' : '已关闭节拍器')
  })
  els.stepUpToggleBtn.addEventListener('click', () => {
    const next = !playback.getSnapshot().stepUpEnabled
    playback.setStepUp(next, 0.05)
    setStatus(next ? '已开启每轮循环 +5% 逐轮提速' : '已关闭逐轮提速')
  })
  els.saveSegmentBtn.addEventListener('click', () => {
    const song = currentSong()
    const snap = playback.getSnapshot()
    const pageId = snap.activePageId || song.pages[0]?.id || ''
    if (!pageId) return
    const loopA = snap.loopEnabled && snap.loopStartBar ? snap.loopStartBar : Math.max(1, Number(els.loopStartInput.value) || snap.currentBarNumber)
    const loopB = snap.loopEnabled && snap.loopEndBar ? snap.loopEndBar : Math.max(loopA, Number(els.loopEndInput.value) || loopA)
    const seg = savePracticeSegment(song, {
      anchor: state.activeAnchor && state.activeAnchor.pageId === pageId
        ? state.activeAnchor
        : { songId: song.id, pageId, relY: 0.2, relX: 0.5 },
      note: els.segmentNoteInput.value,
      originalBpm: snap.originalBpm,
      speedRatio: snap.speedRatio,
      countInBeats: snap.countInEnabled ? 4 : 0,
      loopA,
      loopB,
    })
    saveSongs()
    renderSavedSegmentsList()
    updateResumeCapsule()
    setStatus(`已保存续练片段：${seg.title}（${seg.bpm} BPM）`)
  })

  els.scroll.addEventListener('scroll', handleScroll, { passive: true })
  els.scroll.addEventListener('wheel', handleUserScrollInterrupt, { passive: true })
  els.scroll.addEventListener('touchstart', (e) => {
    handleUserScrollInterrupt()
    if (e.touches?.[0]) state.swipeStart = { x: e.touches[0].clientX, y: e.touches[0].clientY }
  }, { passive: true })
  els.scroll.addEventListener('touchend', handleLandscapeSwipe, { passive: true })
  els.noteEditor.addEventListener('input', saveNote)

  for (const field of [els.versionLabel, els.author, els.tuning, els.capo, els.defaultBpm, els.tagsInput]) {
    field.addEventListener('input', () => {
      if (!hasSongs()) return
      const song = currentSong()
      song.versionLabel = els.versionLabel.value.trim() || undefined
      song.author = els.author.value
      song.tuning = els.tuning.value.trim()
      song.capo = Math.max(0, Math.min(24, Number(els.capo.value) || 0))
      song.defaultBpm = Math.max(40, Math.min(240, Number(els.defaultBpm.value) || 80))
      song.tags = parseTagsInput(els.tagsInput.value)
      song.updatedAt = Date.now()
      saveSongs()
      setTitle(song.title)
      renderLibrary()
    })
  }

  let resizeObserver: ResizeObserver | null = null
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      const w = els.scroll.clientWidth
      const h = els.scroll.clientHeight
      if (state.lastViewportW > 0 && (Math.abs(w - state.lastViewportW) > 4 || Math.abs(h - state.lastViewportH) > 4)) {
        scheduleAnchorRestoreOnResize()
      }
    })
    resizeObserver.observe(els.scroll)
  }

  const onWindowResize = () => scheduleAnchorRestoreOnResize()
  window.addEventListener('resize', onWindowResize)

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      autoScroll.notifyBackground()
      captureAndRecordCurrentAnchor(true)
      void applyKeepAwake(false)
    } else if (document.visibilityState === 'visible') {
      if (state.keepAwakeManual) void applyKeepAwake(true)
      if (state.activeAnchor) restoreAnchorNow(state.activeAnchor)
    }
  }
  const onPageHide = () => {
    autoScroll.notifyBackground()
    captureAndRecordCurrentAnchor(true)
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', onPageHide)

  const onAndroidExportResult = (event: Event) => {
    const detail = (event as CustomEvent<{ status?: string; message?: string }>).detail || {}
    if (detail.status === 'saved') setStatus('曲目备份已保存到所选位置')
    else if (detail.status === 'cancelled') setStatus('已取消备份导出')
    else setStatus(`备份保存失败：${detail.message || '未知错误'}`, true)
  }
  window.addEventListener('android-export-result', onAndroidExportResult)

  const openIncomingAndroidFile = () => {
    const bridge = window.JuitarAndroid
    if (!bridge?.incomingCount || bridge.incomingCount() < 1) return
    try {
      const files: File[] = []
      for (let i = 0; i < bridge.incomingCount(); i += 1) {
        const base64 = bridge.incomingBase64At?.(i) || ''
        const raw = atob(base64)
        const bytes = new Uint8Array(raw.length)
        for (let j = 0; j < raw.length; j += 1) bytes[j] = raw.charCodeAt(j)
        files.push(new File([bytes], bridge.incomingNameAt?.(i) || 'imported-score', { type: bridge.incomingMimeAt?.(i) || 'application/octet-stream' }))
      }
      bridge.consumeIncomingFile?.()
      openImportPreview(files)
    } catch (error) {
      setStatus(`无法打开系统分享的文件：${error instanceof Error ? error.message : String(error)}`, true)
    }
  }
  window.addEventListener('android-incoming-file', openIncomingAndroidFile)

  const onOffline = () => setStatus('当前离线：本地曲库、标注与播放均可正常使用')
  const onOnline = () => setStatus('网络已恢复，曲库始终离线保存在本机')
  window.addEventListener('offline', onOffline)
  window.addEventListener('online', onOnline)

  // Android back key hierarchy: immersive mode FIRST, then modals/tools/practice/drawers
  window.handleAndroidBack = () => {
    if (state.immersive) { setImmersive(false); return true }
    if (!els.wrapUpModal.hidden) { closeWrapUpModal(); return true }
    if (!els.markerModal.hidden) { closeMarkerModal(); return true }
    if (!els.importModal.hidden) { closeImportPreview(); return true }
    if (!els.newSongModal.hidden) { closeNewSong(); return true }
    if (state.practicePanelOpen) { setPracticePanelOpen(false); return true }
    if (state.toolsOpen) { setToolsPanelOpen(false); return true }
    if (els.noteDrawer.classList.contains('open')) { closeNotes(); return true }
    if (els.library.classList.contains('open')) { closeLibrary(); return true }
    return false
  }

  syncOrientationClass()
  saveSongs()
  renderLibrary()
  if (hasSongs()) setSong(currentSong())
  void cleanupExpiredTrashAndOrphans()
  void renderSong(currentSong()).then(hideBootFallback).catch(hideBootFallback)
  window.setTimeout(openIncomingAndroidFile, 300)

  const handle: WorkspaceHandle = {
    getState: () => ({
      currentSongId: state.currentSongId,
      currentUnitKey: state.currentUnitKey,
      activeAnchor: state.activeAnchor ? { ...state.activeAnchor } : null,
      logicalUnits: [...state.logicalUnits],
      songs: state.songs,
      theme: state.theme,
      fontScale: state.fontScale,
      immersive: state.immersive,
      readingMode: currentSong().readingMode,
      zoomScale: currentSong().zoomScale,
      autoScroll: autoScroll.getSnapshot(),
    }),
    getPdfMetrics: () => {
      const first = state.pdfManagers.values().next().value as PdfRenderManager | undefined
      return first ? first.getMetrics() : null
    },
    getPlaybackState: () => playback.getSnapshot(),
    getPlaybackTimeline: () => playback.getTimeline(),
    renderCurrentSong: () => renderSong(currentSong()),
    restoreAnchorNow,
    addMarkerAtCurrentSpot,
    startAutoScroll: (sec = 3) => autoScroll.startWithCountdown(sec),
    stopAutoScroll: () => autoScroll.stop(),
    setZoomScale,
    setReadingMode,
    setImmersive,
    setTheme: (theme: ThemeMode) => {
      applyTheme(theme)
      els.themeToggleLabel.textContent = `主题：${THEME_LABELS[theme]}`
    },
    setFontScale: (scale: FontScaleMode) => {
      applyFontScale(scale)
      els.fontScaleToggleLabel.textContent = `字号：${scale === 'large' ? '大字' : '标准'}`
    },
    dismissSample: dismissSampleNow,
    restoreSample: restoreSampleNow,
    openWrapUpModal,
    setPracticePanelOpen,
    switchPlaybackTarget,
    exportCurrentSongBytes: async () => {
      await ensureExternalLibs()
      if (!window.fflate?.zipSync) throw new Error('备份组件未加载')
      const built = await buildSongBackupArchive(currentSong(), blobStore, window.fflate)
      return { fileName: built.fileName, zippedBytes: built.zippedBytes, fileHashes: built.fileHashes }
    },
    importBackupBytes: (zipBytes: Uint8Array) => importBackupBytesInternal(zipBytes),
    getSongBlobHashes: async (songId?: string) => {
      const song = songId ? state.songs.find((s) => s.id === songId) : currentSong()
      if (!song) return {}
      const out: Record<string, string> = {}
      if (song.coverBlobId) {
        const b = await blobStore.readBlob(song.coverBlobId)
        if (b) out.cover = await computeBytesSha256(new Uint8Array(await b.arrayBuffer()))
      }
      for (let i = 0; i < song.pages.length; i += 1) {
        const p = song.pages[i]
        const b = p.blobId ? await blobStore.readBlob(p.blobId) : null
        if (b) out[`page-${i + 1}:${p.type}`] = await computeBytesSha256(new Uint8Array(await b.arrayBuffer()))
        else if (p.type === 'alphatex' && p.text) out[`page-${i + 1}:alphatex`] = await computeBytesSha256(new TextEncoder().encode(p.text))
      }
      return out
    },
    destroy: () => {
      autoScroll.destroy()
      epochGuard.flushCleanups()
      destroyApi()
      for (const mgr of state.pdfManagers.values()) mgr.destroy()
      state.pdfManagers.clear()
      revokeObjectUrls()
      revokeThumbnailUrls()
      resizeObserver?.disconnect()
      window.removeEventListener('resize', onWindowResize)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('android-export-result', onAndroidExportResult)
      window.removeEventListener('android-incoming-file', openIncomingAndroidFile)
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    },
  }
  window.__juitarWorkspace = handle
  return handle
}
