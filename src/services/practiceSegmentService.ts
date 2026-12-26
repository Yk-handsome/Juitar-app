import {
  uid,
  type PracticeSegment,
  type RelativeAnchor,
  type SongDocument,
} from '../domain/model'
import { clampSpeedRatio, computeEffectiveBpm } from './playbackService'

export interface SaveSegmentInput {
  id?: string
  anchor: RelativeAnchor
  title?: string
  note: string
  originalBpm: number
  speedRatio: number
  countInBeats: number
  loopA?: number
  loopB?: number
  nextAction?: string
}

export interface NextDayResumeContext {
  segment: PracticeSegment
  pageId: string
  loopA?: number
  loopB?: number
  speedRatio: number
  effectiveBpm: number
  countInEnabled: boolean
  note: string
}

export function savePracticeSegment(
  song: SongDocument,
  input: SaveSegmentInput,
  now = Date.now(),
): PracticeSegment {
  const ratio = clampSpeedRatio(input.speedRatio)
  const effectiveBpm = computeEffectiveBpm(input.originalBpm, ratio)
  const loopA = input.loopA && input.loopA >= 1 ? Math.floor(input.loopA) : undefined
  const loopB = input.loopB && input.loopB >= 1 ? Math.max(loopA ?? 1, Math.floor(input.loopB)) : undefined
  const defaultTitle = loopA && loopB ? `第 ${loopA}–${loopB} 小节慢练` : '重点练习片段'
  const cleanTitle = (input.title || '').trim() || defaultTitle
  const cleanNote = input.note.trim()

  const existing = input.id ? song.segments.find((s) => s.id === input.id) : undefined
  let saved: PracticeSegment
  if (existing) {
    existing.anchor = { ...input.anchor, songId: song.id }
    existing.title = cleanTitle
    existing.note = cleanNote
    existing.bpm = effectiveBpm
    existing.speedRatio = ratio
    existing.countInBeats = Math.max(0, Math.min(8, Math.floor(input.countInBeats)))
    existing.loopA = loopA
    existing.loopB = loopB
    existing.lastPracticedAt = now
    existing.nextAction = input.nextAction || existing.nextAction
    saved = existing
  } else {
    saved = {
      id: uid('seg'),
      anchor: { ...input.anchor, songId: song.id },
      title: cleanTitle,
      note: cleanNote,
      bpm: effectiveBpm,
      speedRatio: ratio,
      countInBeats: Math.max(0, Math.min(8, Math.floor(input.countInBeats))),
      loopA,
      loopB,
      lastPracticedAt: now,
      nextAction: input.nextAction,
    }
    song.segments.unshift(saved)
  }

  song.resume = {
    anchor: { ...saved.anchor },
    bpm: effectiveBpm,
    segmentId: saved.id,
    notePreview: cleanNote || cleanTitle,
    updatedAt: now,
  }
  song.lastAnchor = { ...saved.anchor }
  song.lastPageId = saved.anchor.pageId
  song.updatedAt = now
  return saved
}

export function deletePracticeSegment(song: SongDocument, segmentId: string): boolean {
  const before = song.segments.length
  song.segments = song.segments.filter((s) => s.id !== segmentId)
  if (song.segments.length === before) return false
  if (song.resume?.segmentId === segmentId) {
    const next = song.segments[0]
    song.resume = next
      ? {
          anchor: { ...next.anchor },
          bpm: next.bpm,
          segmentId: next.id,
          notePreview: next.note || next.title,
          updatedAt: Date.now(),
        }
      : null
  }
  song.updatedAt = Date.now()
  return true
}

export function resolveNextDayResumeContext(song: SongDocument): NextDayResumeContext | null {
  const segId = song.resume?.segmentId
  const segment = (segId ? song.segments.find((s) => s.id === segId) : undefined) || song.segments[0]
  if (!segment) return null
  return {
    segment,
    pageId: segment.anchor.pageId,
    loopA: segment.loopA,
    loopB: segment.loopB,
    speedRatio: clampSpeedRatio(segment.speedRatio || 1),
    effectiveBpm: segment.bpm || song.defaultBpm || 90,
    countInEnabled: (segment.countInBeats || 0) > 0,
    note: segment.note,
  }
}

export function formatSegmentCapsuleText(segment: PracticeSegment): string {
  const rangePart = segment.loopA && segment.loopB ? `小节 ${segment.loopA}–${segment.loopB}` : segment.title
  const ratioPct = `${Math.round(clampSpeedRatio(segment.speedRatio) * 100)}%`
  const countInPart = segment.countInBeats > 0 ? '·预备拍' : ''
  const notePart = segment.note ? ` · ${segment.note.slice(0, 18)}${segment.note.length > 18 ? '…' : ''}` : ''
  return `续练 · ${rangePart} · ${segment.bpm} BPM (${ratioPct}${countInPart})${notePart}`
}
