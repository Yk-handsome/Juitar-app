// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { computePdfRenderWindow, PdfRenderManager, type PdfDocumentLike, type PdfFrameEntry } from './pdfRenderManager'

describe('pdfRenderManager (Spec 07: windowed rendering & proactive canvas eviction)', () => {
  it('computes bounded visible + prefetch window and evicts far pages on a 30-page PDF', () => {
    const plan1 = computePdfRenderWindow([1, 2], 30, new Set(), 2)
    expect(Array.from(plan1.keepSet).sort((a, b) => a - b)).toEqual([1, 2, 3, 4])
    expect(plan1.renderOrder).toEqual([1, 2, 3, 4])
    expect(plan1.evictList).toEqual([])

    const plan2 = computePdfRenderWindow([15], 30, new Set([1, 2, 3, 4]), 2)
    expect(Array.from(plan2.keepSet).sort((a, b) => a - b)).toEqual([13, 14, 15, 16, 17])
    expect(plan2.evictList.sort((a, b) => a - b)).toEqual([1, 2, 3, 4])
    expect(plan2.renderOrder[0]).toBe(15)
  })

  it('keeps peak active canvases far below 30 and destroys cleanly on song switch', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const destroySpy = vi.fn(async () => {})
    const pdf: PdfDocumentLike = {
      numPages: 30,
      async getPage() {
        return {
          getViewport: ({ scale }) => ({ width: 595 * scale, height: 842 * scale }),
          render: () => ({ promise: Promise.resolve() }),
        }
      },
      destroy: destroySpy,
    }

    const frames = new Map<number, PdfFrameEntry>()
    for (let p = 1; p <= 30; p += 1) {
      const shell = document.createElement('section')
      const frame = document.createElement('div')
      shell.append(frame)
      frames.set(p, { pageNum: p, shell, frame })
    }

    const mgr = new PdfRenderManager({
      pdf,
      pageName: 'long-30.pdf',
      frames,
      getRenderWidth: () => 393,
      radius: 2,
    })

    await mgr.updateVisiblePages([1, 2])
    expect(mgr.getMetrics().activeCanvasCount).toBe(4)

    await mgr.updateVisiblePages([15])
    const mid = mgr.getMetrics()
    expect(mid.activeCanvasCount).toBe(5)
    expect(mid.evictedCount).toBe(4)
    expect(mid.peakActiveCanvasCount).toBeLessThanOrEqual(5)
    expect(frames.get(1)!.frame.querySelector('canvas')).toBeNull()
    expect(frames.get(15)!.frame.querySelector('canvas')).not.toBeNull()

    await mgr.updateVisiblePages([29, 30])
    expect(mgr.getMetrics().activeCanvasCount).toBe(4)
    expect(mgr.getMetrics().peakActiveCanvasCount).toBeLessThanOrEqual(5)

    mgr.destroy()
    expect(mgr.getMetrics().activeCanvasCount).toBe(0)
    expect(destroySpy).toHaveBeenCalledTimes(1)
  })
})
