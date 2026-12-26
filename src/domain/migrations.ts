import {
  DEFAULT_SAMPLE_GUIDE,
  SCHEMA_VERSION,
  STORAGE_KEYS,
  clamp01,
  createDefaultSong,
  stripExt,
  type PageMarker,
  type PageSourceKind,
  type PracticeSegment,
  type RelativeAnchor,
  type SampleGuide,
  type ScorePage,
  type SessionWrapUp,
  type SongDocument,
  type SongResumeState,
  type TrashEntry,
} from './model'

export interface MigrationBackupRecord {
  backedUpAt: string
  previousSchemaVersion: number
  songsRaw: string | null
  currentSongId: string | null
  trashRaw: string | null
  legacyLibraryV2Raw: string | null
}

export interface MigrationResult {
  songs: SongDocument[]
  currentSongId: string
  trash: TrashEntry[]
  migrated: boolean
  backupCreated: boolean
}

const VALID_PAGE_TYPES = new Set<PageSourceKind>(['image', 'pdf', 'gp', 'musicxml', 'alphatex'])
const TRASH_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

function safeParseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try {
    const parsed = JSON.parse(raw)
    return parsed == null ? fallback : (parsed as T)
  } catch {
    return fallback
  }
}

export function normalizeAnchor(raw: unknown, songId: string, fallbackPageId?: string | null): RelativeAnchor | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Record<string, unknown>
  const pageId = typeof input.pageId === 'string' && input.pageId ? input.pageId : (fallbackPageId || '')
  if (!pageId) return null
  const pdfPageNumRaw = Number(input.pdfPageNum)
  const pdfPageNum = Number.isFinite(pdfPageNumRaw) && pdfPageNumRaw >= 1 ? Math.floor(pdfPageNumRaw) : undefined
  const regionRaw = input.region as Record<string, unknown> | undefined
  const region = regionRaw && typeof regionRaw === 'object'
    ? {
        relTop: clamp01(Number(regionRaw.relTop)),
        relLeft: clamp01(Number(regionRaw.relLeft)),
        relWidth: clamp01(Number(regionRaw.relWidth)),
        relHeight: clamp01(Number(regionRaw.relHeight)),
      }
    : undefined
  return {
    songId: typeof input.songId === 'string' && input.songId ? input.songId : songId,
    pageId,
    pdfPageNum,
    relY: clamp01(Number(input.relY)),
    relX: Number.isFinite(Number(input.relX)) ? clamp01(Number(input.relX)) : 0.5,
    region,
  }
}

export function normalizePage(raw: unknown, index: number): ScorePage {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const rawType = String(input.type || 'image') as PageSourceKind
  const type: PageSourceKind = VALID_PAGE_TYPES.has(rawType) ? rawType : 'image'
  const pageCountRaw = Number(input.pageCount)
  const pageCount = Number.isFinite(pageCountRaw) && pageCountRaw >= 1 ? Math.floor(pageCountRaw) : undefined
  const page: ScorePage = {
    id: typeof input.id === 'string' && input.id ? input.id : `page-migrated-${index + 1}`,
    type,
    name: typeof input.name === 'string' && input.name ? input.name : `第 ${index + 1} 页`,
    blobId: typeof input.blobId === 'string' ? input.blobId : input.blobId === null ? null : undefined,
    hash: typeof input.hash === 'string' ? input.hash : undefined,
    thumbnail: typeof input.thumbnail === 'string' ? input.thumbnail : undefined,
    pageCount,
  }
  if (typeof input.text === 'string') {
    page.text = input.text.replace(/\\n/g, '\n')
  }
  return page
}

function normalizeMarkers(raw: unknown, songId: string, fallbackPageId: string | null): PageMarker[] {
  if (!Array.isArray(raw)) return []
  const now = Date.now()
  const result: PageMarker[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const anchor = normalizeAnchor(rec.anchor, songId, fallbackPageId)
    if (!anchor) continue
    result.push({
      id: typeof rec.id === 'string' && rec.id ? rec.id : `marker-${result.length + 1}`,
      anchor,
      label: typeof rec.label === 'string' && rec.label ? rec.label : '标记位置',
      note: typeof rec.note === 'string' ? rec.note : '',
      bpm: Number.isFinite(Number(rec.bpm)) && Number(rec.bpm) > 0 ? Number(rec.bpm) : undefined,
      practiceHits: Math.max(1, Math.floor(Number(rec.practiceHits) || 1)),
      createdAt: Number(rec.createdAt) || now,
      updatedAt: Number(rec.updatedAt) || now,
    })
  }
  return result
}

function normalizeSegments(raw: unknown, songId: string, fallbackPageId: string | null, defaultBpm: number): PracticeSegment[] {
  if (!Array.isArray(raw)) return []
  const result: PracticeSegment[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const anchor = normalizeAnchor(rec.anchor, songId, fallbackPageId)
    if (!anchor) continue
    const bpm = Math.max(40, Math.min(240, Number(rec.bpm) || defaultBpm))
    result.push({
      id: typeof rec.id === 'string' && rec.id ? rec.id : `seg-${result.length + 1}`,
      anchor,
      title: typeof rec.title === 'string' && rec.title ? rec.title : '练习片段',
      note: typeof rec.note === 'string' ? rec.note : '',
      bpm,
      speedRatio: Number.isFinite(Number(rec.speedRatio)) && Number(rec.speedRatio) > 0 ? Number(rec.speedRatio) : Number((bpm / Math.max(defaultBpm, 1)).toFixed(2)),
      countInBeats: Math.max(0, Math.min(8, Number(rec.countInBeats) || 4)),
      loopA: Number.isFinite(Number(rec.loopA)) ? Number(rec.loopA) : undefined,
      loopB: Number.isFinite(Number(rec.loopB)) ? Number(rec.loopB) : undefined,
      lastPracticedAt: Number.isFinite(Number(rec.lastPracticedAt)) ? Number(rec.lastPracticedAt) : undefined,
      nextAction: typeof rec.nextAction === 'string' ? rec.nextAction : undefined,
    })
  }
  return result
}

function normalizeResume(raw: unknown, songId: string, fallbackPageId: string | null, defaultBpm: number): SongResumeState | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const anchor = normalizeAnchor(rec.anchor, songId, fallbackPageId)
  if (!anchor) return null
  return {
    anchor,
    bpm: Math.max(40, Math.min(240, Number(rec.bpm) || defaultBpm)),
    segmentId: typeof rec.segmentId === 'string' ? rec.segmentId : undefined,
    markerId: typeof rec.markerId === 'string' ? rec.markerId : undefined,
    notePreview: typeof rec.notePreview === 'string' ? rec.notePreview : undefined,
    updatedAt: Number(rec.updatedAt) || Date.now(),
  }
}

function normalizeSampleGuide(raw: unknown, isSample: boolean): SampleGuide | undefined {
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>
    return {
      goal: typeof rec.goal === 'string' && rec.goal ? rec.goal : DEFAULT_SAMPLE_GUIDE.goal,
      fingering: typeof rec.fingering === 'string' && rec.fingering ? rec.fingering : DEFAULT_SAMPLE_GUIDE.fingering,
      steps: typeof rec.steps === 'string' && rec.steps ? rec.steps : DEFAULT_SAMPLE_GUIDE.steps,
      selfCheck: typeof rec.selfCheck === 'string' && rec.selfCheck ? rec.selfCheck : DEFAULT_SAMPLE_GUIDE.selfCheck,
    }
  }
  return isSample ? { ...DEFAULT_SAMPLE_GUIDE } : undefined
}

function normalizeWrapUp(raw: unknown, songId: string, fallbackPageId: string | null, defaultBpm: number): SessionWrapUp | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const anchor = normalizeAnchor(rec.anchor, songId, fallbackPageId)
  if (!anchor) return null
  return {
    anchor,
    bpm: Math.max(40, Math.min(240, Number(rec.bpm) || defaultBpm)),
    speedRatio: Number.isFinite(Number(rec.speedRatio)) && Number(rec.speedRatio) > 0 ? Number(rec.speedRatio) : 1,
    completedReps: Math.max(0, Math.floor(Number(rec.completedReps) || 0)),
    nextFocus: typeof rec.nextFocus === 'string' ? rec.nextFocus : '',
    recordedAt: Number(rec.recordedAt) || Date.now(),
  }
}

export function normalizeSongDocument(raw: unknown, now = Date.now()): SongDocument {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const id = typeof input.id === 'string' && input.id ? input.id : `song-${now.toString(36)}`
  const pages = Array.isArray(input.pages) ? input.pages.map((p, i) => normalizePage(p, i)) : []
  const firstPageId = pages[0]?.id ?? null
  const lastPageId = typeof input.lastPageId === 'string' && input.lastPageId ? input.lastPageId : firstPageId
  const defaultBpm = Math.max(40, Math.min(240, Number(input.defaultBpm) || 90))
  const lastPdfPageNumRaw = Number(input.lastPdfPageNum)
  const lastPdfPageNum = Number.isFinite(lastPdfPageNumRaw) && lastPdfPageNumRaw >= 1 ? Math.floor(lastPdfPageNumRaw) : undefined
  const lastAnchor = normalizeAnchor(input.lastAnchor, id, lastPageId) || (lastPageId
    ? { songId: id, pageId: lastPageId, pdfPageNum: lastPdfPageNum, relY: 0, relX: 0.5 }
    : null)
  const markers = normalizeMarkers(input.markers, id, lastPageId)
  const segments = normalizeSegments(input.segments, id, lastPageId, defaultBpm)
  const resume = normalizeResume(input.resume, id, lastPageId, defaultBpm)

  const tags = Array.isArray(input.tags)
    ? Array.from(new Set(input.tags.map((t) => String(t).trim()).filter(Boolean)))
    : []
  const readingMode = input.readingMode === 'paged' ? 'paged' : 'continuous'
  const rawZoom = Number(input.zoomScale ?? input.imageScale ?? 1)
  const zoomScale = Math.max(1, Math.min(2.5, Number.isFinite(rawZoom) ? rawZoom : 1))
  const runwayEnabled = input.runwayEnabled === undefined ? true : Boolean(input.runwayEnabled)
  const isSample = Boolean(input.isSample) || id === 'song-default'
  const versionLabel = typeof input.versionLabel === 'string' ? input.versionLabel.trim() : ''
  const sampleGuide = normalizeSampleGuide(input.sampleGuide, isSample)
  const lastWrapUp = normalizeWrapUp(input.lastWrapUp, id, lastPageId, defaultBpm)

  return {
    schemaVersion: SCHEMA_VERSION,
    id,
    title: typeof input.title === 'string' && input.title.trim() ? input.title : '未命名曲目',
    author: typeof input.author === 'string' ? input.author : '',
    tags,
    tuning: typeof input.tuning === 'string' ? input.tuning.trim() : 'Standard',
    capo: Math.max(0, Math.min(24, Number(input.capo) || 0)),
    defaultBpm,
    versionLabel: versionLabel || undefined,
    isSample: isSample || undefined,
    sampleGuide,
    lastWrapUp,
    favorite: Boolean(input.favorite),
    imageScale: Math.max(1, Math.min(3.5, Number(input.imageScale) || zoomScale)),
    zoomScale,
    readingMode,
    runwayEnabled,
    note: typeof input.note === 'string' ? input.note : '',
    coverBlobId: typeof input.coverBlobId === 'string' ? input.coverBlobId : null,
    lastPageId,
    lastPdfPageNum: lastAnchor?.pdfPageNum ?? lastPdfPageNum,
    lastScrollTop: Math.max(0, Number(input.lastScrollTop) || 0),
    lastAnchor,
    markers,
    segments,
    resume,
    createdAt: Number(input.createdAt) || now,
    updatedAt: Number(input.updatedAt) || now,
    lastOpenedAt: Number(input.lastOpenedAt) || Number(input.updatedAt) || now,
    pages,
  }
}

export function migrateLibraryFromStorage(storage: Storage, now = Date.now()): MigrationResult {
  const songsRaw = storage.getItem(STORAGE_KEYS.songs)
  const legacyV2Raw = storage.getItem(STORAGE_KEYS.legacyLibraryV2)
  const trashRaw = storage.getItem(STORAGE_KEYS.trash)
  const storedCurrentSongId = storage.getItem(STORAGE_KEYS.currentSong)
  const storedSchemaVersion = Number(storage.getItem(STORAGE_KEYS.schemaVersion) || '0')

  const parsedSongs = safeParseJson<unknown[] | null>(songsRaw, null)
  const parsedLegacy = safeParseJson<Array<Record<string, unknown>>>(legacyV2Raw, [])
  const parsedTrash = safeParseJson<TrashEntry[]>(trashRaw, [])

  const needsMigration =
    storedSchemaVersion < SCHEMA_VERSION ||
    (Array.isArray(parsedSongs) && parsedSongs.some((item) => (item as Record<string, unknown>)?.schemaVersion !== SCHEMA_VERSION)) ||
    (!Array.isArray(parsedSongs) && parsedLegacy.length > 0)

  let backupCreated = false
  if (needsMigration && (songsRaw !== null || legacyV2Raw !== null) && !storage.getItem(STORAGE_KEYS.migrationBackupV2)) {
    const backup: MigrationBackupRecord = {
      backedUpAt: new Date(now).toISOString(),
      previousSchemaVersion: storedSchemaVersion || (songsRaw ? 2 : 1),
      songsRaw,
      currentSongId: storedCurrentSongId,
      trashRaw,
      legacyLibraryV2Raw: legacyV2Raw,
    }
    storage.setItem(STORAGE_KEYS.migrationBackupV2, JSON.stringify(backup))
    backupCreated = true
  }

  const sampleDismissed = storage.getItem(STORAGE_KEYS.sampleDismissed) === '1'
  let songs: SongDocument[]
  if (Array.isArray(parsedSongs) && parsedSongs.length > 0) {
    songs = parsedSongs.map((item) => normalizeSongDocument(item, now))
  } else if (Array.isArray(parsedSongs) && parsedSongs.length === 0 && sampleDismissed) {
    songs = []
  } else if (Array.isArray(parsedLegacy) && parsedLegacy.length > 0) {
    songs = parsedLegacy.map((item) => {
      const legacyId = String(item.id || now.toString(36))
      const name = String(item.name || '未命名谱页')
      const kind = String(item.kind || 'image') as PageSourceKind
      const pageId = `page-${legacyId}`
      return normalizeSongDocument(
        {
          id: `song-${legacyId}`,
          title: stripExt(name),
          note: '',
          createdAt: Number(item.addedAt) || now,
          updatedAt: Number(item.addedAt) || now,
          lastPageId: pageId,
          lastScrollTop: 0,
          pages: [{ id: pageId, type: VALID_PAGE_TYPES.has(kind) ? kind : 'image', name, blobId: legacyId }],
        },
        now,
      )
    })
  } else {
    songs = sampleDismissed ? [] : [createDefaultSong(now)]
  }

  const trashCutoff = now - TRASH_RETENTION_MS
  const trash = Array.isArray(parsedTrash)
    ? parsedTrash.filter((entry) => Number(entry?.deletedAt || 0) >= trashCutoff)
    : []

  const currentSongId =
    storedCurrentSongId && songs.some((song) => song.id === storedCurrentSongId)
      ? storedCurrentSongId
      : (songs[0]?.id || '')

  storage.setItem(STORAGE_KEYS.songs, JSON.stringify(songs))
  storage.setItem(STORAGE_KEYS.currentSong, currentSongId)
  storage.setItem(STORAGE_KEYS.trash, JSON.stringify(trash))
  storage.setItem(STORAGE_KEYS.dataVersion, '3')
  storage.setItem(STORAGE_KEYS.schemaVersion, String(SCHEMA_VERSION))

  return {
    songs,
    currentSongId,
    trash,
    migrated: needsMigration,
    backupCreated,
  }
}

export function rollbackMigration(storage: Storage): boolean {
  const backupRaw = storage.getItem(STORAGE_KEYS.migrationBackupV2)
  if (!backupRaw) return false
  const backup = safeParseJson<MigrationBackupRecord | null>(backupRaw, null)
  if (!backup) return false

  if (backup.songsRaw !== null) storage.setItem(STORAGE_KEYS.songs, backup.songsRaw)
  else storage.removeItem(STORAGE_KEYS.songs)

  if (backup.currentSongId !== null) storage.setItem(STORAGE_KEYS.currentSong, backup.currentSongId)
  else storage.removeItem(STORAGE_KEYS.currentSong)

  if (backup.trashRaw !== null) storage.setItem(STORAGE_KEYS.trash, backup.trashRaw)
  else storage.removeItem(STORAGE_KEYS.trash)

  if (backup.legacyLibraryV2Raw !== null) storage.setItem(STORAGE_KEYS.legacyLibraryV2, backup.legacyLibraryV2Raw)

  storage.setItem(STORAGE_KEYS.schemaVersion, String(backup.previousSchemaVersion || 2))
  storage.setItem(STORAGE_KEYS.dataVersion, String(backup.previousSchemaVersion || 2))
  return true
}

export function migrateLegacyZipSong(rawSong: unknown, restoredId: string, restoredTitle: string, now = Date.now()): SongDocument {
  const normalized = normalizeSongDocument(rawSong, now)
  const remapAnchor = (anchor: RelativeAnchor | null): RelativeAnchor | null =>
    anchor ? { ...anchor, songId: restoredId } : null
  return {
    ...normalized,
    schemaVersion: SCHEMA_VERSION,
    id: restoredId,
    title: restoredTitle,
    lastAnchor: remapAnchor(normalized.lastAnchor),
    markers: normalized.markers.map((m) => ({ ...m, anchor: { ...m.anchor, songId: restoredId } })),
    segments: normalized.segments.map((s) => ({ ...s, anchor: { ...s.anchor, songId: restoredId } })),
    resume: normalized.resume
      ? { ...normalized.resume, anchor: { ...normalized.resume.anchor, songId: restoredId } }
      : null,
    lastOpenedAt: now,
    updatedAt: now,
  }
}
