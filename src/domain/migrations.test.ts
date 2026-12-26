import { describe, expect, it } from 'vitest'
import { SCHEMA_VERSION, STORAGE_KEYS } from './model'
import { migrateLegacyZipSong, migrateLibraryFromStorage, rollbackMigration } from './migrations'

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(key: string) { return map.has(key) ? map.get(key)! : null },
    key(index: number) { return Array.from(map.keys())[index] ?? null },
    removeItem(key: string) { map.delete(key) },
    setItem(key: string, value: string) { map.set(key, String(value)) },
  }
}

describe('schema v3 migrations & rollback', () => {
  it('migrates legacy v2 localStorage library without losing user data and writes backup', () => {
    const storage = createMemoryStorage({
      [STORAGE_KEYS.songs]: JSON.stringify([
        {
          id: 'song-old-1',
          title: 'Hotel California',
          note: '第7页横按换把',
          lastPageId: 'page-pdf-1',
          lastScrollTop: 2588,
          favorite: true,
          tuning: 'Standard',
          capo: 2,
          defaultBpm: 74,
          pages: [{ id: 'page-pdf-1', type: 'pdf', name: 'hotel.pdf', blobId: 'blob-1' }],
        },
      ]),
      [STORAGE_KEYS.currentSong]: 'song-old-1',
      [STORAGE_KEYS.dataVersion]: '2',
    })

    const res = migrateLibraryFromStorage(storage, 1700000000000)
    expect(res.migrated).toBe(true)
    expect(res.backupCreated).toBe(true)
    expect(res.songs).toHaveLength(1)
    expect(res.songs[0]).toMatchObject({
      schemaVersion: SCHEMA_VERSION,
      id: 'song-old-1',
      title: 'Hotel California',
      note: '第7页横按换把',
      favorite: true,
      capo: 2,
      defaultBpm: 74,
      markers: [],
      segments: [],
    })
    expect(storage.getItem(STORAGE_KEYS.schemaVersion)).toBe('3')
    expect(storage.getItem(STORAGE_KEYS.migrationBackupV2)).toBeTruthy()
  })

  it('is idempotent across repeated boots without duplicating songs or overwriting backup', () => {
    const storage = createMemoryStorage({
      [STORAGE_KEYS.legacyLibraryV2]: JSON.stringify([
        { id: 'abc', name: 'Autumn Leaves.pdf', kind: 'pdf', addedAt: 1000 },
      ]),
    })

    const first = migrateLibraryFromStorage(storage, 2000)
    const backupSnapshot = storage.getItem(STORAGE_KEYS.migrationBackupV2)
    const second = migrateLibraryFromStorage(storage, 3000)

    expect(first.songs).toHaveLength(1)
    expect(second.songs).toHaveLength(1)
    expect(second.migrated).toBe(false)
    expect(second.backupCreated).toBe(false)
    expect(storage.getItem(STORAGE_KEYS.migrationBackupV2)).toBe(backupSnapshot)
  })

  it('rolls back cleanly to pre-migration snapshot', () => {
    const originalSongs = JSON.stringify([
      { id: 'song-1', title: 'Original', note: 'Keep me', pages: [{ id: 'p1', type: 'image', name: '1.png' }] },
    ])
    const storage = createMemoryStorage({
      [STORAGE_KEYS.songs]: originalSongs,
      [STORAGE_KEYS.currentSong]: 'song-1',
      [STORAGE_KEYS.dataVersion]: '2',
    })

    migrateLibraryFromStorage(storage, 4000)
    expect(storage.getItem(STORAGE_KEYS.schemaVersion)).toBe('3')

    const rolledBack = rollbackMigration(storage)
    expect(rolledBack).toBe(true)
    expect(storage.getItem(STORAGE_KEYS.songs)).toBe(originalSongs)
    expect(storage.getItem(STORAGE_KEYS.schemaVersion)).toBe('2')
  })

  it('upgrades legacy schemaVersion 1 ZIP song payload and remaps songId on anchors', () => {
    const restored = migrateLegacyZipSong(
      {
        id: 'old-song',
        title: 'Old Song',
        note: 'Legacy note',
        pages: [{ id: 'p1', type: 'pdf', name: 'ten.pdf', pageCount: 10 }],
        markers: [{ id: 'm1', anchor: { songId: 'old-song', pageId: 'p1', pdfPageNum: 7, relY: 0.5, relX: 0.5 }, label: 'P7', note: '横按' }],
      },
      'song-restored-99',
      'Old Song（恢复）',
    )
    expect(restored.schemaVersion).toBe(3)
    expect(restored.id).toBe('song-restored-99')
    expect(restored.markers[0].anchor.songId).toBe('song-restored-99')
    expect(restored.markers[0].anchor.pdfPageNum).toBe(7)
  })
})
