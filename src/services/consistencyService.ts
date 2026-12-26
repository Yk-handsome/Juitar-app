import { SCHEMA_VERSION, STORAGE_KEYS, type SongDocument, type TrashEntry } from '../domain/model'
import { migrateLibraryFromStorage, rollbackMigration, type MigrationResult } from '../domain/migrations'

export function collectReferencedBlobIds(
  songs: readonly SongDocument[],
  trash: readonly TrashEntry[],
  options?: { skipSongId?: string | null; skipTrashId?: string | null },
): Set<string> {
  const referenced = new Set<string>()
  for (const song of songs) {
    if (options?.skipSongId && song.id === options.skipSongId) continue
    if (song.coverBlobId) referenced.add(song.coverBlobId)
    for (const p of song.pages) {
      if (p.blobId) referenced.add(p.blobId)
    }
  }
  for (const entry of trash) {
    if (options?.skipTrashId && entry.id === options.skipTrashId) continue
    if (entry.kind === 'song' && entry.song?.coverBlobId) referenced.add(entry.song.coverBlobId)
    const pages = entry.kind === 'page' ? [entry.page] : (entry.song?.pages || [])
    for (const p of pages) {
      if (p?.blobId) referenced.add(p.blobId)
    }
  }
  return referenced
}

export function canSafelyDeleteBlob(
  blobId: string | null | undefined,
  songs: readonly SongDocument[],
  trash: readonly TrashEntry[],
  options?: { skipSongId?: string | null; skipTrashId?: string | null },
): boolean {
  if (!blobId) return false
  return !collectReferencedBlobIds(songs, trash, options).has(blobId)
}

export interface SafePersistResult {
  ok: boolean
  quotaExceeded?: boolean
  error?: string
}

/**
 * Atomically persists songs, currentSongId, and trash to Storage.
 * On QuotaExceededError or write failure, immediately rolls back all touched keys
 * to their prior snapshot so existing user data is never corrupted.
 */
export function safePersistSnapshot(
  storage: Storage,
  songs: readonly SongDocument[],
  currentSongId: string,
  trash: readonly TrashEntry[],
): SafePersistResult {
  const prevSongs = storage.getItem(STORAGE_KEYS.songs)
  const prevCurrent = storage.getItem(STORAGE_KEYS.currentSong)
  const prevTrash = storage.getItem(STORAGE_KEYS.trash)
  const prevDataVer = storage.getItem(STORAGE_KEYS.dataVersion)
  const prevSchemaVer = storage.getItem(STORAGE_KEYS.schemaVersion)

  try {
    storage.setItem(STORAGE_KEYS.songs, JSON.stringify(songs))
    storage.setItem(STORAGE_KEYS.currentSong, currentSongId)
    storage.setItem(STORAGE_KEYS.trash, JSON.stringify(trash))
    storage.setItem(STORAGE_KEYS.dataVersion, '3')
    storage.setItem(STORAGE_KEYS.schemaVersion, String(SCHEMA_VERSION))
    return { ok: true }
  } catch (err) {
    const restoreKey = (key: string, val: string | null) => {
      try {
        if (val !== null) storage.setItem(key, val)
        else storage.removeItem(key)
      } catch { /* ignore secondary rollback error */ }
    }
    restoreKey(STORAGE_KEYS.songs, prevSongs)
    restoreKey(STORAGE_KEYS.currentSong, prevCurrent)
    restoreKey(STORAGE_KEYS.trash, prevTrash)
    restoreKey(STORAGE_KEYS.dataVersion, prevDataVer)
    restoreKey(STORAGE_KEYS.schemaVersion, prevSchemaVer)

    const isQuota =
      err instanceof Error &&
      (err.name === 'QuotaExceededError' || /quota|storage|space/i.test(err.message))
    return {
      ok: false,
      quotaExceeded: isQuota,
      error: isQuota ? '存储空间不足，已回滚本次保存' : (err instanceof Error ? err.message : '保存失败'),
    }
  }
}

export interface AtomicMigrationOutcome {
  ok: boolean
  rolledBack: boolean
  result?: MigrationResult
  error?: string
}

/**
 * Runs storage schema migration with automatic rollback on mid-flight interruption.
 */
export function runAtomicMigration(
  storage: Storage,
  options?: { now?: number; beforeCommitHook?: (res: MigrationResult) => void },
): AtomicMigrationOutcome {
  try {
    const result = migrateLibraryFromStorage(storage, options?.now)
    if (options?.beforeCommitHook) {
      options.beforeCommitHook(result)
    }
    return { ok: true, rolledBack: false, result }
  } catch (err) {
    const rolledBack = rollbackMigration(storage)
    return {
      ok: false,
      rolledBack,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

/**
 * Applies an edit pinned explicitly to targetSongId (never mutating a different song
 * after a rapid switch).
 */
export function applySongEditById(
  songs: readonly SongDocument[],
  targetSongId: string,
  updater: (song: SongDocument) => void,
): SongDocument | null {
  const target = songs.find((s) => s.id === targetSongId)
  if (!target) return null
  updater(target)
  target.updatedAt = Date.now()
  return target
}
