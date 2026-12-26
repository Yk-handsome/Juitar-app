import { describe, expect, it } from 'vitest'
import {
  buildLogicalPageIndex,
  countSongLogicalPages,
  findUnitByAnchor,
  formatCompactPageProgress,
  formatPageProgress,
  makeUnitKey,
  stepLogicalUnit,
} from './pdfIndexService'
import type { ScorePage } from '../domain/model'

describe('pdfIndexService (R0-DEF-05 regression: real PDF internal pages 1..N)', () => {
  const tenPagePdf: ScorePage[] = [
    { id: 'page-pdf-1', type: 'pdf', name: 'juitar-r0-ten-pages.pdf', pageCount: 10 },
  ]

  it('expands a 10-page PDF into 10 logical pages instead of 1 / 1', () => {
    const units = buildLogicalPageIndex(tenPagePdf)
    expect(units).toHaveLength(10)
    expect(countSongLogicalPages(tenPagePdf)).toBe(10)
    expect(units[6]).toMatchObject({
      unitKey: 'page-pdf-1#p7',
      displayPageNum: 7,
      totalDisplayPages: 10,
      pageId: 'page-pdf-1',
      pdfPageNum: 7,
      pdfTotalPages: 10,
    })
    expect(formatPageProgress(units[6].displayPageNum, units[6].totalDisplayPages)).toBe('第 7 / 10 页')
    expect(formatCompactPageProgress(units[6].displayPageNum, units[6].totalDisplayPages)).toBe('7 / 10')
  })

  it('steps prev/next across internal PDF pages cleanly and clamps at boundaries', () => {
    const units = buildLogicalPageIndex(tenPagePdf)
    const p7 = findUnitByAnchor(units, { pageId: 'page-pdf-1', pdfPageNum: 7 })
    expect(p7?.unitKey).toBe(makeUnitKey('page-pdf-1', 7))

    const p8 = stepLogicalUnit(units, p7!.unitKey, 1)
    expect(p8?.pdfPageNum).toBe(8)
    expect(formatPageProgress(p8!.displayPageNum, p8!.totalDisplayPages)).toBe('第 8 / 10 页')

    const backToP7 = stepLogicalUnit(units, p8!.unitKey, -1)
    expect(backToP7?.pdfPageNum).toBe(7)

    const clampedStart = stepLogicalUnit(units, units[0].unitKey, -1)
    expect(clampedStart?.pdfPageNum).toBe(1)

    const clampedEnd = stepLogicalUnit(units, units[9].unitKey, 1)
    expect(clampedEnd?.pdfPageNum).toBe(10)
  })

  it('indexes mixed image + 10-page PDF + image songs continuously', () => {
    const mixed: ScorePage[] = [
      { id: 'img-1', type: 'image', name: 'cover.png' },
      { id: 'pdf-1', type: 'pdf', name: 'part.pdf', pageCount: 10 },
      { id: 'img-2', type: 'image', name: 'outro.png' },
    ]
    const units = buildLogicalPageIndex(mixed)
    expect(units).toHaveLength(12)
    expect(units[7]).toMatchObject({
      pageId: 'pdf-1',
      pdfPageNum: 7,
      displayPageNum: 8,
      totalDisplayPages: 12,
    })
  })
})
