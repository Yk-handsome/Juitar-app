import { describe, expect, it } from 'vitest'
import { createDefaultSong } from '../domain/model'
import {
  deletePracticeSegment,
  formatSegmentCapsuleText,
  resolveNextDayResumeContext,
  savePracticeSegment,
} from './practiceSegmentService'

describe('practiceSegmentService (Scenario B: next-day practice resume context)', () => {
  it('saves A-B bar segment with speedRatio, count-in, and fingering note and resolves next-day resume cleanly', () => {
    const song = createDefaultSong(1000)
    const seg = savePracticeSegment(song, {
      anchor: { songId: song.id, pageId: 'page-default', relY: 0.35, relX: 0.5 },
      note: '第2-3小节换把：无名指提前到位',
      originalBpm: 120,
      speedRatio: 0.75,
      countInBeats: 4,
      loopA: 2,
      loopB: 3,
      nextAction: '稳定三遍后提速到 0.85x',
    }, 2000)

    expect(seg).toMatchObject({
      title: '第 2–3 小节慢练',
      bpm: 90,
      speedRatio: 0.75,
      countInBeats: 4,
      loopA: 2,
      loopB: 3,
    })
    expect(song.resume?.segmentId).toBe(seg.id)

    const ctx = resolveNextDayResumeContext(song)!
    expect(ctx).toMatchObject({
      pageId: 'page-default',
      loopA: 2,
      loopB: 3,
      speedRatio: 0.75,
      effectiveBpm: 90,
      countInEnabled: true,
      note: '第2-3小节换把：无名指提前到位',
    })
    expect(formatSegmentCapsuleText(seg)).toContain('小节 2–3')
    expect(formatSegmentCapsuleText(seg)).toContain('90 BPM (75%·预备拍)')

    expect(deletePracticeSegment(song, seg.id)).toBe(true)
    expect(resolveNextDayResumeContext(song)).toBeNull()
  })
})
