import { describe, expect, it } from 'vitest'
import {
  collectAllTags,
  computeDifficultyHotspots,
  filterLibrarySongs,
  parseTagsInput,
  removeSongPageSafely,
  reorderSongPages,
  sortFilesNaturally,
} from './pageOrderService'
import { buildLogicalPageIndex } from './pdfIndexService'
import { SCHEMA_VERSION, type SongDocument } from '../domain/model'

function makeMultiPageSong(): SongDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: 'song-multi',
    title: 'Autumn Fingerstyle',
    author: 'Tester',
    tags: ['指弹', '演出'],
    tuning: 'DADGAD',
    capo: 2,
    defaultBpm: 84,
    favorite: true,
    imageScale: 1,
    zoomScale: 1,
    readingMode: 'continuous',
    runwayEnabled: true,
    note: '',
    coverBlobId: null,
    lastPageId: 'p-pdf',
    lastPdfPageNum: 7,
    lastScrollTop: 0,
    lastAnchor: { songId: 'song-multi', pageId: 'p-pdf', pdfPageNum: 7, relY: 0.5, relX: 0.5 },
    markers: [
      {
        id: 'm-pdf-7',
        anchor: { songId: 'song-multi', pageId: 'p-pdf', pdfPageNum: 7, relY: 0.5, relX: 0.5 },
        label: '第 7 页',
        note: '食指提前横按',
        bpm: 72,
        practiceHits: 3,
        createdAt: 100,
        updatedAt: 100,
      },
      {
        id: 'm-img-1',
        anchor: { songId: 'song-multi', pageId: 'p-img-1', relY: 0.25, relX: 0.5 },
        label: '前奏',
        note: '泛音轻触',
        practiceHits: 1,
        createdAt: 100,
        updatedAt: 100,
      },
    ],
    segments: [],
    resume: {
      anchor: { songId: 'song-multi', pageId: 'p-pdf', pdfPageNum: 7, relY: 0.5, relX: 0.5 },
      bpm: 72,
      markerId: 'm-pdf-7',
      notePreview: '食指提前横按',
      updatedAt: 100,
    },
    createdAt: 100,
    updatedAt: 100,
    lastOpenedAt: 100,
    pages: [
      { id: 'p-img-1', type: 'image', name: 'page1.png' },
      { id: 'p-pdf', type: 'pdf', name: 'ten.pdf', pageCount: 10 },
      { id: 'p-img-2', type: 'image', name: 'page2.png' },
    ],
  }
}

describe('pageOrderService (natural sort, reorder/delete anchor stability, tags & heatmap)', () => {
  it('sorts unordered image filenames naturally (page1, page2, page3, page10)', () => {
    const input = [
      { name: 'handsfree_page10.png' },
      { name: 'handsfree_page2.png' },
      { name: 'handsfree_page1.png' },
      { name: 'handsfree_page3.jpg' },
    ]
    const sorted = sortFilesNaturally(input)
    expect(sorted.map((f) => f.name)).toEqual([
      'handsfree_page1.png',
      'handsfree_page2.png',
      'handsfree_page3.jpg',
      'handsfree_page10.png',
    ])
  })

  it('preserves PDF page-7 marker & anchor when other pages are reordered or deleted', () => {
    const song = makeMultiPageSong()
    // Move p-img-1 down after p-pdf -> p-pdf becomes index 0, p-img-1 index 1
    expect(reorderSongPages(song, 'p-img-1', 1)).toBe(true)
    expect(song.pages.map((p) => p.id)).toEqual(['p-pdf', 'p-img-1', 'p-img-2'])
    expect(song.lastAnchor).toMatchObject({ pageId: 'p-pdf', pdfPageNum: 7, relY: 0.5 })
    expect(song.markers.find((m) => m.id === 'm-pdf-7')?.anchor).toMatchObject({
      pageId: 'p-pdf',
      pdfPageNum: 7,
      relY: 0.5,
    })

    // Delete p-img-1 -> m-img-1 removed, m-pdf-7 and lastAnchor remain intact
    const removed = removeSongPageSafely(song, 'p-img-1')
    expect(removed).not.toBeNull()
    expect(removed!.removedMarkerCount).toBe(1)
    expect(song.pages.map((p) => p.id)).toEqual(['p-pdf', 'p-img-2'])
    expect(song.markers.map((m) => m.id)).toEqual(['m-pdf-7'])
    expect(song.lastAnchor).toMatchObject({ pageId: 'p-pdf', pdfPageNum: 7, relY: 0.5 })
  })

  it('remaps dangling lastAnchor cleanly when the currently anchored page is deleted', () => {
    const song = makeMultiPageSong()
    song.lastPageId = 'p-img-1'
    song.lastAnchor = { songId: song.id, pageId: 'p-img-1', relY: 0.4, relX: 0.5 }
    const removed = removeSongPageSafely(song, 'p-img-1')
    expect(removed).not.toBeNull()
    expect(song.lastPageId).toBe('p-pdf')
    expect(song.lastAnchor?.pageId).toBe('p-pdf')
  })

  it('parses tags, filters songs by query/filter/tag, and computes factual difficulty hotspots', () => {
    expect(parseTagsInput('指弹, 演出，慢练  指弹')).toEqual(['指弹', '演出', '慢练'])
    const song = makeMultiPageSong()
    const other: SongDocument = { ...makeMultiPageSong(), id: 'song-2', title: 'Blues Riff', tags: ['指弹', '布鲁斯'], favorite: false }
    expect(collectAllTags([song, other])[0]).toBe('指弹')
    expect(new Set(collectAllTags([song, other]))).toEqual(new Set(['指弹', '演出', '布鲁斯']))
    expect(filterLibrarySongs([song, other], '', 'all', '演出').map((s) => s.id)).toEqual(['song-multi'])
    expect(filterLibrarySongs([song, other], 'dadgad', 'favorite', null).map((s) => s.id)).toEqual(['song-multi'])

    const units = buildLogicalPageIndex(song.pages)
    const hotspots = computeDifficultyHotspots(song, units)
    expect(hotspots).toHaveLength(2)
    expect(hotspots[0].marker.id).toBe('m-img-1')
    expect(hotspots[1]).toMatchObject({
      marker: expect.objectContaining({ id: 'm-pdf-7' }),
      displayPageNum: 8,
      practiceHits: 3,
      intensity: 2,
    })
  })
})
