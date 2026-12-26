import { clamp01, type RelativeAnchor } from '../domain/model'

export interface LogicalPageRect {
  unitKey: string
  pageId: string
  pdfPageNum?: number
  top: number
  height: number
}

export interface ViewportAnchorCapture {
  anchor: RelativeAnchor
  unitKey: string
  unitIndex: number
}

export const DEFAULT_FOCAL_RATIO = 0.5

/**
 * Captures a resolution-independent anchor for the current viewport center
 * (or custom focal ratio within viewportHeight) relative to logical page rects
 * expressed in scroll-content coordinates (top >= 0, height > 0).
 */
export function captureViewportAnchor(
  songId: string,
  scrollTop: number,
  viewportHeight: number,
  pageRects: LogicalPageRect[],
  focalRatio = DEFAULT_FOCAL_RATIO,
): ViewportAnchorCapture | null {
  if (!pageRects.length) return null
  const safeViewportHeight = Math.max(1, viewportHeight)
  const focalY = Math.max(0, scrollTop) + safeViewportHeight * clamp01(focalRatio)

  let matchedIndex = 0
  let bestDistance = Number.POSITIVE_INFINITY

  for (let index = 0; index < pageRects.length; index += 1) {
    const rect = pageRects[index]
    const bottom = rect.top + Math.max(1, rect.height)
    if (focalY >= rect.top && focalY <= bottom) {
      matchedIndex = index
      bestDistance = 0
      break
    }
    const distance = focalY < rect.top ? rect.top - focalY : focalY - bottom
    if (distance < bestDistance) {
      bestDistance = distance
      matchedIndex = index
    }
  }

  const matched = pageRects[matchedIndex]
  const relY = clamp01((focalY - matched.top) / Math.max(1, matched.height))

  return {
    unitKey: matched.unitKey,
    unitIndex: matchedIndex,
    anchor: {
      songId,
      pageId: matched.pageId,
      pdfPageNum: matched.pdfPageNum,
      relY: Number(relY.toFixed(5)),
      relX: 0.5,
    },
  }
}

/**
 * Computes the exact scrollTop that restores the given RelativeAnchor back to
 * the same viewport focal ratio across portrait/landscape rotations, resizes,
 * song switches, and cold reloads.
 */
export function computeScrollTopForAnchor(
  anchor: Pick<RelativeAnchor, 'pageId' | 'pdfPageNum' | 'relY'> | null | undefined,
  viewportHeight: number,
  scrollHeight: number,
  pageRects: LogicalPageRect[],
  focalRatio = DEFAULT_FOCAL_RATIO,
): number | null {
  if (!anchor || !pageRects.length) return null
  let matched: LogicalPageRect | undefined
  if (anchor.pdfPageNum && anchor.pdfPageNum >= 1) {
    matched = pageRects.find(
      (rect) => rect.pageId === anchor.pageId && rect.pdfPageNum === anchor.pdfPageNum,
    )
  }
  if (!matched) {
    matched = pageRects.find((rect) => rect.pageId === anchor.pageId)
  }
  if (!matched) return null

  const targetContentY = matched.top + clamp01(anchor.relY) * Math.max(1, matched.height)
  const desired = targetContentY - Math.max(1, viewportHeight) * clamp01(focalRatio)
  const maxScroll = Math.max(0, scrollHeight - Math.max(1, viewportHeight))
  return Math.max(0, Math.min(maxScroll, Math.round(desired)))
}

/**
 * Computes the viewport-relative Y coordinate of a marker at anchor.relY
 * given a scrollTop and logical page rect. Useful for verification & tests.
 */
export function computeAnchorViewportY(
  anchor: Pick<RelativeAnchor, 'pageId' | 'pdfPageNum' | 'relY'>,
  scrollTop: number,
  pageRects: LogicalPageRect[],
): number | null {
  const matched =
    (anchor.pdfPageNum
      ? pageRects.find((rect) => rect.pageId === anchor.pageId && rect.pdfPageNum === anchor.pdfPageNum)
      : undefined) || pageRects.find((rect) => rect.pageId === anchor.pageId)
  if (!matched) return null
  return matched.top + clamp01(anchor.relY) * Math.max(1, matched.height) - scrollTop
}

export function measurePageRectsFromDom(
  scrollEl: HTMLElement,
  selector = '.logical-page',
): LogicalPageRect[] {
  const scrollRect = scrollEl.getBoundingClientRect()
  const scrollTop = scrollEl.scrollTop
  const nodes = Array.from(scrollEl.querySelectorAll<HTMLElement>(selector))
  return nodes.map((node) => {
    const rect = node.getBoundingClientRect()
    const pdfRaw = Number(node.dataset.pdfPage)
    return {
      unitKey: node.dataset.unitKey || node.dataset.pageId || '',
      pageId: node.dataset.pageId || '',
      pdfPageNum: Number.isFinite(pdfRaw) && pdfRaw >= 1 ? Math.floor(pdfRaw) : undefined,
      top: rect.top - scrollRect.top + scrollTop,
      height: Math.max(1, rect.height),
    }
  })
}
