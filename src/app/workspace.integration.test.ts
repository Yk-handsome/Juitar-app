// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { mountWorkspace, type PdfJsLike } from './workspace'
import { createMemoryBlobStore } from '../services/blobStore'
import { SCHEMA_VERSION, STORAGE_KEYS, type SongDocument } from '../domain/model'

function createFakeTenPagePdfJs(): PdfJsLike {
  return {
    getDocument() {
      return {
        promise: Promise.resolve({
          numPages: 10,
          async getPage() {
            return {
              getViewport({ scale }) {
                return { width: 595 * scale, height: 842 * scale }
              },
              render() {
                return { promise: Promise.resolve() }
              },
            }
          },
          async destroy() {},
        }),
      }
    },
  }
}

describe('Real workspace entry integration (Scenario A: 10-page PDF page 7 marker + resume + reload)', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"></div><div id="bootFallback"></div>'
    window.localStorage.clear()
    if (!window.CSS) {
      ;(window as unknown as { CSS: { escape: (v: string) => string } }).CSS = {
        escape: (v: string) => v.replace(/([^a-zA-Z0-9_-])/g, '\\$1'),
      }
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,')
  })

  it('renders 10 logical PDF pages, adds page-7 marker & resume capsule, and restores across cold reload', async () => {
    const blobStore = createMemoryBlobStore()
    const pdfBlob = new Blob([new Uint8Array([37, 80, 68, 70])], { type: 'application/pdf' })
    await blobStore.saveBlob('blob-ten-pdf', pdfBlob)

    const initialSongs: SongDocument[] = [
      {
        schemaVersion: SCHEMA_VERSION,
        id: 'song-ten-pdf',
        title: 'juitar-r0-ten-pages',
        author: '',
        tags: ['测试'],
        tuning: 'Standard',
        capo: 0,
        defaultBpm: 90,
        favorite: false,
        imageScale: 1,
        zoomScale: 1,
        readingMode: 'continuous',
        runwayEnabled: true,
        note: '',
        coverBlobId: null,
        lastPageId: 'page-pdf-1',
        lastPdfPageNum: 7,
        lastScrollTop: 0,
        lastAnchor: { songId: 'song-ten-pdf', pageId: 'page-pdf-1', pdfPageNum: 7, relY: 0.5, relX: 0.5 },
        markers: [],
        segments: [],
        resume: null,
        createdAt: 1000,
        updatedAt: 1000,
        lastOpenedAt: 1000,
        pages: [{ id: 'page-pdf-1', type: 'pdf', name: 'juitar-r0-ten-pages.pdf', blobId: 'blob-ten-pdf', pageCount: 10 }],
      },
    ]
    window.localStorage.setItem(STORAGE_KEYS.songs, JSON.stringify(initialSongs))
    window.localStorage.setItem(STORAGE_KEYS.currentSong, 'song-ten-pdf')
    window.localStorage.setItem(STORAGE_KEYS.schemaVersion, '3')

    const root = document.querySelector<HTMLElement>('#app')!
    const ws1 = mountWorkspace({
      root,
      storage: window.localStorage,
      blobStore,
      getPdfJs: () => Promise.resolve(createFakeTenPagePdfJs()),
    })

    await ws1.renderCurrentSong()

    const pdfUnits = root.querySelectorAll('.logical-page.pdf-page-unit')
    expect(pdfUnits).toHaveLength(10)
    expect(root.querySelector('#scoreProgress')?.textContent).toBe('第 7 / 10 页')

    const marker = ws1.addMarkerAtCurrentSpot('第7页中段指法提醒：食指提前3品横按', 76)
    expect(marker).not.toBeNull()
    expect(marker!.anchor.pdfPageNum).toBe(7)
    expect(root.querySelectorAll('.page-marker-pin[data-pdf-page="7"]')).toHaveLength(1)
    expect(root.querySelector('#resumeCapsuleBar')?.hasAttribute('hidden')).toBe(false)
    expect(root.querySelector('#resumeCapsuleText')?.textContent).toContain('第 7 / 10 页')
    expect(root.querySelector('#resumeCapsuleText')?.textContent).toContain('第7页中段指法提醒')

    ws1.destroy()

    // Simulate cold reload with a brand new DOM mount reading only persisted storage & blobStore
    document.body.innerHTML = '<div id="app"></div><div id="bootFallback"></div>'
    const root2 = document.querySelector<HTMLElement>('#app')!
    const ws2 = mountWorkspace({
      root: root2,
      storage: window.localStorage,
      blobStore,
      getPdfJs: () => Promise.resolve(createFakeTenPagePdfJs()),
    })
    await ws2.renderCurrentSong()

    expect(root2.querySelectorAll('.logical-page.pdf-page-unit')).toHaveLength(10)
    expect(root2.querySelector('#scoreProgress')?.textContent).toBe('第 7 / 10 页')
    expect(root2.querySelectorAll('.page-marker-pin[data-pdf-page="7"]')).toHaveLength(1)
    expect(root2.querySelector('.marker-badge-text')?.textContent).toContain('第7页中段指法提醒')
    expect(root2.querySelector('#resumeCapsuleBar')?.hasAttribute('hidden')).toBe(false)
    expect(ws2.getState().activeAnchor?.pdfPageNum).toBe(7)
    expect(ws2.getState().activeAnchor?.relY).toBeCloseTo(0.5, 2)

    // Verify Difficulty Heatmap rail & Page-Turn Runway + Android back exits immersive first
    expect(root2.querySelectorAll('.heatmap-pip')).toHaveLength(1)
    ws2.setReadingMode('paged')
    expect(root2.querySelector('#pageTurnRunway')?.hasAttribute('hidden')).toBe(false)
    ws2.setImmersive(true)
    expect(ws2.getState().immersive).toBe(true)
    expect(window.handleAndroidBack?.()).toBe(true)
    expect(ws2.getState().immersive).toBe(false)

    ws2.destroy()
  })
})
