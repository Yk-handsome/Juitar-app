import { describe, expect, it } from 'vitest'
import { createDefaultSong, SCHEMA_VERSION, type SongDocument } from '../domain/model'
import { createMemoryBlobStore } from './blobStore'
import {
  buildSongBackupArchive,
  computeBytesSha256,
  isUnsafeZipPath,
  restoreSongFromBackupArchive,
  sanitizeFileName,
  type FflateZipAdapter,
} from './backupService'

// Lightweight deterministic JSON-packed fake ZIP adapter for unit tests (real fflate tested in CDP + Android E2E)
const fakeZipAdapter: FflateZipAdapter = {
  zipSync(files) {
    const obj: Record<string, number[]> = {}
    for (const [k, v] of Object.entries(files)) obj[k] = Array.from(v)
    return new TextEncoder().encode('FAKEZIP:' + JSON.stringify(obj))
  },
  unzipSync(data) {
    const text = new TextDecoder().decode(data)
    if (!text.startsWith('FAKEZIP:')) throw new Error('Invalid ZIP header')
    const parsed = JSON.parse(text.slice(8)) as Record<string, number[]>
    const out: Record<string, Uint8Array> = {}
    for (const [k, v] of Object.entries(parsed)) out[k] = new Uint8Array(v)
    return out
  },
}

describe('backupService (Scenario E & Spec 08: roundtrip hash integrity + all failure boundaries)', () => {
  it('exports & restores mixed song (image + PDF + AlphaTex + cover + markers + segments) with 100% SHA-256 hash match and isolated IDs', async () => {
    const sourceStore = createMemoryBlobStore()
    const imgBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 52])
    const coverBytes = new Uint8Array([255, 216, 255, 224, 9, 8, 7])
    await sourceStore.saveBlob('b-img', new Blob([imgBytes], { type: 'image/png' }))
    await sourceStore.saveBlob('b-pdf', new Blob([pdfBytes], { type: 'application/pdf' }))
    await sourceStore.saveBlob('b-cover', new Blob([coverBytes], { type: 'image/jpeg' }))

    const song: SongDocument = {
      ...createDefaultSong(1000),
      id: 'song-src',
      title: 'Comprehensive <img src=x onerror=alert(1)>',
      note: '原笔记 <script>bad()</script>',
      coverBlobId: 'b-cover',
      pages: [
        { id: 'p-img', type: 'image', name: '../../evil/page1.png', blobId: 'b-img' },
        { id: 'p-pdf', type: 'pdf', name: 'ten.pdf', blobId: 'b-pdf', pageCount: 10 },
        { id: 'p-tex', type: 'alphatex', name: 'riff.atex', text: '\\tempo 120 . 0.6.4 |' },
      ],
      markers: [
        { id: 'm1', anchor: { songId: 'song-src', pageId: 'p-pdf', pdfPageNum: 7, relY: 0.5, relX: 0.5 }, label: 'P7', note: '食指横按', practiceHits: 3, createdAt: 1, updatedAt: 1 },
      ],
      segments: [
        { id: 's1', anchor: { songId: 'song-src', pageId: 'p-tex', relY: 0.2, relX: 0.5 }, title: '主歌慢练', note: '交替拨弦', bpm: 90, speedRatio: 0.75, countInBeats: 4, loopA: 1, loopB: 2 },
      ],
      resume: { anchor: { songId: 'song-src', pageId: 'p-pdf', pdfPageNum: 7, relY: 0.5, relX: 0.5 }, bpm: 90, markerId: 'm1', notePreview: '食指横按', updatedAt: 1 },
    }

    const built = await buildSongBackupArchive(song, sourceStore, fakeZipAdapter)
    expect(built.missingPages).toEqual([])
    expect(built.coverMissing).toBe(false)
    expect(built.fileName).not.toContain('<')
    expect(Object.keys(built.fileHashes)).toHaveLength(4) // cover + img + pdf + tex

    // Restore into a completely separate isolated blob store while keeping original song intact (same-name collision!)
    const targetStore = createMemoryBlobStore()
    const restored = await restoreSongFromBackupArchive(built.zippedBytes, [song], targetStore, fakeZipAdapter)
    expect(restored.hashesMatched).toBe(true)
    expect(restored.missingPagesCount).toBe(0)
    expect(restored.song.id).not.toBe(song.id)
    expect(restored.song.title).toContain('（恢复）')
    expect(restored.song.pages).toHaveLength(3)
    expect(restored.song.pages[0].name).not.toContain('..')
    // Markers & segments remapped to new pageIds!
    expect(restored.song.markers[0].anchor.songId).toBe(restored.song.id)
    expect(restored.song.markers[0].anchor.pageId).toBe(restored.song.pages[1].id)
    expect(restored.song.markers[0].anchor.pdfPageNum).toBe(7)
    expect(restored.song.segments[0].anchor.pageId).toBe(restored.song.pages[2].id)

    // Verify restored blob bytes match exact SHA-256 of original bytes
    const restoredPdfBlob = await targetStore.readBlob(restored.song.pages[1].blobId!)
    expect(await computeBytesSha256(new Uint8Array(await restoredPdfBlob!.arrayBuffer()))).toBe(await computeBytesSha256(pdfBytes))
  })

  it('handles legacy v1 ZIP, missing-file partial recovery, corrupt ZIP, path traversal, and QuotaExceededError rollback', async () => {
    const store = createMemoryBlobStore()
    // 1. Corrupt ZIP
    await expect(restoreSongFromBackupArchive(new Uint8Array([1, 2, 3]), [], store, fakeZipAdapter))
      .rejects.toThrow(/损坏|无效/)

    // 2. Legacy v1 ZIP with 1 intact page + 1 missing page + malicious traversal entry
    const legacyZip = fakeZipAdapter.zipSync({
      'manifest.json': new TextEncoder().encode(JSON.stringify({ app: 'Juitar', schemaVersion: 1, pageCount: 2, missingPages: ['p2.png'] })),
      'song.json': new TextEncoder().encode(JSON.stringify({
        id: 'legacy-1',
        title: 'Legacy Song',
        note: 'Old note',
        pages: [
          { id: 'old-p1', type: 'image', name: 'p1.png' },
          { id: 'old-p2', type: 'image', name: 'p2.png' },
        ],
      })),
      'pages/001-p1.png': new Uint8Array([1, 2, 3]),
      '../../evil.js': new Uint8Array([9, 9, 9]),
    })
    expect(isUnsafeZipPath('../../evil.js')).toBe(true)
    expect(sanitizeFileName('../../evil<script>.png')).not.toContain('..')

    const partial = await restoreSongFromBackupArchive(legacyZip, [], store, fakeZipAdapter)
    expect(partial.song.schemaVersion).toBe(SCHEMA_VERSION)
    expect(partial.missingPagesCount).toBe(1)
    expect(partial.song.pages[0].blobId).toBeTruthy()
    expect(partial.song.pages[1].blobId).toBeNull()

    // 3. QuotaExceededError rolls back previously written blobs cleanly
    const written: string[] = []
    const deleted: string[] = []
    let writeCount = 0
    const quotaStore = {
      async saveBlob(id: string) {
        writeCount += 1
        if (writeCount === 2) {
          const err = new Error('Storage quota exceeded')
          err.name = 'QuotaExceededError'
          throw err
        }
        written.push(id)
      },
      async readBlob() { return null },
      async deleteBlob(id: string) { deleted.push(id) },
      async cleanupOrphanBlobs() {},
    }
    const twoPageZip = fakeZipAdapter.zipSync({
      'manifest.json': new TextEncoder().encode(JSON.stringify({ app: 'Juitar', schemaVersion: 3, pageCount: 2 })),
      'song.json': new TextEncoder().encode(JSON.stringify({
        id: 's-q', title: 'Quota Test', pages: [
          { id: 'p1', type: 'image', name: '1.png' },
          { id: 'p2', type: 'image', name: '2.png' },
        ],
      })),
      'pages/001-1.png': new Uint8Array([1, 2]),
      'pages/002-2.png': new Uint8Array([3, 4]),
    })
    await expect(restoreSongFromBackupArchive(twoPageZip, [], quotaStore, fakeZipAdapter))
      .rejects.toThrow(/存储空间不足/)
    expect(deleted).toEqual(written)
  })
})
