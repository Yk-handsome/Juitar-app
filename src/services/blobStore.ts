export interface BlobStoreAdapter {
  saveBlob(id: string, file: Blob): Promise<void>
  readBlob(id: string): Promise<Blob | null>
  deleteBlob(id: string): Promise<void>
  cleanupOrphanBlobs(referencedIds: Set<string>): Promise<void>
}

function openDb(name = 'juitar-v3'): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null)
      return
    }
    try {
      const request = indexedDB.open(name, 1)
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('files')) {
          request.result.createObjectStore('files')
        }
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

export function createIndexedDbBlobStore(): BlobStoreAdapter {
  return {
    async saveBlob(id: string, file: Blob): Promise<void> {
      const db = await openDb('juitar-v3')
      if (!db) return
      await new Promise<void>((resolve) => {
        const tx = db.transaction('files', 'readwrite')
        tx.objectStore('files').put(file, id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      })
    },

    async readBlob(id: string): Promise<Blob | null> {
      const readFrom = async (dbName: string): Promise<Blob | null> => {
        const db = await openDb(dbName)
        if (!db) return null
        return new Promise<Blob | null>((resolve) => {
          const tx = db.transaction('files', 'readonly')
          const req = tx.objectStore('files').get(id)
          req.onsuccess = () => resolve((req.result as Blob) || null)
          req.onerror = () => resolve(null)
        })
      }
      return (await readFrom('juitar-v3')) || (await readFrom('juitar-v2'))
    },

    async deleteBlob(id: string): Promise<void> {
      if (!id) return
      const db = await openDb('juitar-v3')
      if (!db) return
      await new Promise<void>((resolve) => {
        const tx = db.transaction('files', 'readwrite')
        tx.objectStore('files').delete(id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      })
    },

    async cleanupOrphanBlobs(referencedIds: Set<string>): Promise<void> {
      const db = await openDb('juitar-v3')
      if (!db) return
      await new Promise<void>((resolve) => {
        const tx = db.transaction('files', 'readwrite')
        const store = tx.objectStore('files')
        const req = store.getAllKeys()
        req.onsuccess = () => {
          for (const key of req.result) {
            if (!referencedIds.has(String(key))) store.delete(key)
          }
        }
        req.onerror = () => resolve()
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      })
    },
  }
}

export function createMemoryBlobStore(): BlobStoreAdapter {
  const map = new Map<string, Blob>()
  return {
    async saveBlob(id: string, file: Blob) {
      map.set(id, file)
    },
    async readBlob(id: string) {
      return map.get(id) ?? null
    },
    async deleteBlob(id: string) {
      map.delete(id)
    },
    async cleanupOrphanBlobs(referencedIds: Set<string>) {
      for (const key of Array.from(map.keys())) {
        if (!referencedIds.has(key)) map.delete(key)
      }
    },
  }
}
