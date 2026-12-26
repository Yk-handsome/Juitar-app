import type { PageMarker, ScorePage, SongDocument } from '../domain/model'
import type { LogicalPageUnit } from './pdfIndexService'
import { findUnitByAnchor } from './pdfIndexService'

export function naturalCompare(left: string, right: string): number {
  return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' })
}

export function sortFilesNaturally<T extends { name: string }>(files: readonly T[]): T[] {
  return [...files].sort((a, b) => naturalCompare(a.name, b.name))
}

/**
 * Reorders a song's score pages by delta (-1 or +1) while preserving every
 * marker, segment, lastAnchor, and resume binding by stable pageId.
 */
export function reorderSongPages(song: SongDocument, pageId: string, delta: number): boolean {
  const index = song.pages.findIndex((p) => p.id === pageId)
  const next = index + delta
  if (index < 0 || next < 0 || next >= song.pages.length || next === index) return false
  const pages = [...song.pages]
  ;[pages[index], pages[next]] = [pages[next], pages[index]]
  song.pages = pages
  song.updatedAt = Date.now()
  return true
}

export interface RemovePageResult {
  removedPage: ScorePage
  removedIndex: number
  removedMarkerCount: number
}

/**
 * Safely removes a page (keeping at least 1 page), preserves all markers and anchors
 * belonging to surviving pages, and remaps lastAnchor/resume only if they pointed to
 * the removed page.
 */
export function removeSongPageSafely(song: SongDocument, pageId: string): RemovePageResult | null {
  if (song.pages.length <= 1) return null
  const index = song.pages.findIndex((p) => p.id === pageId)
  if (index < 0) return null

  const [removedPage] = song.pages.splice(index, 1)
  const beforeMarkers = song.markers.length
  song.markers = song.markers.filter((m) => m.anchor.pageId !== pageId)
  const removedMarkerCount = beforeMarkers - song.markers.length

  const fallbackPage = song.pages[Math.min(index, song.pages.length - 1)] || song.pages[0]

  if (song.lastPageId === pageId || song.lastAnchor?.pageId === pageId) {
    song.lastPageId = fallbackPage.id
    song.lastPdfPageNum = fallbackPage.type === 'pdf' ? 1 : undefined
    song.lastAnchor = {
      songId: song.id,
      pageId: fallbackPage.id,
      pdfPageNum: fallbackPage.type === 'pdf' ? 1 : undefined,
      relY: 0,
      relX: 0.5,
    }
  }

  if (song.resume?.anchor.pageId === pageId) {
    const nextMarker = song.markers[0]
    song.resume = nextMarker
      ? {
          anchor: { ...nextMarker.anchor },
          bpm: nextMarker.bpm || song.defaultBpm,
          markerId: nextMarker.id,
          notePreview: nextMarker.note,
          updatedAt: Date.now(),
        }
      : null
  }

  song.updatedAt = Date.now()
  return { removedPage, removedIndex: index, removedMarkerCount }
}

export function parseTagsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，、\s]+/)
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 12),
    ),
  )
}

export function collectAllTags(songs: readonly SongDocument[]): string[] {
  const counts = new Map<string, number>()
  for (const song of songs) {
    for (const tag of song.tags || []) {
      counts.set(tag, (counts.get(tag) || 0) + 1)
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || naturalCompare(a[0], b[0]))
    .map(([tag]) => tag)
}

export function filterLibrarySongs(
  songs: readonly SongDocument[],
  query: string,
  filter: 'all' | 'recent' | 'favorite',
  activeTag: string | null,
): SongDocument[] {
  const q = query.trim().toLowerCase()
  let result = songs.filter((song) => {
    if (activeTag && !(song.tags || []).includes(activeTag)) return false
    if (!q) return true
    const haystack = [song.title, song.author, song.tuning, ...(song.tags || [])]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    return haystack.includes(q)
  })
  if (filter === 'favorite') result = result.filter((s) => s.favorite)
  if (filter === 'recent') result = [...result].sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0)).slice(0, 12)
  return result
}

export interface DifficultyHotspot {
  marker: PageMarker
  unitIndex: number
  displayPageNum: number
  totalDisplayPages: number
  trackPercent: number
  practiceHits: number
  intensity: 1 | 2 | 3
}

/**
 * Computes factual Difficulty Heatmap hotspots along the full song track.
 * Intensity reflects ONLY real user practice hit counts (never fabricated scores).
 */
export function computeDifficultyHotspots(
  song: SongDocument,
  units: readonly LogicalPageUnit[],
): DifficultyHotspot[] {
  if (!units.length || !song.markers.length) return []
  const total = units.length
  const list: DifficultyHotspot[] = []

  for (const marker of song.markers) {
    const unit = findUnitByAnchor(units as LogicalPageUnit[], marker.anchor)
    if (!unit) continue
    const hits = Math.max(1, Math.floor(Number(marker.practiceHits) || 1))
    const rawPct = ((unit.unitIndex + Math.max(0, Math.min(1, marker.anchor.relY))) / total) * 100
    const trackPercent = Math.max(2, Math.min(98, Number(rawPct.toFixed(2))))
    const intensity: 1 | 2 | 3 = hits >= 4 ? 3 : hits >= 2 ? 2 : 1
    list.push({
      marker,
      unitIndex: unit.unitIndex,
      displayPageNum: unit.displayPageNum,
      totalDisplayPages: total,
      trackPercent,
      practiceHits: hits,
      intensity,
    })
  }

  return list.sort((a, b) => a.trackPercent - b.trackPercent)
}
