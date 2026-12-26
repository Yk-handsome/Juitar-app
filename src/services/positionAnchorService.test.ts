import { describe, expect, it } from 'vitest'
import {
  captureViewportAnchor,
  computeAnchorViewportY,
  computeScrollTopForAnchor,
  type LogicalPageRect,
} from './positionAnchorService'

function buildTenPdfRects(pageWidth: number, aspectHeightOverWidth = 1.414, gap = 12): {
  rects: LogicalPageRect[]
  scrollHeight: number
} {
  const pageHeight = Math.round(pageWidth * aspectHeightOverWidth)
  const rects: LogicalPageRect[] = []
  let cursor = 0
  for (let i = 1; i <= 10; i += 1) {
    rects.push({
      unitKey: `pdf-1#p${i}`,
      pageId: 'pdf-1',
      pdfPageNum: i,
      top: cursor,
      height: pageHeight,
    })
    cursor += pageHeight + gap
  }
  return { rects, scrollHeight: cursor + 60 }
}

describe('positionAnchorService (R0 rotation drift & cold-start reset regression)', () => {
  it('keeps page 7 middle anchor within <= 10% viewport height across 393x873 -> 874x394 -> 393x873', () => {
    const portraitViewportH = 743 // 873 minus chrome
    const landscapeViewportH = 350 // 394 minus compact bar
    const portrait = buildTenPdfRects(393)
    const landscape = buildTenPdfRects(874)

    // Scroll to page 7 middle in portrait
    const page7Portrait = portrait.rects[6]
    const initialMarkerContentY = page7Portrait.top + page7Portrait.height * 0.5
    const initialScrollTop = Math.round(initialMarkerContentY - portraitViewportH * 0.5)

    const captured = captureViewportAnchor('song-pdf', initialScrollTop, portraitViewportH, portrait.rects)
    expect(captured).not.toBeNull()
    expect(captured!.anchor.pdfPageNum).toBe(7)
    expect(captured!.anchor.relY).toBeCloseTo(0.5, 2)

    const portraitYBefore = computeAnchorViewportY(captured!.anchor, initialScrollTop, portrait.rects)!

    // Rotate to landscape 874x394: naive raw scrollTop would drift page 7 completely off-screen (R0 bug!)
    const naiveDriftY = computeAnchorViewportY(captured!.anchor, initialScrollTop, landscape.rects)!
    expect(Math.abs(naiveDriftY - landscapeViewportH * 0.5)).toBeGreaterThan(landscapeViewportH)

    // Anchor-based restore places page 7 middle directly at landscape viewport center
    const landscapeScrollTop = computeScrollTopForAnchor(
      captured!.anchor,
      landscapeViewportH,
      landscape.scrollHeight,
      landscape.rects,
    )!
    const landscapeY = computeAnchorViewportY(captured!.anchor, landscapeScrollTop, landscape.rects)!
    expect(Math.abs(landscapeY - landscapeViewportH * 0.5)).toBeLessThanOrEqual(2)

    // Rotate back to portrait 393x873
    const restoredPortraitScrollTop = computeScrollTopForAnchor(
      captured!.anchor,
      portraitViewportH,
      portrait.scrollHeight,
      portrait.rects,
    )!
    const portraitYAfter = computeAnchorViewportY(captured!.anchor, restoredPortraitScrollTop, portrait.rects)!
    const driftPx = Math.abs(portraitYAfter - portraitYBefore)
    const driftPercent = (driftPx / 873) * 100

    expect(driftPx).toBeLessThanOrEqual(2)
    expect(driftPercent).toBeLessThanOrEqual(10)
  })

  it('restores exact page 7 anchor after reload instead of resetting scrollTop to 0', () => {
    const portraitViewportH = 743
    const portrait = buildTenPdfRects(393)
    const savedAnchor = { songId: 'song-pdf', pageId: 'pdf-1', pdfPageNum: 7, relY: 0.52, relX: 0.5 }
    const scrollTop = computeScrollTopForAnchor(savedAnchor, portraitViewportH, portrait.scrollHeight, portrait.rects)!
    expect(scrollTop).toBeGreaterThan(2000)

    const recaptured = captureViewportAnchor('song-pdf', scrollTop, portraitViewportH, portrait.rects)!
    expect(recaptured.anchor.pdfPageNum).toBe(7)
    expect(recaptured.anchor.relY).toBeCloseTo(0.52, 2)
  })
})
