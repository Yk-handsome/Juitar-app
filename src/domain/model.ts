export const SCHEMA_VERSION = 3 as const
export const APP_VERSION = '0.3.0-r3'

export const STORAGE_KEYS = {
  songs: 'juitar:songs:v3',
  currentSong: 'juitar:current-song:v3',
  trash: 'juitar:trash:v1',
  dataVersion: 'juitar:data-version',
  schemaVersion: 'juitar:schema-version',
  legacyLibraryV2: 'juitar:library:v2',
  migrationBackupV2: 'juitar:migration-backup:v2',
  theme: 'juitar:theme:v1',
} as const

export type PageSourceKind = 'image' | 'pdf' | 'gp' | 'musicxml' | 'alphatex'
export type ThemeMode = 'light' | 'dark' | 'lowlight'
export type ReadingMode = 'continuous' | 'paged'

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

export const DEFAULT_TITLE = 'Californian Evening'

export const DEFAULT_TEX = [
  "\\title 'Californian Evening'",
  "\\subtitle 'Guitar standard tuning'",
  '\\tempo 90',
  '. 0.6 2.5 2.4 1.3 0.2 0.1 | 3.6 2.5 0.4 0.3 0.2 3.1 |',
  '0.6 2.5 2.4 1.3 0.2 0.1 | 3.6 2.5 0.4 0.3 0.2 3.1 |',
  '0.6 2.5 2.4 1.3 0.2 0.1 | 3.6 2.5 0.4 0.3 0.2 3.1 |',
  '0.6 2.5 2.4 1.3 0.2 0.1 | 3.6 2.5 0.4 0.3 0.2 3.1 |',
  '0.6 2.5 2.4 1.3 0.2 0.1 | 3.6 2.5 0.4 0.3 0.2 3.1 |',
  '0.6 2.5 2.4 1.3 0.2 0.1 | 3.6 2.5 0.4 0.3 0.2 3.1 |',
  '0.6 2.5 2.4 1.3 0.2 0.1 | 3.6 2.5 0.4 0.3 0.2 3.1 |',
  '0.6 2.5 2.4 1.3 0.2 0.1 | 3.6 2.5 0.4 0.3 0.2 3.1 |',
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
    author: 'Juitar 原创热身练习',
    tags: ['热身', '标准调弦'],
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
        name: '默认六线谱',
        text: DEFAULT_TEX,
      },
    ],
  }
}
