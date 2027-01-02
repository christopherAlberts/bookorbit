import type { OfflineAudiobookRecord, OfflineListeningHistoryItem, OfflinePlaybackProgressItem } from '@bookorbit/types'
import { toCloneable } from './cloneable'

const DB_NAME = 'bookorbit-audiobook-offline'
/** v2 adds durable partial download chunk stores for byte-level resume. */
const DB_VERSION = 2

export { toCloneable } from './cloneable'

export const OFFLINE_STORE = {
  books: 'books',
  progressQueue: 'progressQueue',
  listeningHistoryQueue: 'listeningHistoryQueue',
  partialMeta: 'partialMeta',
  partialChunks: 'partialChunks',
} as const

type StoreName = (typeof OFFLINE_STORE)[keyof typeof OFFLINE_STORE]

let dbPromise: Promise<IDBDatabase> | null = null

function ensureOfflineStores(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(OFFLINE_STORE.books)) {
    const books = db.createObjectStore(OFFLINE_STORE.books, { keyPath: 'bookId' })
    books.createIndex('byUser', 'userId', { unique: false })
    books.createIndex('byUserStatus', ['userId', 'status'], { unique: false })
  }
  if (!db.objectStoreNames.contains(OFFLINE_STORE.progressQueue)) {
    const progress = db.createObjectStore(OFFLINE_STORE.progressQueue, { keyPath: 'id' })
    progress.createIndex('byUser', 'userId', { unique: false })
    progress.createIndex('byBook', 'bookId', { unique: false })
  }
  if (!db.objectStoreNames.contains(OFFLINE_STORE.listeningHistoryQueue)) {
    const history = db.createObjectStore(OFFLINE_STORE.listeningHistoryQueue, { keyPath: 'id' })
    history.createIndex('byUser', 'userId', { unique: false })
    history.createIndex('byBook', 'bookId', { unique: false })
  }
  if (!db.objectStoreNames.contains(OFFLINE_STORE.partialMeta)) {
    const meta = db.createObjectStore(OFFLINE_STORE.partialMeta, { keyPath: 'id' })
    meta.createIndex('byBook', 'bookId', { unique: false })
    meta.createIndex('byBookAsset', ['bookId', 'assetId'], { unique: true })
  }
  if (!db.objectStoreNames.contains(OFFLINE_STORE.partialChunks)) {
    const chunks = db.createObjectStore(OFFLINE_STORE.partialChunks, { keyPath: 'id' })
    chunks.createIndex('byBook', 'bookId', { unique: false })
    chunks.createIndex('byBookAsset', ['bookId', 'assetId'], { unique: false })
  }
}

export function openOfflineDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable'))
      return
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onerror = () => reject(request.error ?? new Error('Failed to open offline IndexedDB'))
    request.onsuccess = () => {
      const db = request.result
      // Another tab may request a higher version; close so the upgrade is not blocked forever.
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      resolve(db)
    }
    request.onupgradeneeded = () => {
      ensureOfflineStores(request.result)
    }
    request.onblocked = () => {
      // Keep waiting; onversionchange in other connections should close them.
    }
  })
  return dbPromise
}

/** Test helper: drop the cached promise so the next call reopens (or recreates) the DB. */
export function resetOfflineDbConnection(): void {
  dbPromise = null
}

function reqToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'))
  })
}

async function withStore<T>(storeName: StoreName, mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await openOfflineDb()
  const tx = db.transaction(storeName, mode)
  const store = tx.objectStore(storeName)
  const result = await run(store)
  await txDone(tx)
  return result
}

export async function putOfflineBook(record: OfflineAudiobookRecord): Promise<void> {
  const plain = toCloneable(record)
  await withStore(OFFLINE_STORE.books, 'readwrite', async (store) => {
    await reqToPromise(store.put(plain))
  })
}

export async function getOfflineBook(bookId: number): Promise<OfflineAudiobookRecord | undefined> {
  return withStore(OFFLINE_STORE.books, 'readonly', async (store) => {
    return (await reqToPromise(store.get(bookId))) as OfflineAudiobookRecord | undefined
  })
}

export async function deleteOfflineBook(bookId: number): Promise<void> {
  await withStore(OFFLINE_STORE.books, 'readwrite', async (store) => {
    await reqToPromise(store.delete(bookId))
  })
}

export async function listOfflineBooks(userId: number): Promise<OfflineAudiobookRecord[]> {
  return withStore(OFFLINE_STORE.books, 'readonly', async (store) => {
    const index = store.index('byUser')
    const rows = (await reqToPromise(index.getAll(userId))) as OfflineAudiobookRecord[]
    return rows.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  })
}

export async function listReadyOfflineBooks(userId: number): Promise<OfflineAudiobookRecord[]> {
  const all = await listOfflineBooks(userId)
  return all.filter((book) => book.status === 'ready')
}

export async function enqueueProgressItem(item: OfflinePlaybackProgressItem): Promise<void> {
  const plain = toCloneable(item)
  await withStore(OFFLINE_STORE.progressQueue, 'readwrite', async (store) => {
    await reqToPromise(store.put(plain))
  })
}

export async function listProgressQueue(userId: number): Promise<OfflinePlaybackProgressItem[]> {
  return withStore(OFFLINE_STORE.progressQueue, 'readonly', async (store) => {
    const index = store.index('byUser')
    const rows = (await reqToPromise(index.getAll(userId))) as OfflinePlaybackProgressItem[]
    return rows.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  })
}

export async function deleteProgressItem(id: string): Promise<void> {
  await withStore(OFFLINE_STORE.progressQueue, 'readwrite', async (store) => {
    await reqToPromise(store.delete(id))
  })
}

export async function updateProgressItem(item: OfflinePlaybackProgressItem): Promise<void> {
  const plain = toCloneable(item)
  await withStore(OFFLINE_STORE.progressQueue, 'readwrite', async (store) => {
    await reqToPromise(store.put(plain))
  })
}

export async function enqueueListeningHistoryItem(item: OfflineListeningHistoryItem): Promise<void> {
  const plain = toCloneable(item)
  await withStore(OFFLINE_STORE.listeningHistoryQueue, 'readwrite', async (store) => {
    await reqToPromise(store.put(plain))
  })
}

export async function listListeningHistoryQueue(userId: number): Promise<OfflineListeningHistoryItem[]> {
  return withStore(OFFLINE_STORE.listeningHistoryQueue, 'readonly', async (store) => {
    const index = store.index('byUser')
    const rows = (await reqToPromise(index.getAll(userId))) as OfflineListeningHistoryItem[]
    return rows.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  })
}

export async function deleteListeningHistoryItem(id: string): Promise<void> {
  await withStore(OFFLINE_STORE.listeningHistoryQueue, 'readwrite', async (store) => {
    await reqToPromise(store.delete(id))
  })
}

export async function updateListeningHistoryItem(item: OfflineListeningHistoryItem): Promise<void> {
  const plain = toCloneable(item)
  await withStore(OFFLINE_STORE.listeningHistoryQueue, 'readwrite', async (store) => {
    await reqToPromise(store.put(plain))
  })
}

/** Replace an in-flight book progress write that shares the same operationId (idempotent retry). */
export async function upsertProgressByOperationId(item: OfflinePlaybackProgressItem): Promise<void> {
  const plain = toCloneable(item)
  await withStore(OFFLINE_STORE.progressQueue, 'readwrite', async (store) => {
    const index = store.index('byBook')
    const existing = (await reqToPromise(index.getAll(plain.bookId))) as OfflinePlaybackProgressItem[]
    for (const row of existing) {
      if (row.operationId === plain.operationId) {
        await reqToPromise(store.delete(row.id))
      }
    }
    await reqToPromise(store.put(plain))
  })
}

export { reqToPromise, txDone }
