import { describe, expect, it } from 'vitest'
import { createDefaultSong, STORAGE_KEYS, type SongDocument, type TrashEntry } from '../domain/model'
import {
  applySongEditById,
  canSafelyDeleteBlob,
  runAtomicMigration,
  safePersistSnapshot,
} from './consistencyService'

function createMockStorage(initial: Record<string, string> = {}, failKey?: string): Storage {
  const map = new Map<string, string>(Object.entries(initial))
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(k: string) { return map.has(k) ? map.get(k)! : null },
    key(i: number) { return Array.from(map.keys())[i] ?? null },
    removeItem(k: string) { map.delete(k) },
    setItem(k: string, v: string) {
      if (failKey && k === failKey) {
        const err = new Error('QuotaExceededError')
        err.name = 'QuotaExceededError'
        throw err
      }
      map.set(k, String(v))
    },
  }
}

describe('consistencyService (Scenario D & Spec 06: cross-song isolation, shared blob protection, atomic rollback)', () => {
  it('protects shared blobs referenced by another song or trash item from accidental deletion', () => {
    const songA: SongDocument = { ...createDefaultSong(1), id: 'song-a', coverBlobId: 'shared-cover', pages: [{ id: 'pa', type: 'image', name: 'a.png', blobId: 'shared-blob' }] }
    const songB: SongDocument = { ...createDefaultSong(2), id: 'song-b', coverBlobId: 'unique-cover', pages: [{ id: 'pb', type: 'image', name: 'b.png', blobId: 'shared-blob' }] }
    const trash: TrashEntry[] = [{ id: 't1', kind: 'song', song: { ...createDefaultSong(3), id: 'song-c', coverBlobId: 'trash-cover', pages: [] }, deletedAt: Date.now() }]

    expect(canSafelyDeleteBlob('shared-blob', [songA, songB], trash, { skipSongId: 'song-a' })).toBe(false)
    expect(canSafelyDeleteBlob('unique-cover', [songA, songB], trash, { skipSongId: 'song-b' })).toBe(true)
    expect(canSafelyDeleteBlob('trash-cover', [songA, songB], trash)).toBe(false)
    expect(canSafelyDeleteBlob('trash-cover', [songA, songB], trash, { skipTrashId: 't1' })).toBe(true)
  })

  it('rolls back storage atomically on QuotaExceededError without corrupting existing library', () => {
    const existing = JSON.stringify([createDefaultSong(1)])
    const storage = createMockStorage({
      [STORAGE_KEYS.songs]: existing,
      [STORAGE_KEYS.currentSong]: 'song-default',
      [STORAGE_KEYS.trash]: '[]',
    }, STORAGE_KEYS.trash)

    const res = safePersistSnapshot(storage, [createDefaultSong(999)], 'song-new', [])
    expect(res.ok).toBe(false)
    expect(res.quotaExceeded).toBe(true)
    expect(storage.getItem(STORAGE_KEYS.songs)).toBe(existing)
    expect(storage.getItem(STORAGE_KEYS.currentSong)).toBe('song-default')
  })

  it('rolls back mid-migration interruption and succeeds idempotently on retry & repeated starts', () => {
    const legacySongs = JSON.stringify([
      { id: 's-old', title: 'Old Classic', note: 'Original Note', pages: [{ id: 'p1', type: 'pdf', name: 'a.pdf' }] },
    ])
    const storage = createMockStorage({
      [STORAGE_KEYS.songs]: legacySongs,
      [STORAGE_KEYS.currentSong]: 's-old',
      [STORAGE_KEYS.dataVersion]: '2',
    })

    // 1. Mid-flight crash triggers rollback to exact original v2 data
    const failed = runAtomicMigration(storage, {
      beforeCommitHook: () => { throw new Error('Simulated power loss mid-migration') },
    })
    expect(failed.ok).toBe(false)
    expect(failed.rolledBack).toBe(true)
    expect(storage.getItem(STORAGE_KEYS.songs)).toBe(legacySongs)
    expect(storage.getItem(STORAGE_KEYS.schemaVersion)).toBe('2')

    // 2. Retry succeeds cleanly and repeated boots are 100% idempotent
    const ok1 = runAtomicMigration(storage)
    const ok2 = runAtomicMigration(storage)
    expect(ok1.ok).toBe(true)
    expect(ok2.ok).toBe(true)
    expect(ok1.result!.songs).toHaveLength(1)
    expect(ok2.result!.songs).toHaveLength(1)
    expect(ok2.result!.songs[0].note).toBe('Original Note')
  })

  it('pins 10 alternating edits strictly to targetSongId with zero cross-song bleed', () => {
    const songA: SongDocument = { ...createDefaultSong(1), id: 'song-a', title: 'Song A', note: '', defaultBpm: 72 }
    const songB: SongDocument = { ...createDefaultSong(2), id: 'song-b', title: 'Song B', note: '', defaultBpm: 128 }
    const songs = [songA, songB]

    for (let i = 1; i <= 10; i += 1) {
      applySongEditById(songs, 'song-a', (s) => { s.note = `A-edit-${i}`; s.defaultBpm = 70 + i })
      applySongEditById(songs, 'song-b', (s) => { s.note = `B-edit-${i}`; s.defaultBpm = 120 + i })
    }
    expect(songA.note).toBe('A-edit-10')
    expect(songA.defaultBpm).toBe(80)
    expect(songB.note).toBe('B-edit-10')
    expect(songB.defaultBpm).toBe(130)
  })
})
