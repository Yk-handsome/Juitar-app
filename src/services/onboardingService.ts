import {
  STORAGE_KEYS,
  createDefaultSong,
  type PageSourceKind,
  type RelativeAnchor,
  type SessionWrapUp,
  type SongDocument,
} from '../domain/model'
import { countSongLogicalPages } from './pdfIndexService'
import { clampSpeedRatio } from './playbackService'

export interface WrapUpInput {
  anchor: RelativeAnchor
  bpm: number
  speedRatio: number
  completedReps: number
  nextFocus: string
}

export interface SongVersionSummary {
  formatLabel: string
  tuningLabel: string
  capoLabel: string
  pageLabel: string
  versionLabel: string
  compactLine: string
  hasDuplicateTitle: boolean
}

const KIND_LABELS: Record<PageSourceKind, string> = {
  image: '图片',
  pdf: 'PDF',
  gp: 'GP',
  musicxml: 'MusicXML',
  alphatex: 'AlphaTex',
}

export function dismissSampleSongs(songs: SongDocument[], storage: Storage): SongDocument[] {
  storage.setItem(STORAGE_KEYS.sampleDismissed, '1')
  return songs.filter((song) => !song.isSample)
}

export function restoreOriginalSampleSong(
  songs: SongDocument[],
  storage: Storage,
  now = Date.now(),
): { songs: SongDocument[]; sampleSong: SongDocument; alreadyPresent: boolean } {
  storage.removeItem(STORAGE_KEYS.sampleDismissed)
  const existing = songs.find((song) => song.isSample)
  if (existing) {
    return { songs, sampleSong: existing, alreadyPresent: true }
  }
  const sampleSong = createDefaultSong(now)
  return {
    songs: [...songs, sampleSong],
    sampleSong,
    alreadyPresent: false,
  }
}

export function saveSessionWrapUp(
  song: SongDocument,
  input: WrapUpInput,
  now = Date.now(),
): SessionWrapUp {
  const bpm = Math.max(40, Math.min(240, Math.round(input.bpm || song.defaultBpm || 80)))
  const speedRatio = clampSpeedRatio(input.speedRatio || 1)
  const completedReps = Math.max(0, Math.floor(Number(input.completedReps) || 0))
  const nextFocus = input.nextFocus.trim()
  const wrapUp: SessionWrapUp = {
    anchor: { ...input.anchor, songId: song.id },
    bpm,
    speedRatio,
    completedReps,
    nextFocus,
    recordedAt: now,
  }
  song.lastWrapUp = wrapUp
  song.lastAnchor = { ...wrapUp.anchor }
  song.lastPageId = wrapUp.anchor.pageId
  song.lastPdfPageNum = wrapUp.anchor.pdfPageNum
  song.resume = {
    anchor: { ...wrapUp.anchor },
    bpm,
    segmentId: song.resume?.segmentId,
    markerId: song.resume?.markerId,
    notePreview: nextFocus || `上次练完 ${completedReps} 遍`,
    updatedAt: now,
  }
  song.updatedAt = now
  return wrapUp
}

export function formatWrapUpCapsuleText(wrapUp: SessionWrapUp): string {
  const ratioPct = `${Math.round(clampSpeedRatio(wrapUp.speedRatio) * 100)}%`
  const repsPart = wrapUp.completedReps > 0 ? ` · 完成 ${wrapUp.completedReps} 遍` : ''
  const focusPart = wrapUp.nextFocus ? ` · 下次先练：${wrapUp.nextFocus.slice(0, 22)}${wrapUp.nextFocus.length > 22 ? '…' : ''}` : ''
  return `收尾续练 · ${wrapUp.bpm} BPM (${ratioPct})${repsPart}${focusPart}`
}

export function summarizeSongVersion(song: SongDocument, allSongs: SongDocument[]): SongVersionSummary {
  const kinds = Array.from(new Set(song.pages.map((p) => KIND_LABELS[p.type] || p.type)))
  const formatLabel = kinds.length === 0 ? '空谱' : kinds.length === 1 ? kinds[0] : `混合(${kinds.slice(0, 2).join('+')})`
  const tuningLabel = song.tuning && song.tuning.trim() ? song.tuning.trim() : '调弦未知'
  const capoLabel = song.capo > 0 ? `Capo ${song.capo}` : '无变调夹'
  const pageCount = countSongLogicalPages(song.pages)
  const pageLabel = `${pageCount} 页`
  const versionLabel = song.versionLabel?.trim() || ''
  const normalizedTitle = song.title.trim().toLowerCase()
  const hasDuplicateTitle = allSongs.filter((item) => item.title.trim().toLowerCase() === normalizedTitle).length > 1

  const parts = [
    versionLabel,
    formatLabel,
    tuningLabel,
    song.capo > 0 ? capoLabel : (hasDuplicateTitle ? capoLabel : ''),
    pageLabel,
  ].filter(Boolean)

  return {
    formatLabel,
    tuningLabel,
    capoLabel,
    pageLabel,
    versionLabel,
    compactLine: parts.join(' · '),
    hasDuplicateTitle,
  }
}
