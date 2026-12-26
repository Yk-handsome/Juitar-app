import { describe, expect, it } from 'vitest'
import { createDefaultSong, STORAGE_KEYS, type SongDocument } from '../domain/model'
import { migrateLibraryFromStorage } from '../domain/migrations'
import {
  dismissSampleSongs,
  formatWrapUpCapsuleText,
  restoreOriginalSampleSong,
  saveSessionWrapUp,
  summarizeSongVersion,
} from './onboardingService'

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

describe('onboardingService & R6 features', () => {
  it('seeds original sample with 4-part guide, allows dismissing into pure empty library, and restores without touching user songs', () => {
    const storage = createMemoryStorage()
    const firstBoot = migrateLibraryFromStorage(storage, 1000)
    expect(firstBoot.songs).toHaveLength(1)
    expect(firstBoot.songs[0].isSample).toBe(true)
    expect(firstBoot.songs[0].sampleGuide?.goal).toContain('右手稳拍')
    expect(firstBoot.songs[0].sampleGuide?.fingering).toContain('拇指')
    expect(firstBoot.songs[0].sampleGuide?.steps).toContain('0.75×')
    expect(firstBoot.songs[0].sampleGuide?.selfCheck).toContain('节拍器')

    const afterDismiss = dismissSampleSongs(firstBoot.songs, storage)
    expect(afterDismiss).toHaveLength(0)
    expect(storage.getItem(STORAGE_KEYS.sampleDismissed)).toBe('1')
    storage.setItem(STORAGE_KEYS.songs, JSON.stringify(afterDismiss))

    // Cold reload after dismiss stays purely empty
    const secondBoot = migrateLibraryFromStorage(storage, 2000)
    expect(secondBoot.songs).toHaveLength(0)
    expect(secondBoot.currentSongId).toBe('')

    // Restore brings sample back cleanly
    const restored = restoreOriginalSampleSong(secondBoot.songs, storage, 3000)
    expect(restored.alreadyPresent).toBe(false)
    expect(restored.songs).toHaveLength(1)
    expect(restored.sampleSong.isSample).toBe(true)
  })

  it('saves honest session wrap-up card and updates resume capsule without fake mastery scores', () => {
    const song = createDefaultSong(1000)
    const wrap = saveSessionWrapUp(
      song,
      {
        anchor: { songId: song.id, pageId: 'page-default', relY: 0.42, relX: 0.5 },
        bpm: 60,
        speedRatio: 0.75,
        completedReps: 5,
        nextFocus: '明天先用 60 BPM 过第 3 小节换把',
      },
      5000,
    )
    expect(wrap.completedReps).toBe(5)
    expect(song.lastWrapUp?.nextFocus).toBe('明天先用 60 BPM 过第 3 小节换把')
    expect(song.resume?.bpm).toBe(60)
    const capsule = formatWrapUpCapsuleText(wrap)
    expect(capsule).toContain('60 BPM (75%)')
    expect(capsule).toContain('完成 5 遍')
    expect(capsule).toContain('明天先用 60 BPM')
  })

  it('distinguishes same-title song versions by format, tuning, capo, versionLabel, and page count', () => {
    const base = createDefaultSong(1000)
    const v1: SongDocument = {
      ...base,
      id: 'song-v1',
      title: '晴天',
      isSample: false,
      tuning: 'Standard',
      capo: 0,
      versionLabel: '原版独奏',
      pages: [{ id: 'p1', type: 'pdf', name: 'qingtian.pdf', pageCount: 4 }],
    }
    const v2: SongDocument = {
      ...base,
      id: 'song-v2',
      title: '晴天',
      isSample: false,
      tuning: 'Standard',
      capo: 2,
      versionLabel: '排练弹唱版',
      pages: [{ id: 'p2', type: 'alphatex', name: 'qingtian-capo2.atex', text: '\\tempo 74\n. 0.5' }],
    }
    const s1 = summarizeSongVersion(v1, [v1, v2])
    const s2 = summarizeSongVersion(v2, [v1, v2])
    expect(s1.hasDuplicateTitle).toBe(true)
    expect(s1.compactLine).toContain('原版独奏')
    expect(s1.compactLine).toContain('PDF')
    expect(s1.compactLine).toContain('无变调夹')
    expect(s1.compactLine).toContain('4 页')
    expect(s2.compactLine).toContain('排练弹唱版')
    expect(s2.compactLine).toContain('AlphaTex')
    expect(s2.compactLine).toContain('Capo 2')
    expect(s2.compactLine).toContain('1 页')
  })
})
