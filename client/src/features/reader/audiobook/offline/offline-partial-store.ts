/**
 * Durable mid-file offline download chunks.
 * Complete audio for playback stays in Cache Storage; this store holds only incomplete parts
 * so a screen-off / reload can resume from the last completed chunk boundary via HTTP Range.
 */
import { OFFLINE_STORE, openOfflineDb, reqToPromise, resetOfflineDbConnection, toCloneable, txDone } from './offline-db'

export const OFFLINE_PARTIAL_STORE = {
  meta: OFFLINE_STORE.partialMeta,
  chunks: OFFLINE_STORE.partialChunks,
} as const

export type OfflinePartialMeta = {
  id: string
  bookId: number
  assetId: string
  bytesReceived: number
  expectedSize: number | null
  etag: string | null
  contentType: string | null
  lastModified: string | null
  nextChunkIndex: number
  updatedAt: string
}

export type OfflinePartialChunk = {
  id: string
  bookId: number
  assetId: string
  chunkIndex: number
  byteLength: number
  blob: Blob
}

function partialMetaId(bookId: number, assetId: string): string {
  return `${bookId}:${assetId}`
}

function partialChunkId(bookId: number, assetId: string, chunkIndex: number): string {
  return `${bookId}:${assetId}:${chunkIndex}`
}

/** Test helper: drop the cached promise so the next call reopens the DB. */
export function resetOfflinePartialDbConnection(): void {
  resetOfflineDbConnection()
}

export async function getPartialMeta(bookId: number, assetId: string): Promise<OfflinePartialMeta | undefined> {
  const db = await openOfflineDb()
  const tx = db.transaction(OFFLINE_PARTIAL_STORE.meta, 'readonly')
  const row = (await reqToPromise(tx.objectStore(OFFLINE_PARTIAL_STORE.meta).get(partialMetaId(bookId, assetId)))) as OfflinePartialMeta | undefined
  await txDone(tx)
  return row
}

export async function listPartialMetaForBook(bookId: number): Promise<OfflinePartialMeta[]> {
  const db = await openOfflineDb()
  const tx = db.transaction(OFFLINE_PARTIAL_STORE.meta, 'readonly')
  const index = tx.objectStore(OFFLINE_PARTIAL_STORE.meta).index('byBook')
  const rows = (await reqToPromise(index.getAll(bookId))) as OfflinePartialMeta[]
  await txDone(tx)
  return rows
}

export async function getPartialChunk(bookId: number, assetId: string, chunkIndex: number): Promise<OfflinePartialChunk | undefined> {
  const db = await openOfflineDb()
  const tx = db.transaction(OFFLINE_PARTIAL_STORE.chunks, 'readonly')
  const row = (await reqToPromise(tx.objectStore(OFFLINE_PARTIAL_STORE.chunks).get(partialChunkId(bookId, assetId, chunkIndex)))) as
    OfflinePartialChunk | undefined
  await txDone(tx)
  return row
}

export type AppendPartialChunkInput = {
  bookId: number
  assetId: string
  blob: Blob
  expectedSize?: number | null
  etag?: string | null
  contentType?: string | null
  lastModified?: string | null
  /** Absolute file offset this blob starts at; must equal current bytesReceived. */
  expectedOffset: number
}

/**
 * Append one completed Range chunk. Rejects if expectedOffset does not match durable bytesReceived
 * (guards against concurrent writers corrupting the resume point).
 */
export async function appendPartialChunk(input: AppendPartialChunkInput): Promise<OfflinePartialMeta> {
  const { bookId, assetId, blob, expectedOffset } = input
  if (blob.size <= 0) {
    throw new Error('Cannot append an empty offline download chunk')
  }

  const db = await openOfflineDb()
  const tx = db.transaction([OFFLINE_PARTIAL_STORE.meta, OFFLINE_PARTIAL_STORE.chunks], 'readwrite')
  const metaStore = tx.objectStore(OFFLINE_PARTIAL_STORE.meta)
  const chunkStore = tx.objectStore(OFFLINE_PARTIAL_STORE.chunks)

  const id = partialMetaId(bookId, assetId)
  const existing = (await reqToPromise(metaStore.get(id))) as OfflinePartialMeta | undefined
  const bytesReceived = existing?.bytesReceived ?? 0
  if (bytesReceived !== expectedOffset) {
    throw new Error(`Partial offset mismatch for ${id}: durable=${bytesReceived} expected=${expectedOffset}`)
  }

  const chunkIndex = existing?.nextChunkIndex ?? 0
  const chunk: OfflinePartialChunk = {
    id: partialChunkId(bookId, assetId, chunkIndex),
    bookId,
    assetId,
    chunkIndex,
    byteLength: blob.size,
    blob,
  }
  await reqToPromise(chunkStore.put(chunk))

  const next: OfflinePartialMeta = {
    id,
    bookId,
    assetId,
    bytesReceived: bytesReceived + blob.size,
    expectedSize: input.expectedSize !== undefined ? input.expectedSize : (existing?.expectedSize ?? null),
    etag: input.etag !== undefined ? input.etag : (existing?.etag ?? null),
    contentType: input.contentType !== undefined ? input.contentType : (existing?.contentType ?? null),
    lastModified: input.lastModified !== undefined ? input.lastModified : (existing?.lastModified ?? null),
    nextChunkIndex: chunkIndex + 1,
    updatedAt: new Date().toISOString(),
  }
  await reqToPromise(metaStore.put(toCloneable(next)))
  await txDone(tx)
  return next
}

function deleteByIndexCursor(index: IDBIndex, query: IDBValidKey | IDBKeyRange): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = index.openCursor(query)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB cursor failed'))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve()
        return
      }
      cursor.delete()
      cursor.continue()
    }
  })
}

/** Drop durable chunks for one asset (cancel, corrupt restart, or after successful Cache commit). */
export async function clearPartialAsset(bookId: number, assetId: string): Promise<void> {
  const db = await openOfflineDb()
  const tx = db.transaction([OFFLINE_PARTIAL_STORE.meta, OFFLINE_PARTIAL_STORE.chunks], 'readwrite')
  const metaStore = tx.objectStore(OFFLINE_PARTIAL_STORE.meta)
  const chunkStore = tx.objectStore(OFFLINE_PARTIAL_STORE.chunks)
  await deleteByIndexCursor(chunkStore.index('byBookAsset'), [bookId, assetId])
  await reqToPromise(metaStore.delete(partialMetaId(bookId, assetId)))
  await txDone(tx)
}

export async function clearAllPartialsForBook(bookId: number): Promise<void> {
  const db = await openOfflineDb()
  const tx = db.transaction([OFFLINE_PARTIAL_STORE.meta, OFFLINE_PARTIAL_STORE.chunks], 'readwrite')
  const metaStore = tx.objectStore(OFFLINE_PARTIAL_STORE.meta)
  const chunkStore = tx.objectStore(OFFLINE_PARTIAL_STORE.chunks)
  await deleteByIndexCursor(metaStore.index('byBook'), bookId)
  await deleteByIndexCursor(chunkStore.index('byBook'), bookId)
  await txDone(tx)
}

/**
 * Stream durable chunks in order without loading the whole asset into memory.
 * Used to assemble a complete Cache Storage entry after the last Range chunk lands.
 */
export function streamPartialAsset(bookId: number, assetId: string, chunkCount: number): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (index >= chunkCount) {
        controller.close()
        return
      }
      const chunk = await getPartialChunk(bookId, assetId, index)
      if (!chunk) {
        controller.error(new Error(`Missing offline download chunk ${bookId}:${assetId}:${index}`))
        return
      }
      index += 1
      const buffer = new Uint8Array(await chunk.blob.arrayBuffer())
      controller.enqueue(buffer)
    },
  })
}

export async function measurePartialBytesForBook(bookId: number): Promise<{ total: number; byAsset: Record<string, number> }> {
  const metas = await listPartialMetaForBook(bookId)
  const byAsset: Record<string, number> = {}
  let total = 0
  for (const meta of metas) {
    byAsset[meta.assetId] = meta.bytesReceived
    total += meta.bytesReceived
  }
  return { total, byAsset }
}

/** Parse `bytes start-end/total` from a 206 Content-Range header. */
export function parseContentRange(header: string | null): { start: number; end: number; total: number | null } | null {
  if (!header) return null
  const match = /^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(header)
  if (!match) return null
  const start = Number(match[1])
  const end = Number(match[2])
  const totalRaw = match[3]!
  if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) return null
  const total = totalRaw === '*' ? null : Number(totalRaw)
  if (total != null && (!Number.isInteger(total) || total <= 0)) return null
  return { start, end, total }
}
