import { describe, expect, it } from 'vitest'
import * as alphaTab from '@coderline/alphatab'
import { createDefaultSong } from '../domain/model'
import {
  BUNDLED_SONGS_STORAGE_KEY,
  ORDINARY_FRIEND_SONG_ID,
  ORDINARY_FRIEND_TEX,
  seedBundledSongs,
} from './bundledSongsService'

function createMemoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear() { map.clear() },
    getItem(key: string) { return map.has(key) ? map.get(key)! : null },
    key(i: number) { return Array.from(map.keys())[i] ?? null },
    removeItem(key: string) { map.delete(key) },
    setItem(key: string, value: string) { map.set(key, String(value)) },
  }
}

describe('bundledSongsService', () => {
  it('parses bundled 普通朋友.alphatex cleanly with alphaTab', () => {
    const settings = new alphaTab.Settings()
    const importer = new alphaTab.importer.AlphaTexImporter()
    importer.initFromString(ORDINARY_FRIEND_TEX, settings)
    const score = importer.readScore()
    expect(score.title).toContain('普通朋友')
    expect(score.artist).toContain('陶喆')
    expect(score.tempo).toBe(76)
    expect(score.tracks.length).toBe(1)
    expect(score.masterBars.length).toBe(21)
  })

  it('seeds 普通朋友 on first boot and does not resurrect after user deletion', () => {
    const storage = createMemoryStorage()
    const defaultSong = createDefaultSong(1000)

    const first = seedBundledSongs([defaultSong], defaultSong.id, storage, 2000)
    expect(first.seeded).toBe(true)
    expect(first.songs).toHaveLength(2)
    expect(first.songs[0].id).toBe(ORDINARY_FRIEND_SONG_ID)
    expect(first.songs[0].capo).toBe(1)
    expect(first.songs[0].defaultBpm).toBe(76)
    expect(first.currentSongId).toBe(ORDINARY_FRIEND_SONG_ID)
    expect(storage.getItem(BUNDLED_SONGS_STORAGE_KEY)).toContain(ORDINARY_FRIEND_SONG_ID)

    // User deletes 普通朋友 -> next boot must not re-add it
    const afterDelete = first.songs.filter((s) => s.id !== ORDINARY_FRIEND_SONG_ID)
    const second = seedBundledSongs(afterDelete, defaultSong.id, storage, 3000)
    expect(second.seeded).toBe(false)
    expect(second.songs).toHaveLength(1)
    expect(second.currentSongId).toBe(defaultSong.id)
  })
})
