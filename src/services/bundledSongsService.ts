import ordinaryFriendTex from '../assets/scores/ordinary-friend.alphatex?raw'
import { SCHEMA_VERSION, STORAGE_KEYS, type SongDocument } from '../domain/model'

export const BUNDLED_SONGS_STORAGE_KEY = 'juitar:bundled-songs:v1'
export const ORDINARY_FRIEND_SONG_ID = 'song-bundled-ordinary-friend'
export const ORDINARY_FRIEND_PAGE_ID = 'page-bundled-ordinary-friend'

export const ORDINARY_FRIEND_TEX = ordinaryFriendTex.trim()

export function createOrdinaryFriendSong(now = Date.now()): SongDocument {
  return {
    schemaVersion: SCHEMA_VERSION,
    id: ORDINARY_FRIEND_SONG_ID,
    title: '普通朋友 (Intro + Verse 1)',
    author: '陶喆 (大老师乐谱版)',
    tags: ['指弹', '陶喆', '内置曲谱'],
    tuning: 'Standard',
    capo: 1,
    defaultBpm: 76,
    versionLabel: '大老师乐谱版 · Capo 1',
    isSample: false,
    lastWrapUp: null,
    favorite: true,
    imageScale: 1,
    zoomScale: 1,
    readingMode: 'continuous',
    runwayEnabled: true,
    note: '变调夹 1 品，76 BPM。Intro 包含 3/4、4/4、5/4 变拍与三连音，建议先用 0.75× 慢练衔接再进入 Verse 1。',
    coverBlobId: null,
    lastPageId: ORDINARY_FRIEND_PAGE_ID,
    lastPdfPageNum: undefined,
    lastScrollTop: 0,
    lastAnchor: {
      songId: ORDINARY_FRIEND_SONG_ID,
      pageId: ORDINARY_FRIEND_PAGE_ID,
      relY: 0,
      relX: 0.5,
    },
    markers: [],
    segments: [],
    resume: null,
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    pages: [
      {
        id: ORDINARY_FRIEND_PAGE_ID,
        type: 'alphatex',
        name: '普通朋友.alphatex',
        text: ORDINARY_FRIEND_TEX,
      },
    ],
  }
}

function readSeededIds(storage: Storage): string[] {
  try {
    const raw = storage.getItem(BUNDLED_SONGS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function seedBundledSongs(
  songs: SongDocument[],
  currentSongId: string,
  storage: Storage,
  now = Date.now(),
): { songs: SongDocument[]; currentSongId: string; seeded: boolean } {
  const seededIds = readSeededIds(storage)
  if (seededIds.includes(ORDINARY_FRIEND_SONG_ID)) {
    return { songs, currentSongId, seeded: false }
  }

  const alreadyExists = songs.some((song) => song.id === ORDINARY_FRIEND_SONG_ID)
  const nextSongs = alreadyExists ? songs : [createOrdinaryFriendSong(now), ...songs]
  const nextCurrentId =
    !currentSongId || currentSongId === 'song-default'
      ? ORDINARY_FRIEND_SONG_ID
      : currentSongId

  storage.setItem(BUNDLED_SONGS_STORAGE_KEY, JSON.stringify([...seededIds, ORDINARY_FRIEND_SONG_ID]))
  storage.setItem(STORAGE_KEYS.songs, JSON.stringify(nextSongs))
  storage.setItem(STORAGE_KEYS.currentSong, nextCurrentId)

  return {
    songs: nextSongs,
    currentSongId: nextCurrentId,
    seeded: !alreadyExists,
  }
}
