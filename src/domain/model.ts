export const SCHEMA_VERSION = 3 as const
export const APP_VERSION = '0.3.0-r6'

export const STORAGE_KEYS = {
  songs: 'juitar:songs:v3',
  currentSong: 'juitar:current-song:v3',
  trash: 'juitar:trash:v1',
  dataVersion: 'juitar:data-version',
  schemaVersion: 'juitar:schema-version',
  legacyLibraryV2: 'juitar:library:v2',
  migrationBackupV2: 'juitar:migration-backup:v2',
  theme: 'juitar:theme:v1',
  fontScale: 'juitar:font-scale:v1',
  sampleDismissed: 'juitar:sample-dismissed:v1',
} as const

export type PageSourceKind = 'image' | 'pdf' | 'gp' | 'musicxml' | 'alphatex'
export type ThemeMode = 'light' | 'dark' | 'lowlight'
export type FontScaleMode = 'standard' | 'large'
export type ReadingMode = 'continuous' | 'paged'

export interface SampleGuide {
  goal: string
  fingering: string
  steps: string
  selfCheck: string
}

export interface SessionWrapUp {
  anchor: RelativeAnchor
  bpm: number
  speedRatio: number
  completedReps: number
  nextFocus: string
  recordedAt: number
}

export interface AnchorRegion {
  relTop: number
  relLeft: number
  relWidth: number
  relHeight: number
}

export interface RelativeAnchor {
  songId: string
  pageId: string
  pdfPageNum?: number
  relY: number
  relX: number
  region?: AnchorRegion
}

export interface PageMarker {
  id: string
  anchor: RelativeAnchor
  label: string
  note: string
  bpm?: number
  practiceHits?: number
  createdAt: number
  updatedAt: number
}

export interface PracticeSegment {
  id: string
  anchor: RelativeAnchor
  title: string
  note: string
  bpm: number
  speedRatio: number
  countInBeats: number
  loopA?: number
  loopB?: number
  lastPracticedAt?: number
  nextAction?: string
}

export interface ScorePage {
  id: string
  type: PageSourceKind
  name: string
  blobId?: string | null
  hash?: string
  text?: string
  thumbnail?: string
  pageCount?: number
}

export interface SongResumeState {
  anchor: RelativeAnchor
  bpm: number
  segmentId?: string
  markerId?: string
  notePreview?: string
  updatedAt: number
}

export interface SongDocument {
  schemaVersion: typeof SCHEMA_VERSION
  id: string
  title: string
  author: string
  tags: string[]
  tuning: string
  capo: number
  defaultBpm: number
  versionLabel?: string
  isSample?: boolean
  sampleGuide?: SampleGuide
  lastWrapUp?: SessionWrapUp | null
  favorite: boolean
  imageScale: number
  zoomScale: number
  readingMode: ReadingMode
  runwayEnabled: boolean
  note: string
  coverBlobId?: string | null
  lastPageId: string | null
  lastPdfPageNum?: number
  lastScrollTop: number
  lastAnchor: RelativeAnchor | null
  markers: PageMarker[]
  segments: PracticeSegment[]
  resume: SongResumeState | null
  createdAt: number
  updatedAt: number
  lastOpenedAt: number
  pages: ScorePage[]
}

export interface TrashEntry {
  id: string
  kind: 'song' | 'page'
  songId?: string
  song?: SongDocument
  page?: ScorePage
  index?: number
  deletedAt: number
}

export const DEFAULT_TITLE = '换把分解和弦短练（示例）'

export const DEFAULT_SAMPLE_GUIDE: SampleGuide = {
  goal: '建立右手稳拍分解与左手 1–3 品顺滑换把，熟悉慢速跟谱与 A–B 循环。',
  fingering: '右手拇指负责 4/5/6 弦，食/中/无名指固定 3/2/1 弦；第 3 小节换把前食指提前悬停 1 品。',
  steps: '1) 先用 0.75×（60 BPM）开预备拍循环第 1–4 小节 3 遍；2) 稳定后提至 1.0×（80 BPM）完整连弹；3) 在卡壳处点“标记”留下一句指法提醒。',
  selfCheck: '换把前后节拍器不拖拍、每根弦颗粒清晰无闷音，收琴前点“收尾卡”记下下次起练点。',
}

export const DEFAULT_TEX = [
  "\\title 'Position Shift Arpeggio Etude'",
  "\\subtitle 'Juitar Original Practice Sample (80 BPM)'",
  '\\tempo 80',
  '\\ts 4 4',
  '. 0.5.8 2.4.8 2.3.8 1.2.8 0.1.8 1.2.8 2.3.8 2.4.8 |',
  '1.6.8 3.5.8 3.4.8 2.3.8 1.2.8 2.3.8 3.4.8 3.5.8 |',
  '3.5.8 2.4.8 0.3.8 1.2.8 0.1.8 1.2.8 0.3.8 2.4.8 |',
  '3.6.8 2.5.8 0.4.8 0.3.8 0.2.8 3.1.8 0.2.8 0.3.8 |',
  '0.5.8 2.4.8 2.3.8 1.2.8 0.1.8 1.2.8 2.3.8 2.4.8 |',
  '0.4.8 2.3.8 3.2.8 1.1.8 3.2.8 2.3.8 0.4.8 2.3.8 |',
  '0.6.8 2.5.8 2.4.8 1.3.8 0.2.8 0.1.8 0.2.8 1.3.8 |',
  '0.5.4 2.4.4 2.3.4 0.1.4 |',
].join('\n')

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}`
}

export function stripExt(name: string): string {
  return String(name).replace(/\.[^.]+$/, '')
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

export function createDefaultSong(now = Date.now()): SongDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'song-default',
    title: DEFAULT_TITLE,
    author: 'Juitar 原创短练习',
    tags: ['示例练习', '分解和弦', '换把'],
    tuning: 'Standard',
    capo: 0,
    defaultBpm: 80,
    versionLabel: '原创示例 · Standard',
    isSample: true,
    sampleGuide: { ...DEFAULT_SAMPLE_GUIDE },
    lastWrapUp: null,
    favorite: false,
    imageScale: 1,
    zoomScale: 1,
    readingMode: 'continuous',
    runwayEnabled: true,
    note: '右手保持交替拨弦力度均匀，第 3 小节换把前提前准备食指。',
    coverBlobId: null,
    lastPageId: 'page-default',
    lastPdfPageNum: undefined,
    lastScrollTop: 0,
    lastAnchor: {
      songId: 'song-default',
      pageId: 'page-default',
      relY: 0,
      relX: 0.5,
    },
    markers: [],
    segments: [],
    resume: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    pages: [
      {
        id: 'page-default',
        type: 'alphatex',
        name: '换把分解和弦短练.atex',
        text: DEFAULT_TEX,
      },
    ],
  }
}
