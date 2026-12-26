import {
  SCHEMA_VERSION,
  uid,
  type RelativeAnchor,
  type ScorePage,
  type SongDocument,
} from '../domain/model'
import { migrateLegacyZipSong } from '../domain/migrations'
import type { BlobStoreAdapter } from './blobStore'

export interface FflateZipAdapter {
  zipSync(files: Record<string, Uint8Array>, options?: { level?: number }): Uint8Array
  unzipSync(data: Uint8Array): Record<string, Uint8Array>
}

export interface BackupManifest {
  app: 'Juitar'
  schemaVersion: number
  exportedAt: string
  pageCount: number
  missingPages: string[]
  coverMissing: boolean
  fileHashes?: Record<string, string>
}

export interface BuiltBackupArchive {
  fileName: string
  zippedBytes: Uint8Array
  missingPages: string[]
  coverMissing: boolean
  fileHashes: Record<string, string>
}

export interface RestoredBackupResult {
  song: SongDocument
  missingPagesCount: number
  coverMissing: boolean
  restoredHashes: Record<string, string>
  manifestHashes: Record<string, string>
  hashesMatched: boolean
}

/**
 * Strips path-traversal segments, control chars, and unsafe slashes so untrusted
 * external filenames or ZIP entries can never escape or inject executable paths.
 */
export function sanitizeFileName(raw: unknown, fallback = 'untitled'): string {
  const cleaned = String(raw ?? '')
    .replace(/\0/g, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\\/]+/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/[<>:"|?*]/g, '_')
    .trim()
  return cleaned ? cleaned.slice(0, 120) : fallback
}

export function isUnsafeZipPath(entryPath: string): boolean {
  const normalized = entryPath.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return true
  const segments = normalized.split('/')
  return segments.some((seg) => seg === '..')
}

export async function computeBytesSha256(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const digest = await crypto.subtle.digest('SHA-256', copy)
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  }
  // Deterministic fallback hash only if WebCrypto is unavailable in constrained env
  let h1 = 0x811c9dc5
  for (let i = 0; i < bytes.length; i += 1) {
    h1 ^= bytes[i]
    h1 = Math.imul(h1, 0x01000193)
  }
  return `fnv32-${(h1 >>> 0).toString(16).padStart(8, '0')}-${bytes.length}`
}

export async function buildSongBackupArchive(
  song: SongDocument,
  blobStore: BlobStoreAdapter,
  fflate: FflateZipAdapter,
): Promise<BuiltBackupArchive> {
  const missingPages: string[] = []
  const fileHashes: Record<string, string> = {}
  const files: Record<string, Uint8Array> = {
    'song.json': new TextEncoder().encode(JSON.stringify(song, null, 2)),
    'notes.txt': new TextEncoder().encode(song.note || ''),
  }

  const cover = song.coverBlobId ? await blobStore.readBlob(song.coverBlobId) : null
  if (cover) {
    const coverPath = `cover/cover${cover.type === 'image/png' ? '.png' : '.jpg'}`
    const coverBytes = new Uint8Array(await cover.arrayBuffer())
    files[coverPath] = coverBytes
    fileHashes[coverPath] = await computeBytesSha256(coverBytes)
  }

  for (let i = 0; i < song.pages.length; i += 1) {
    const page = song.pages[i]
    const blob = page.blobId ? await blobStore.readBlob(page.blobId) : null
    const safeName = sanitizeFileName(page.name, `page-${i + 1}`)
    if (blob) {
      const zipPath = `pages/${String(i + 1).padStart(3, '0')}-${safeName}`
      const bytes = new Uint8Array(await blob.arrayBuffer())
      files[zipPath] = bytes
      fileHashes[zipPath] = await computeBytesSha256(bytes)
    } else if (page.type === 'alphatex' && page.text) {
      const zipPath = `pages/${String(i + 1).padStart(3, '0')}-${safeName}`
      const bytes = new TextEncoder().encode(page.text)
      files[zipPath] = bytes
      fileHashes[zipPath] = await computeBytesSha256(bytes)
    } else if (page.type !== 'alphatex') {
      missingPages.push(page.name || `第 ${i + 1} 页`)
    }
  }

  const coverMissing = Boolean(song.coverBlobId && !cover)
  const manifest: BackupManifest = {
    app: 'Juitar',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    pageCount: song.pages.length,
    missingPages,
    coverMissing,
    fileHashes,
  }
  files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest, null, 2))

  const zippedBytes = fflate.zipSync(files, { level: 6 })
  const fileName = `${sanitizeFileName(song.title, 'Juitar曲目')}-备份.zip`
  return { fileName, zippedBytes, missingPages, coverMissing, fileHashes }
}

function resolveUniqueRestoredTitle(baseTitle: string, existingSongs: readonly SongDocument[]): string {
  const safeBase = `${baseTitle.trim() || '未命名曲目'}（恢复）`
  let candidate = safeBase
  let suffix = 2
  while (existingSongs.some((s) => s.title === candidate)) {
    candidate = `${safeBase} ${suffix++}`
  }
  return candidate
}

function inferMimeForPage(page: ScorePage): string {
  const lower = (page.name || '').toLowerCase()
  if (page.type === 'image') return lower.endsWith('.png') ? 'image/png' : 'image/jpeg'
  if (page.type === 'pdf') return 'application/pdf'
  if (page.type === 'musicxml') return 'application/xml'
  if (page.type === 'alphatex') return 'text/x-alphatex'
  return 'application/octet-stream'
}

export async function restoreSongFromBackupArchive(
  zipBytes: Uint8Array,
  existingSongs: readonly SongDocument[],
  blobStore: BlobStoreAdapter,
  fflate: FflateZipAdapter,
): Promise<RestoredBackupResult> {
  let rawFiles: Record<string, Uint8Array>
  try {
    rawFiles = fflate.unzipSync(zipBytes)
  } catch {
    throw new Error('压缩包已损坏或不是有效的 ZIP 文件')
  }

  // Filter out any malicious path-traversal ZIP entries
  const files: Record<string, Uint8Array> = {}
  for (const [entryPath, data] of Object.entries(rawFiles)) {
    if (!isUnsafeZipPath(entryPath)) {
      files[entryPath] = data
    }
  }

  if (!files['manifest.json'] || !files['song.json']) {
    throw new Error('不是有效的 Juitar 备份文件（缺少 manifest.json 或 song.json）')
  }

  const decoder = new TextDecoder()
  let manifest: Partial<BackupManifest>
  let songData: Record<string, unknown>
  try {
    manifest = JSON.parse(decoder.decode(files['manifest.json'])) as Partial<BackupManifest>
    songData = JSON.parse(decoder.decode(files['song.json'])) as Record<string, unknown>
  } catch {
    throw new Error('备份清单 JSON 已损坏，无法解析')
  }

  if (manifest.app !== 'Juitar' || !Number.isFinite(Number(manifest.schemaVersion)) || Number(manifest.schemaVersion) > SCHEMA_VERSION) {
    throw new Error('备份版本不兼容或来源无效')
  }
  if (typeof songData.title !== 'string' || !songData.title.trim() || !Array.isArray(songData.pages)) {
    throw new Error('备份曲目结构无效')
  }
  if (manifest.pageCount != null && Number(manifest.pageCount) !== songData.pages.length) {
    throw new Error('备份谱页数量与清单不一致，文件可能已损坏')
  }

  const restoredTitle = resolveUniqueRestoredTitle(songData.title, existingSongs)
  const imported = migrateLegacyZipSong(songData, uid('song'), restoredTitle)
  const writtenBlobIds: string[] = []
  const restoredHashes: Record<string, string> = {}
  const oldToNewPageId = new Map<string, string>()
  const restoredPages: ScorePage[] = []

  try {
    const coverPath = Object.keys(files).find((name) => name.startsWith('cover/cover.'))
    if (coverPath) {
      const coverBlobId = uid('cover')
      const coverBytes = new Uint8Array(files[coverPath].byteLength)
      coverBytes.set(files[coverPath])
      restoredHashes[coverPath] = await computeBytesSha256(coverBytes)
      await blobStore.saveBlob(
        coverBlobId,
        new File([coverBytes], coverPath.endsWith('.png') ? 'cover.png' : 'cover.jpg', {
          type: coverPath.endsWith('.png') ? 'image/png' : 'image/jpeg',
        }),
      )
      writtenBlobIds.push(coverBlobId)
      imported.coverBlobId = coverBlobId
    } else {
      imported.coverBlobId = null
    }

    for (let i = 0; i < imported.pages.length; i += 1) {
      const source = imported.pages[i]
      const newPageId = uid('page')
      oldToNewPageId.set(source.id, newPageId)
      const safePageName = sanitizeFileName(source.name, `page-${i + 1}`)
      const page: ScorePage = { ...source, id: newPageId, name: safePageName }
      const prefix = `pages/${String(i + 1).padStart(3, '0')}-`
      const matchedPath = Object.keys(files).find((name) => name.startsWith(prefix))

      if (matchedPath) {
        const bytes = new Uint8Array(files[matchedPath].byteLength)
        bytes.set(files[matchedPath])
        restoredHashes[matchedPath] = await computeBytesSha256(bytes)
        const newBlobId = uid('blob')
        await blobStore.saveBlob(newBlobId, new File([bytes], safePageName, { type: inferMimeForPage(page) }))
        writtenBlobIds.push(newBlobId)
        page.blobId = newBlobId
      } else if (page.type === 'alphatex' && page.text) {
        page.blobId = null
      } else {
        page.blobId = null
      }
      restoredPages.push(page)
    }

    const remapAnchor = (anchor: RelativeAnchor | null): RelativeAnchor | null => {
      if (!anchor) return null
      return {
        ...anchor,
        songId: imported.id,
        pageId: oldToNewPageId.get(anchor.pageId) || restoredPages[0]?.id || anchor.pageId,
      }
    }

    imported.pages = restoredPages
    imported.lastPageId = imported.lastPageId
      ? (oldToNewPageId.get(imported.lastPageId) || restoredPages[0]?.id || null)
      : (restoredPages[0]?.id || null)
    imported.lastAnchor = remapAnchor(imported.lastAnchor)
    imported.markers = imported.markers.map((m) => ({ ...m, id: uid('marker'), anchor: remapAnchor(m.anchor)! }))
    imported.segments = imported.segments.map((s) => ({ ...s, id: uid('seg'), anchor: remapAnchor(s.anchor)! }))
    if (imported.resume) {
      imported.resume = {
        ...imported.resume,
        anchor: remapAnchor(imported.resume.anchor)!,
        segmentId: imported.segments[0]?.id,
        markerId: imported.markers[0]?.id,
      }
    }

    const manifestHashes = manifest.fileHashes || {}
    const hashesMatched = Object.entries(manifestHashes).every(
      ([entryPath, expectedHash]) => !restoredHashes[entryPath] || restoredHashes[entryPath] === expectedHash,
    )

    const missingPagesCount = Math.max(
      Array.isArray(manifest.missingPages) ? manifest.missingPages.length : 0,
      imported.pages.filter((p) => p.type !== 'alphatex' && !p.blobId).length,
    )
    const coverMissing = Boolean(manifest.coverMissing && !imported.coverBlobId)

    return {
      song: imported,
      missingPagesCount,
      coverMissing,
      restoredHashes,
      manifestHashes,
      hashesMatched,
    }
  } catch (error) {
    // Transactional rollback of any blobs written before failure (e.g. QuotaExceededError)
    for (const id of writtenBlobIds) {
      await blobStore.deleteBlob(id).catch(() => {})
    }
    const isQuota =
      error instanceof Error &&
      (error.name === 'QuotaExceededError' || /quota|storage|space/i.test(error.message))
    if (isQuota) {
      throw new Error('存储空间不足，已回滚本次恢复，原曲库未受影响')
    }
    throw error
  }
}
