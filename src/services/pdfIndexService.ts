import type { PageSourceKind, RelativeAnchor, ScorePage } from '../domain/model'

export interface LogicalPageUnit {
  unitKey: string
  unitIndex: number
  displayPageNum: number
  totalDisplayPages: number
  pageId: string
  pageIndex: number
  pageType: PageSourceKind
  pageName: string
  pdfPageNum?: number
  pdfTotalPages?: number
}

export function makeUnitKey(pageId: string, pdfPageNum?: number): string {
  return pdfPageNum && pdfPageNum >= 1 ? `${pageId}#p${pdfPageNum}` : pageId
}

export function buildLogicalPageIndex(pages: ScorePage[]): LogicalPageUnit[] {
  const drafts: Omit<LogicalPageUnit, 'unitIndex' | 'displayPageNum' | 'totalDisplayPages'>[] = []

  pages.forEach((page, pageIndex) => {
    if (page.type === 'pdf') {
      const count = Math.max(1, Number(page.pageCount) || 1)
      for (let pdfPageNum = 1; pdfPageNum <= count; pdfPageNum += 1) {
        drafts.push({
          unitKey: makeUnitKey(page.id, pdfPageNum),
          pageId: page.id,
          pageIndex,
          pageType: 'pdf',
          pageName: page.name,
          pdfPageNum,
          pdfTotalPages: count,
        })
      }
    } else {
      drafts.push({
        unitKey: makeUnitKey(page.id),
        pageId: page.id,
        pageIndex,
        pageType: page.type,
        pageName: page.name,
      })
    }
  })

  const totalDisplayPages = drafts.length
  return drafts.map((draft, unitIndex) => ({
    ...draft,
    unitIndex,
    displayPageNum: unitIndex + 1,
    totalDisplayPages,
  }))
}

export function countSongLogicalPages(pages: ScorePage[]): number {
  return pages.reduce((sum, page) => {
    if (page.type === 'pdf') return sum + Math.max(1, Number(page.pageCount) || 1)
    return sum + 1
  }, 0)
}

export function findUnitByAnchor(
  units: LogicalPageUnit[],
  anchor: Pick<RelativeAnchor, 'pageId' | 'pdfPageNum'> | null | undefined,
): LogicalPageUnit | null {
  if (!anchor || !units.length) return null
  if (anchor.pdfPageNum && anchor.pdfPageNum >= 1) {
    const exact = units.find(
      (unit) => unit.pageId === anchor.pageId && unit.pdfPageNum === anchor.pdfPageNum,
    )
    if (exact) return exact
  }
  return units.find((unit) => unit.pageId === anchor.pageId) || null
}

export function stepLogicalUnit(
  units: LogicalPageUnit[],
  currentUnitKey: string | null,
  delta: number,
): LogicalPageUnit | null {
  if (!units.length) return null
  const currentIndex = currentUnitKey
    ? units.findIndex((unit) => unit.unitKey === currentUnitKey)
    : 0
  const baseIndex = currentIndex >= 0 ? currentIndex : 0
  const nextIndex = Math.max(0, Math.min(units.length - 1, baseIndex + delta))
  return units[nextIndex] || null
}

export function formatPageProgress(currentDisplayPage: number, totalDisplayPages: number): string {
  if (totalDisplayPages <= 0) return '暂无谱页'
  const clamped = Math.max(1, Math.min(totalDisplayPages, currentDisplayPage))
  return `第 ${clamped} / ${totalDisplayPages} 页`
}

export function formatCompactPageProgress(currentDisplayPage: number, totalDisplayPages: number): string {
  if (totalDisplayPages <= 0) return '0 / 0'
  const clamped = Math.max(1, Math.min(totalDisplayPages, currentDisplayPage))
  return `${clamped} / ${totalDisplayPages}`
}
