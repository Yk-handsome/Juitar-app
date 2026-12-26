export interface PdfPageLike {
  getViewport(opts: { scale: number }): { width: number; height: number }
  render(opts: {
    canvasContext: CanvasRenderingContext2D | null
    viewport: { width: number; height: number }
  }): { promise: Promise<void>; cancel?: () => void }
}

export interface PdfDocumentLike {
  numPages: number
  getPage(pageNum: number): Promise<PdfPageLike>
  destroy(): Promise<void>
}

export interface PdfRenderWindow {
  keepSet: Set<number>
  renderOrder: number[]
  evictList: number[]
}

/**
 * Pure visible-window scheduler for long PDFs (Spec 07).
 * Keeps only [minVisible - radius .. maxVisible + radius] active in memory
 * and returns far pages for proactive canvas eviction.
 */
export function computePdfRenderWindow(
  visiblePages: readonly number[],
  totalPages: number,
  activeRenderedPages: ReadonlySet<number>,
  radius = 2,
): PdfRenderWindow {
  const safeTotal = Math.max(1, totalPages)
  const validVisible = visiblePages
    .map((p) => Math.max(1, Math.min(safeTotal, Math.floor(p))))
    .filter((p) => Number.isFinite(p))

  const focusPages = validVisible.length ? validVisible : [1]
  const minVisible = Math.min(...focusPages)
  const maxVisible = Math.max(...focusPages)
  const keepStart = Math.max(1, minVisible - radius)
  const keepEnd = Math.min(safeTotal, maxVisible + radius)

  const keepSet = new Set<number>()
  for (let p = keepStart; p <= keepEnd; p += 1) {
    keepSet.add(p)
  }

  // Render visible pages first, then adjacent prefetch pages radiating outward
  const renderOrder: number[] = []
  const seen = new Set<number>()
  const pushIfNeeded = (pageNum: number) => {
    if (seen.has(pageNum) || activeRenderedPages.has(pageNum)) return
    if (pageNum >= keepStart && pageNum <= keepEnd) {
      seen.add(pageNum)
      renderOrder.push(pageNum)
    }
  }

  for (const p of focusPages) pushIfNeeded(p)
  for (let dist = 1; dist <= radius; dist += 1) {
    pushIfNeeded(maxVisible + dist)
    pushIfNeeded(minVisible - dist)
  }
  for (let p = keepStart; p <= keepEnd; p += 1) pushIfNeeded(p)

  const evictList: number[] = []
  for (const activePage of activeRenderedPages) {
    if (!keepSet.has(activePage)) evictList.push(activePage)
  }

  return { keepSet, renderOrder, evictList }
}

export interface PdfFrameEntry {
  pageNum: number
  shell: HTMLElement
  frame: HTMLElement
}

export interface PdfRenderMetrics {
  totalPages: number
  activeCanvasCount: number
  peakActiveCanvasCount: number
  evictedCount: number
  renderedPages: number[]
}

export interface PdfRenderManagerOptions {
  pdf: PdfDocumentLike
  pageName: string
  frames: Map<number, PdfFrameEntry>
  getRenderWidth: () => number
  radius?: number
  onFirstPageThumbnail?: (canvas: HTMLCanvasElement) => void
  onPageRendered?: (pageNum: number) => void
}

/**
 * Windowed PDF canvas lifecycle controller:
 * - Renders only visible + adjacent pages (radius = 2 by default)
 * - Evicts off-window canvases (sets width=0, height=0, removes DOM node)
 *   while preserving frame aspect-ratio height so scroll position never jumps
 * - Cancels in-flight tasks & calls pdf.destroy() immediately on song switch/close
 */
export class PdfRenderManager {
  private readonly pdf: PdfDocumentLike
  private readonly pageName: string
  private readonly frames: Map<number, PdfFrameEntry>
  private readonly getRenderWidth: () => number
  private readonly radius: number
  private readonly onFirstPageThumbnail?: (canvas: HTMLCanvasElement) => void
  private readonly onPageRendered?: (pageNum: number) => void

  private activeCanvases = new Map<number, HTMLCanvasElement>()
  private inFlightPages = new Set<number>()
  private activeRenderTasks = new Set<{ cancel?: () => void }>()
  private peakActiveCanvasCount = 0
  private evictedCount = 0
  private destroyed = false
  private firstThumbCaptured = false
  private lastVisiblePages: number[] = [1]
  private zoomScale = 1
  private queuePromise: Promise<void> = Promise.resolve()

  constructor(options: PdfRenderManagerOptions) {
    this.pdf = options.pdf
    this.pageName = options.pageName
    this.frames = options.frames
    this.getRenderWidth = options.getRenderWidth
    this.radius = options.radius ?? 2
    this.onFirstPageThumbnail = options.onFirstPageThumbnail
    this.onPageRendered = options.onPageRendered
  }

  getMetrics(): PdfRenderMetrics {
    return {
      totalPages: this.pdf.numPages,
      activeCanvasCount: this.activeCanvases.size,
      peakActiveCanvasCount: this.peakActiveCanvasCount,
      evictedCount: this.evictedCount,
      renderedPages: Array.from(this.activeCanvases.keys()).sort((a, b) => a - b),
    }
  }

  updateVisiblePages(visiblePages: number[]): Promise<void> {
    if (this.destroyed) return Promise.resolve()
    this.lastVisiblePages = visiblePages.length ? [...visiblePages] : [1]
    this.queuePromise = this.queuePromise.then(() => this.syncWindow(this.lastVisiblePages))
    return this.queuePromise
  }

  setZoomScale(scale: number): Promise<void> {
    if (this.destroyed) return Promise.resolve()
    const clamped = Math.max(1, Math.min(2.5, scale))
    if (Math.abs(clamped - this.zoomScale) < 0.05) return Promise.resolve()
    this.zoomScale = clamped
    // Evict existing canvases so currently visible window re-renders sharply at new zoom
    for (const pageNum of Array.from(this.activeCanvases.keys())) {
      this.evictPage(pageNum)
    }
    return this.updateVisiblePages(this.lastVisiblePages)
  }

  private evictPage(pageNum: number): void {
    const canvas = this.activeCanvases.get(pageNum)
    if (!canvas) return
    canvas.width = 0
    canvas.height = 0
    canvas.remove()
    this.activeCanvases.delete(pageNum)
    this.evictedCount += 1
  }

  private async syncWindow(visiblePages: number[]): Promise<void> {
    if (this.destroyed) return
    const windowPlan = computePdfRenderWindow(
      visiblePages,
      this.pdf.numPages,
      new Set(this.activeCanvases.keys()),
      this.radius,
    )

    for (const pageToEvict of windowPlan.evictList) {
      this.evictPage(pageToEvict)
    }

    for (const pageNum of windowPlan.renderOrder) {
      if (this.destroyed) return
      if (this.activeCanvases.has(pageNum) || this.inFlightPages.has(pageNum)) continue
      // Skip if window moved away while queued
      const latestPlan = computePdfRenderWindow(
        this.lastVisiblePages,
        this.pdf.numPages,
        new Set(this.activeCanvases.keys()),
        this.radius,
      )
      if (!latestPlan.keepSet.has(pageNum)) continue
      await this.renderSinglePage(pageNum)
    }
  }

  private async renderSinglePage(pageNum: number): Promise<void> {
    if (this.destroyed) return
    const entry = this.frames.get(pageNum)
    if (!entry) return

    this.inFlightPages.add(pageNum)
    try {
      const pdfPage = await this.pdf.getPage(pageNum)
      if (this.destroyed) return

      const base = pdfPage.getViewport({ scale: 1 })
      const hostWidth = Math.max(320, this.getRenderWidth())
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const renderScale = Math.max(1, (hostWidth * this.zoomScale * dpr) / Math.max(1, base.width))
      const viewport = pdfPage.getViewport({ scale: renderScale })

      const canvas = document.createElement('canvas')
      canvas.className = 'pdf-canvas'
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      canvas.dataset.pdfPage = String(pageNum)
      canvas.setAttribute('aria-label', `${this.pageName} 第 ${pageNum} 页`)

      entry.frame.style.aspectRatio = `${(base.width / Math.max(1, base.height)).toFixed(4)}`
      entry.frame.replaceChildren(canvas)

      const renderTask = pdfPage.render({
        canvasContext: canvas.getContext('2d'),
        viewport,
      })
      this.activeRenderTasks.add(renderTask)
      try {
        await renderTask.promise
      } finally {
        this.activeRenderTasks.delete(renderTask)
      }

      if (this.destroyed) {
        canvas.width = 0
        canvas.height = 0
        canvas.remove()
        return
      }

      this.activeCanvases.set(pageNum, canvas)
      if (this.activeCanvases.size > this.peakActiveCanvasCount) {
        this.peakActiveCanvasCount = this.activeCanvases.size
      }

      if (pageNum === 1 && !this.firstThumbCaptured && this.onFirstPageThumbnail) {
        this.firstThumbCaptured = true
        this.onFirstPageThumbnail(canvas)
      }
      this.onPageRendered?.(pageNum)
    } catch {
      // Cancelled or disposed mid-render; safe to ignore when destroyed
    } finally {
      this.inFlightPages.delete(pageNum)
    }
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    for (const task of this.activeRenderTasks) {
      try {
        task.cancel?.()
      } catch { /* ignore */ }
    }
    this.activeRenderTasks.clear()
    for (const pageNum of Array.from(this.activeCanvases.keys())) {
      this.evictPage(pageNum)
    }
    this.pdf.destroy().catch(() => {})
  }
}
