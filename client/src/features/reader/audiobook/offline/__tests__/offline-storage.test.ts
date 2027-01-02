import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import type { AudiobookManifest, BookDetail } from '@bookorbit/types'

const apiMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
const getValidTokenMock = vi.fn<() => Promise<string | null>>()
const wakeLock = vi.hoisted(() => ({
  acquireOfflineSaveWakeLock: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  releaseOfflineSaveWakeLock: vi.fn<() => void>(),
}))
const db = vi.hoisted(() => ({
  putOfflineBook: vi.fn<(record: unknown) => Promise<void>>(),
  getOfflineBook: vi.fn<(bookId: number) => Promise<unknown>>(),
  deleteOfflineBook: vi.fn<(bookId: number) => Promise<void>>(),
  listOfflineBooks: vi.fn<(userId: number) => Promise<unknown[]>>(),
  listReadyOfflineBooks: vi.fn<(userId: number) => Promise<unknown[]>>(),
}))

type PartialMeta = {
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

type PartialChunk = {
  id: string
  bookId: number
  assetId: string
  chunkIndex: number
  byteLength: number
  blob: Blob
}

const partial = vi.hoisted(() => {
  const metas = new Map<string, PartialMeta>()
  const chunks = new Map<string, PartialChunk>()

  function metaId(bookId: number, assetId: string) {
    return `${bookId}:${assetId}`
  }
  function chunkId(bookId: number, assetId: string, chunkIndex: number) {
    return `${bookId}:${assetId}:${chunkIndex}`
  }

  return {
    metas,
    chunks,
    reset() {
      metas.clear()
      chunks.clear()
    },
    getPartialMeta: vi.fn<(bookId: number, assetId: string) => Promise<PartialMeta | undefined>>(async (bookId, assetId) =>
      metas.get(metaId(bookId, assetId)),
    ),
    listPartialMetaForBook: vi.fn<(bookId: number) => Promise<PartialMeta[]>>(async (bookId) =>
      [...metas.values()].filter((row) => row.bookId === bookId),
    ),
    getPartialChunk: vi.fn<(bookId: number, assetId: string, chunkIndex: number) => Promise<PartialChunk | undefined>>(
      async (bookId, assetId, chunkIndex) => chunks.get(chunkId(bookId, assetId, chunkIndex)),
    ),
    appendPartialChunk: vi.fn<
      (input: {
        bookId: number
        assetId: string
        blob: Blob
        expectedOffset: number
        expectedSize?: number | null
        etag?: string | null
        contentType?: string | null
        lastModified?: string | null
      }) => Promise<PartialMeta>
    >(async (input) => {
      const id = metaId(input.bookId, input.assetId)
      const existing = metas.get(id)
      const bytesReceived = existing?.bytesReceived ?? 0
      if (bytesReceived !== input.expectedOffset) {
        throw new Error(`Partial offset mismatch for ${id}: durable=${bytesReceived} expected=${input.expectedOffset}`)
      }
      const chunkIndex = existing?.nextChunkIndex ?? 0
      chunks.set(chunkId(input.bookId, input.assetId, chunkIndex), {
        id: chunkId(input.bookId, input.assetId, chunkIndex),
        bookId: input.bookId,
        assetId: input.assetId,
        chunkIndex,
        byteLength: input.blob.size,
        blob: input.blob,
      })
      const next: PartialMeta = {
        id,
        bookId: input.bookId,
        assetId: input.assetId,
        bytesReceived: bytesReceived + input.blob.size,
        expectedSize: input.expectedSize !== undefined ? input.expectedSize : (existing?.expectedSize ?? null),
        etag: input.etag !== undefined ? input.etag : (existing?.etag ?? null),
        contentType: input.contentType !== undefined ? input.contentType : (existing?.contentType ?? null),
        lastModified: input.lastModified !== undefined ? input.lastModified : (existing?.lastModified ?? null),
        nextChunkIndex: chunkIndex + 1,
        updatedAt: new Date().toISOString(),
      }
      metas.set(id, next)
      return next
    }),
    clearPartialAsset: vi.fn<(bookId: number, assetId: string) => Promise<void>>(async (bookId, assetId) => {
      metas.delete(metaId(bookId, assetId))
      const chunkKeys = Array.from(chunks.keys()).filter((key) => key.startsWith(`${bookId}:${assetId}:`))
      for (const key of chunkKeys) chunks.delete(key)
    }),
    clearAllPartialsForBook: vi.fn<(bookId: number) => Promise<void>>(async (bookId) => {
      const metaKeys = Array.from(metas.entries())
        .filter(([, value]) => value.bookId === bookId)
        .map(([key]) => key)
      for (const key of metaKeys) metas.delete(key)
      const chunkKeys = Array.from(chunks.entries())
        .filter(([, value]) => value.bookId === bookId)
        .map(([key]) => key)
      for (const key of chunkKeys) chunks.delete(key)
    }),
    measurePartialBytesForBook: vi.fn<(bookId: number) => Promise<{ total: number; byAsset: Record<string, number> }>>(async (bookId) => {
      const byAsset: Record<string, number> = {}
      let total = 0
      for (const meta of metas.values()) {
        if (meta.bookId !== bookId) continue
        byAsset[meta.assetId] = meta.bytesReceived
        total += meta.bytesReceived
      }
      return { total, byAsset }
    }),
    streamPartialAsset: (bookId: number, assetId: string, chunkCount: number) => {
      let index = 0
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (index >= chunkCount) {
            controller.close()
            return
          }
          const chunk = chunks.get(chunkId(bookId, assetId, index))
          if (!chunk) {
            controller.error(new Error(`missing chunk ${index}`))
            return
          }
          index += 1
          controller.enqueue(new Uint8Array(await chunk.blob.arrayBuffer()))
        },
      })
    },
    parseContentRange: (header: string | null) => {
      if (!header) return null
      const match = /^\s*bytes\s+(\d+)-(\d+)\/(\d+|\*)\s*$/i.exec(header)
      if (!match) return null
      const start = Number(match[1])
      const end = Number(match[2])
      const totalRaw = match[3]!
      const total = totalRaw === '*' ? null : Number(totalRaw)
      return { start, end, total }
    },
  }
})

const cacheStore = vi.hoisted(() => {
  const map = new Map<string, Response>()
  return {
    map,
    put: vi.fn<(key: string, response: Response) => Promise<void>>(async (key, response) => {
      // Consume and re-wrap so later match()/blob() calls still work (Cache Storage keeps a copy).
      const headers = new Headers(response.headers)
      const blob = await new Response(response.body).blob()
      if (!headers.has('Content-Length')) headers.set('Content-Length', String(blob.size))
      map.set(key, new Response(blob, { status: 200, statusText: 'OK', headers }))
    }),
    delete: vi.fn<(key: string) => Promise<boolean>>(async (key) => map.delete(key)),
    match: vi.fn<(key: string) => Promise<Response | undefined>>(async (key) => {
      const hit = map.get(key)
      return hit ? hit.clone() : undefined
    }),
  }
})

vi.mock('@/lib/api', () => ({
  api: (url: string, init?: RequestInit) => apiMock(url, init),
  getValidToken: () => getValidTokenMock(),
  NetworkError: class NetworkError extends Error {
    browserMessage: string
    constructor(browserMessage: string) {
      super('network unavailable')
      this.name = 'NetworkError'
      this.browserMessage = browserMessage
    }
  },
}))

vi.mock('../offline-db', () => db)
vi.mock('../offline-partial-store', () => partial)
vi.mock('../offline-wake-lock', () => wakeLock)

vi.mock('@/lib/uuid', () => ({
  createUuid: () => 'uuid-1',
}))

vi.mock('@/i18n', () => ({
  i18n: {
    global: {
      t: (key: string) => {
        if (key === 'book.offline.downloadInterrupted') {
          return 'The offline download paused (for example after the screen locked or the network dropped). Progress is kept and it resumes automatically when the app is open and online again. You can also retry from Downloads.'
        }
        if (key === 'book.offline.quotaError') return 'Not enough browser storage to save this audiobook offline'
        if (key === 'book.offline.quotaErrorAssembly') {
          return 'Not enough free browser storage to finish this offline save. Assembly briefly needs about as much free space as the audiobook file itself.'
        }
        if (key === 'book.offline.saveFailed') return 'Could not save this audiobook offline'
        return key
      },
    },
  },
}))

function manifest(bookId = 42): AudiobookManifest {
  return {
    schema: 'bookorbit.audiobook-manifest',
    schemaVersion: 2,
    revision: 'rev-1',
    book: { id: bookId, title: 'Dune', authors: ['Herbert'], narrators: ['Brick'], hasCover: true },
    assets: [
      { assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 4, etag: 'e1' },
      { assetId: 'a2', fileId: 2, sequence: 1, format: 'mp3', durationMs: 1000, sizeBytes: 4, etag: 'e2' },
    ],
    chapters: [],
    totalDurationMs: 2000,
  }
}

function detail(bookId = 42): BookDetail {
  return {
    id: bookId,
    libraryId: 9,
    libraryName: 'Audio',
    status: 'active',
    folderPath: '/books/dune',
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    title: 'Dune',
    subtitle: null,
    description: null,
    isbn10: null,
    isbn13: null,
    publisher: null,
    publishedDate: null,
    publishedYear: null,
    language: null,
    pageCount: null,
    seriesName: null,
    seriesIndex: null,
    rating: null,
    personalNote: null,
    personalNoteUpdatedAt: null,
    communityRatings: [],
    coverSource: 'extracted',
    coverMedia: [],
    covers: { ebook: null, audio: null },
    coverVersion: 'v1',
    hardcoverEditionId: null,
    providerIds: {},
    authors: [{ id: 1, name: 'Herbert', sortName: null }],
    genres: [],
    tags: [],
    files: [
      { id: 1, format: 'mp3', role: 'content', sizeBytes: 4 },
      { id: 2, format: 'mp3', role: 'content', sizeBytes: 4 },
    ],
    lastWrittenAt: null,
    metadataScore: null,
    readStatus: null,
    audioMetadata: null,
    readAloudSync: { mode: 'disabled', state: 'unavailable', unavailableReason: 'no_audio_files' },
    formatPriority: [],
    comicMetadata: null,
    customMetadata: [],
    lockedFields: [],
    collections: [],
  } as unknown as BookDetail
}

function rangeResponse(bytes: Uint8Array, start: number, total: number, contentType = 'audio/mpeg'): Response {
  const end = start + bytes.byteLength - 1
  const copy = Uint8Array.from(bytes)
  return new Response(copy.buffer, {
    status: 206,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(copy.byteLength),
      'Content-Range': `bytes ${start}-${end}/${total}`,
      ETag: '"etag-serve"',
      'Accept-Ranges': 'bytes',
    },
  })
}

function mockRangeBodies(bodies: Record<string, Uint8Array>) {
  apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
    const path = String(url)
    if (path.includes('/cover')) {
      return new Response(new Uint8Array([9]), { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '1' } })
    }
    const assetMatch = /\/assets\/([^/]+)\/content/.exec(path)
    if (!assetMatch) return new Response(null, { status: 404 })
    const assetId = assetMatch[1]!
    const body = bodies[assetId]
    if (!body) return new Response(null, { status: 404 })

    const range = new Headers(init?.headers).get('Range')
    if (!range) {
      const copy = Uint8Array.from(body)
      return new Response(copy.buffer, {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(copy.byteLength), ETag: '"etag-serve"' },
      })
    }
    const match = /^bytes=(\d+)-(\d+)?$/.exec(range)
    if (!match) return new Response(null, { status: 416 })
    const start = Number(match[1])
    const end = match[2] != null ? Number(match[2]) : body.byteLength - 1
    if (start >= body.byteLength) {
      return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${body.byteLength}` } })
    }
    const slice = body.slice(start, Math.min(end + 1, body.byteLength))
    return rangeResponse(slice, start, body.byteLength)
  })
}

describe('offline-storage', () => {
  beforeEach(() => {
    apiMock.mockReset()
    getValidTokenMock.mockReset().mockResolvedValue('token')
    for (const value of Object.values(db)) value.mockReset()
    wakeLock.acquireOfflineSaveWakeLock.mockClear()
    wakeLock.releaseOfflineSaveWakeLock.mockClear()
    partial.reset()
    partial.getPartialMeta.mockClear()
    partial.appendPartialChunk.mockClear()
    partial.clearPartialAsset.mockClear()
    partial.clearAllPartialsForBook.mockClear()
    partial.appendPartialChunk.mockImplementation(async (input) => {
      const id = `${input.bookId}:${input.assetId}`
      const existing = partial.metas.get(id)
      const bytesReceived = existing?.bytesReceived ?? 0
      if (bytesReceived !== input.expectedOffset) {
        throw new Error(`Partial offset mismatch for ${id}: durable=${bytesReceived} expected=${input.expectedOffset}`)
      }
      const chunkIndex = existing?.nextChunkIndex ?? 0
      partial.chunks.set(`${input.bookId}:${input.assetId}:${chunkIndex}`, {
        id: `${input.bookId}:${input.assetId}:${chunkIndex}`,
        bookId: input.bookId,
        assetId: input.assetId,
        chunkIndex,
        byteLength: input.blob.size,
        blob: input.blob,
      })
      const next = {
        id,
        bookId: input.bookId,
        assetId: input.assetId,
        bytesReceived: bytesReceived + input.blob.size,
        expectedSize: input.expectedSize !== undefined ? input.expectedSize : (existing?.expectedSize ?? null),
        etag: input.etag !== undefined ? input.etag : (existing?.etag ?? null),
        contentType: input.contentType !== undefined ? input.contentType : (existing?.contentType ?? null),
        lastModified: input.lastModified !== undefined ? input.lastModified : (existing?.lastModified ?? null),
        nextChunkIndex: chunkIndex + 1,
        updatedAt: new Date().toISOString(),
      }
      partial.metas.set(id, next)
      return next
    })
    cacheStore.map.clear()
    cacheStore.put.mockReset()
    cacheStore.delete.mockReset()
    cacheStore.match.mockReset()
    cacheStore.put.mockImplementation(async (key, response) => {
      const headers = new Headers(response.headers)
      const blob = await new Response(response.body).blob()
      if (!headers.has('Content-Length')) headers.set('Content-Length', String(blob.size))
      cacheStore.map.set(key, new Response(blob, { status: 200, statusText: 'OK', headers }))
    })
    cacheStore.delete.mockImplementation(async (key) => cacheStore.map.delete(key))
    cacheStore.match.mockImplementation(async (key) => {
      const hit = cacheStore.map.get(key)
      return hit ? hit.clone() : undefined
    })
    vi.stubGlobal('caches', {
      open: vi.fn<() => Promise<typeof cacheStore>>(async () => cacheStore),
    })
    vi.stubGlobal('navigator', {
      onLine: true,
      storage: {
        persisted: vi.fn<() => Promise<boolean>>(async () => false),
        persist: vi.fn<() => Promise<boolean>>(async () => true),
        estimate: vi.fn<() => Promise<{ usage: number; quota: number }>>(async () => ({ usage: 0, quota: 1024 * 1024 * 1024 })),
      },
    })
    vi.resetModules()
  })

  it('saves manifest metadata and audio parts via Range chunks, then marks ready', async () => {
    mockRangeBodies({
      a1: new Uint8Array([1, 2, 3, 4]),
      a2: new Uint8Array([5, 6, 7, 8]),
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)

    const record = await saveAudiobookOffline({
      userId: 7,
      detail: detail(),
      manifest: manifest(),
      passwordProtected: false,
    })

    expect(record.status).toBe('ready')
    expect(record.progress).toBe(100)
    expect(record.bytesDownloaded).toBeGreaterThan(0)
    expect(partial.appendPartialChunk).toHaveBeenCalled()
    expect(cacheStore.put).toHaveBeenCalled()
    expect(apiMock.mock.calls.some((call) => new Headers(call[1]?.headers).get('Range')?.startsWith('bytes='))).toBe(true)
    expect(wakeLock.acquireOfflineSaveWakeLock).toHaveBeenCalled()
    expect(wakeLock.releaseOfflineSaveWakeLock).toHaveBeenCalled()
  })

  it('resumes a mid-file interrupt from the exact durable byte offset', async () => {
    const file = new Uint8Array([10, 11, 12, 13, 14, 15, 16, 17])
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline, OfflineStorageError, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)

    let servedRanges: string[] = []
    let successfulChunks = 0
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const path = String(url)
      if (!path.includes('/content')) return new Response(null, { status: 404 })
      const range = new Headers(init?.headers).get('Range') ?? ''
      servedRanges.push(range)
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      if (!match) return new Response(null, { status: 400 })
      const start = Number(match[1])
      const end = Number(match[2])
      // Allow exactly two durable chunks (4 bytes), then interrupt every further attempt.
      if (successfulChunks >= 2) {
        throw Object.assign(new Error("Failed to execute 'put' on 'Cache': Cache.put() encountered a network error"), {
          name: 'TypeError',
        })
      }
      successfulChunks += 1
      const slice = file.slice(start, end + 1)
      return rangeResponse(slice, start, file.byteLength, 'audio/mp4')
    })

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'm4b', durationMs: 1000, sizeBytes: 8, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    vi.useFakeTimers()
    await Promise.all([
      expect(
        saveAudiobookOffline({
          userId: 7,
          detail: book,
          manifest: single,
          passwordProtected: false,
        }),
      ).rejects.toBeInstanceOf(OfflineStorageError),
      vi.runAllTimersAsync(),
    ])
    vi.useRealTimers()

    expect(partial.metas.get('42:a1')?.bytesReceived).toBe(4)
    expect(servedRanges.some((range) => range.startsWith('bytes=0-'))).toBe(true)

    // Seed IndexedDB record as the interrupted download left it.
    db.getOfflineBook.mockResolvedValue({
      bookId: 42,
      userId: 7,
      libraryId: 9,
      passwordProtected: false,
      title: 'Dune',
      authors: ['Herbert'],
      narrators: ['Brick'],
      hasCover: false,
      manifest: single,
      card: { id: 42, files: [], authors: ['Herbert'], genres: [], tags: [], lockedFields: [], customMetadata: [] },
      status: 'downloading',
      downloadPhase: 'paused',
      progress: 50,
      bytesTotal: 8,
      bytesDownloaded: 4,
      partialOffsets: { a1: 4 },
      errorMessage: 'interrupted',
      savedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })

    servedRanges = []
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const path = String(url)
      if (!path.includes('/content')) return new Response(null, { status: 404 })
      const range = new Headers(init?.headers).get('Range') ?? ''
      servedRanges.push(range)
      const ifRange = new Headers(init?.headers).get('If-Range')
      expect(ifRange).toBe('"etag-serve"')
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      const start = Number(match![1])
      const end = Number(match![2])
      expect(start).toBeGreaterThanOrEqual(4)
      const slice = file.slice(start, end + 1)
      return rangeResponse(slice, start, file.byteLength, 'audio/mp4')
    })

    const resumed = await saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })
    expect(resumed.status).toBe('ready')
    expect(servedRanges[0]).toMatch(/^bytes=4-/)
    expect(servedRanges.every((range) => !range.startsWith('bytes=0-'))).toBe(true)
    expect(partial.metas.has('42:a1')).toBe(false)
    expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a1/content')).toBe(true)
  })

  it('preserves completed parts when a later part fails, and skips them on retry', async () => {
    vi.useFakeTimers()
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const path = String(url)
      if (path.includes('/assets/a1/content')) {
        const range = new Headers(init?.headers).get('Range')
        const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
        const start = Number(match?.[1] ?? 0)
        const end = Number(match?.[2] ?? 3)
        const body = new Uint8Array([1, 2, 3, 4]).slice(start, end + 1)
        return rangeResponse(body, start, 4)
      }
      if (path.includes('/assets/a2/content')) {
        throw Object.assign(new Error("Failed to execute 'put' on 'Cache': Cache.put() encountered a network error"), {
          name: 'TypeError',
        })
      }
      if (path.includes('/cover')) {
        return new Response(new Uint8Array([9]), { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
      }
      return new Response(null, { status: 404 })
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline, OfflineStorageError, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(4)

    await Promise.all([
      expect(
        saveAudiobookOffline({
          userId: 7,
          detail: detail(),
          manifest: manifest(),
          passwordProtected: false,
        }),
      ).rejects.toBeInstanceOf(OfflineStorageError),
      vi.runAllTimersAsync(),
    ])
    vi.useRealTimers()

    expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a1/content')).toBe(true)
    expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a2/content')).toBe(false)
    const failedPut = db.putOfflineBook.mock.calls.at(-1)?.[0] as {
      status: string
      bytesDownloaded: number
      progress: number
      errorMessage: string | null
      downloadPhase?: string | null
    }
    expect(failedPut.status).toBe('downloading')
    expect(failedPut.downloadPhase).toBe('paused')
    expect(failedPut.bytesDownloaded).toBe(4)
    expect(String(failedPut.errorMessage)).toMatch(/paused|interrupted|screen locked/i)

    apiMock.mockClear()
    mockRangeBodies({
      a1: new Uint8Array([1, 2, 3, 4]),
      a2: new Uint8Array([5, 6, 7, 8]),
    })
    db.getOfflineBook.mockResolvedValue({
      ...(failedPut as object),
      bookId: 42,
      userId: 7,
      libraryId: 9,
      passwordProtected: false,
      title: 'Dune',
      authors: ['Herbert'],
      narrators: ['Brick'],
      hasCover: true,
      manifest: manifest(),
      card: { id: 42, files: [], authors: ['Herbert'], genres: [], tags: [], lockedFields: [], customMetadata: [] },
      savedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })

    const record = await saveAudiobookOffline({
      userId: 7,
      detail: detail(),
      manifest: manifest(),
      passwordProtected: false,
    })
    expect(record.status).toBe('ready')
    expect(apiMock.mock.calls.some((call) => String(call[0]).includes('/assets/a1/content'))).toBe(false)
    expect(apiMock.mock.calls.some((call) => String(call[0]).includes('/assets/a2/content'))).toBe(true)
  })

  it('marks a partial download as cancelled when cancelOfflineDownload runs and clears cached and partial blobs', async () => {
    db.getOfflineBook.mockResolvedValue({
      bookId: 42,
      userId: 7,
      status: 'downloading',
      progress: 10,
      bytesDownloaded: 4,
      bytesTotal: 8,
      errorMessage: null,
      manifest: manifest(),
    })
    db.putOfflineBook.mockResolvedValue(undefined)

    const { cancelOfflineDownload } = await import('../offline-storage')
    await cancelOfflineDownload(42)

    expect(cacheStore.delete).toHaveBeenCalled()
    expect(partial.clearAllPartialsForBook).toHaveBeenCalledWith(42)
    expect(db.putOfflineBook).toHaveBeenCalledWith(
      expect.objectContaining({ bookId: 42, status: 'cancelled', errorMessage: null, progress: 0, bytesDownloaded: 0 }),
    )
  })

  it('retries transient network errors with backoff before failing', async () => {
    vi.useFakeTimers()
    let attempts = 0
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/content')) {
        attempts += 1
        if (attempts < 3) {
          throw Object.assign(new Error('Failed to fetch'), { name: 'TypeError' })
        }
        const range = new Headers(init?.headers).get('Range')
        const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
        const start = Number(match?.[1] ?? 0)
        const end = Number(match?.[2] ?? 3)
        return rangeResponse(new Uint8Array([1, 2, 3, 4]).slice(start, end + 1), start, 4)
      }
      return new Response(null, { status: 404 })
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'm4b', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(4)
    const pending = saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })
    await vi.runAllTimersAsync()
    const record = await pending
    expect(record.status).toBe('ready')
    expect(attempts).toBe(3)
    vi.useRealTimers()
  })

  it('wipes all offline artifacts on cancel even when some parts completed', async () => {
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const path = String(url)
      if (path.includes('/assets/a1/content')) {
        const range = new Headers(init?.headers).get('Range')
        const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
        const start = Number(match?.[1] ?? 0)
        const end = Number(match?.[2] ?? 3)
        return rangeResponse(new Uint8Array([1, 2, 3, 4]).slice(start, end + 1), start, 4)
      }
      if (path.includes('/assets/a2/content')) {
        const signal = init?.signal
        await new Promise<never>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
            return
          }
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
        })
      }
      return new Response(null, { status: 404 })
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockImplementation(async () => {
      const last = db.putOfflineBook.mock.calls.at(-1)?.[0]
      return last
    })

    const noCover = manifest()
    noCover.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, cancelOfflineDownload, OfflineStorageError, __setOfflineDownloadChunkSizeForTests } =
      await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(4)
    const pending = saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: noCover,
      passwordProtected: false,
    })

    await vi.waitFor(() => expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a1/content')).toBe(true))
    await cancelOfflineDownload(42)
    await expect(pending).rejects.toBeInstanceOf(OfflineStorageError)
    expect(cacheStore.map.size).toBe(0)
    expect(partial.clearAllPartialsForBook).toHaveBeenCalled()
  })

  it('does not treat another user offline copy as ready for the current user', async () => {
    db.getOfflineBook.mockResolvedValue({
      bookId: 42,
      userId: 99,
      status: 'ready',
      bytesDownloaded: 8,
      manifest: manifest(),
    })

    const { hasReadyOfflineCopy, getOfflineRecord } = await import('../offline-storage')
    await expect(hasReadyOfflineCopy(42, 7)).resolves.toBe(false)
    await expect(getOfflineRecord(42, 7)).resolves.toBeUndefined()
    await expect(hasReadyOfflineCopy(42, 99)).resolves.toBe(true)
    await expect(getOfflineRecord(42, 99)).resolves.toMatchObject({ bookId: 42, userId: 99 })
  })

  it('removes metadata and cached parts for a book', async () => {
    db.getOfflineBook.mockResolvedValue({
      bookId: 42,
      status: 'ready',
      manifest: manifest(),
      bytesDownloaded: 8,
    })
    db.deleteOfflineBook.mockResolvedValue(undefined)

    const { removeOfflineAudiobook } = await import('../offline-storage')
    await removeOfflineAudiobook(42)

    expect(db.deleteOfflineBook).toHaveBeenCalledWith(42)
    expect(cacheStore.delete).toHaveBeenCalled()
    expect(partial.clearAllPartialsForBook).toHaveBeenCalledWith(42)
  })

  it('surfaces quota errors clearly', async () => {
    apiMock.mockImplementation(async () => {
      const error = new Error('quota')
      error.name = 'QuotaExceededError'
      throw error
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline, OfflineStorageError } = await import('../offline-storage')
    await expect(
      saveAudiobookOffline({
        userId: 7,
        detail: detail(),
        manifest: manifest(),
        passwordProtected: false,
      }),
    ).rejects.toBeInstanceOf(OfflineStorageError)

    const lastPut = db.putOfflineBook.mock.calls.at(-1)?.[0] as {
      status: string
      errorMessage: string | null
      downloadPhase?: string | null
    }
    expect(lastPut.status).toBe('error')
    expect(lastPut.downloadPhase).toBe('failed')
    expect(String(lastPut.errorMessage)).toMatch(/storage/i)
    expect(wakeLock.releaseOfflineSaveWakeLock).toHaveBeenCalled()
  })

  it('classifies Cache.put network errors as interrupted with a friendly message', async () => {
    const { classifyOfflineDownloadError, isTransientDownloadError } = await import('../offline-storage')
    const error = new Error("Failed to execute 'put' on 'Cache': Cache.put() encountered a network error")
    expect(isTransientDownloadError(error)).toBe(true)
    const classified = classifyOfflineDownloadError(error)
    expect(classified.code).toBe('interrupted')
    expect(classified.message).toMatch(/paused|interrupted/i)
    expect(classified.message).not.toMatch(/Cache\.put/)
  })

  it('strips Content-Encoding and other unsafe headers when building cache responses', async () => {
    const { buildCacheResponseHeaders } = await import('../offline-storage')
    const source = new Headers({
      'Content-Type': 'audio/mp4',
      'Content-Encoding': 'gzip',
      'Transfer-Encoding': 'chunked',
      Connection: 'keep-alive',
      ETag: '"abc"',
      'Content-Length': '999',
    })
    const headers = buildCacheResponseHeaders(source, 4)
    expect(headers.get('Content-Type')).toBe('audio/mp4')
    expect(headers.get('ETag')).toBe('"abc"')
    expect(headers.get('Content-Length')).toBe('4')
    expect(headers.get('Accept-Ranges')).toBe('bytes')
    expect(headers.get('Content-Encoding')).toBeNull()
    expect(headers.get('Transfer-Encoding')).toBeNull()
    expect(headers.get('Connection')).toBeNull()
  })

  it('summarizes per-device offline storage used', async () => {
    db.listOfflineBooks.mockResolvedValue([
      { bookId: 1, status: 'ready', bytesDownloaded: 100 },
      { bookId: 2, status: 'downloading', bytesDownloaded: 40 },
      { bookId: 3, status: 'error', bytesDownloaded: 10 },
    ])
    const { getOfflineStorageSummary } = await import('../offline-storage')
    await expect(getOfflineStorageSummary(7)).resolves.toEqual({ bookCount: 1, bytesUsed: 150 })
  })

  it('emits live byte progress while Range chunks download', async () => {
    db.putOfflineBook.mockImplementation(async (record) => {
      expect(() => structuredClone(record)).not.toThrow()
    })
    db.getOfflineBook.mockResolvedValue(undefined)

    const file = new Uint8Array([1, 2, 3, 4, 5, 6])
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      const range = new Headers(init?.headers).get('Range') ?? ''
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      const start = Number(match?.[1] ?? 0)
      const end = Number(match?.[2] ?? file.byteLength - 1)
      return rangeResponse(file.slice(start, end + 1), start, file.byteLength)
    })

    const { saveAudiobookOffline, onOfflineDownloadProgress, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)
    const seen: Array<{ progress: number; bytesDownloaded: number; bytesTotal: number }> = []
    const stop = onOfflineDownloadProgress((update) => {
      if (update.status === 'downloading') {
        seen.push({
          progress: update.progress,
          bytesDownloaded: update.bytesDownloaded,
          bytesTotal: update.bytesTotal,
        })
      }
    })

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'm4b', durationMs: 1000, sizeBytes: 6, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const record = await saveAudiobookOffline({
      userId: 7,
      detail: reactive(book) as BookDetail,
      manifest: single,
      passwordProtected: false,
    })
    stop()

    expect(record.status).toBe('ready')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.some((entry) => entry.bytesDownloaded > 0)).toBe(true)
    expect(seen.some((entry) => entry.bytesDownloaded === 2 || entry.bytesDownloaded === 4 || entry.progress < 100)).toBe(true)
    expect(Math.max(...seen.map((entry) => entry.bytesDownloaded))).toBe(6)
  })

  it('auto-resumes incomplete downloads when the page becomes visible again', async () => {
    const listeners = new Map<string, Set<() => void>>()
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: (type: string, handler: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(handler)
      },
      removeEventListener: (type: string, handler: () => void) => {
        listeners.get(type)?.delete(handler)
      },
    })
    vi.stubGlobal('window', {
      addEventListener: (type: string, handler: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(handler)
      },
      removeEventListener: (type: string, handler: () => void) => {
        listeners.get(type)?.delete(handler)
      },
    })

    const single = manifest(55)
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'm4b', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
    single.book.hasCover = false
    db.listOfflineBooks.mockResolvedValue([
      {
        bookId: 55,
        userId: 7,
        libraryId: 9,
        passwordProtected: false,
        title: 'Dune',
        authors: ['Herbert'],
        narrators: [],
        hasCover: false,
        manifest: single,
        card: {
          id: 55,
          libraryId: 9,
          status: 'active',
          title: 'Dune',
          authors: ['Herbert'],
          files: [{ id: 1, format: 'm4b', role: 'content', sizeBytes: 4 }],
          genres: [],
          tags: [],
          lockedFields: [],
          customMetadata: [],
        },
        status: 'downloading',
        downloadPhase: 'paused',
        progress: 50,
        bytesTotal: 4,
        bytesDownloaded: 2,
        partialOffsets: { a1: 2 },
        errorMessage: 'paused',
        savedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ])
    db.getOfflineBook.mockImplementation(async (bookId: number) => {
      if (bookId !== 55) return undefined
      return db.listOfflineBooks.mock.calls.length
        ? {
            ...(db.listOfflineBooks.mock.results[0]?.value as unknown as object[] | undefined)?.[0],
          }
        : undefined
    })
    // Simpler: always return the paused record until ready overwrite.
    let current: Record<string, unknown> | undefined
    db.listOfflineBooks.mockResolvedValue([
      {
        bookId: 55,
        userId: 7,
        libraryId: 9,
        passwordProtected: false,
        title: 'Dune',
        authors: ['Herbert'],
        narrators: [],
        hasCover: false,
        manifest: single,
        card: {
          id: 55,
          libraryId: 9,
          status: 'active',
          title: 'Dune',
          authors: ['Herbert'],
          files: [{ id: 1, format: 'm4b', role: 'content', sizeBytes: 4 }],
          genres: [],
          tags: [],
          lockedFields: [],
          customMetadata: [],
        },
        status: 'downloading',
        downloadPhase: 'paused',
        progress: 50,
        bytesTotal: 4,
        bytesDownloaded: 2,
        partialOffsets: { a1: 2 },
        errorMessage: 'paused',
        savedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ])
    db.getOfflineBook.mockImplementation(async () => current ?? db.listOfflineBooks.mock.results.at(-1))
    db.putOfflineBook.mockImplementation(async (record) => {
      current = record as Record<string, unknown>
    })
    db.getOfflineBook.mockImplementation(
      async () =>
        current ?? {
          bookId: 55,
          userId: 7,
          libraryId: 9,
          passwordProtected: false,
          title: 'Dune',
          authors: ['Herbert'],
          narrators: [],
          hasCover: false,
          manifest: single,
          card: {
            id: 55,
            libraryId: 9,
            status: 'active',
            title: 'Dune',
            authors: ['Herbert'],
            files: [{ id: 1, format: 'm4b', role: 'content', sizeBytes: 4 }],
            genres: [],
            tags: [],
            lockedFields: [],
            customMetadata: [],
          },
          status: 'downloading',
          downloadPhase: 'paused',
          progress: 50,
          bytesTotal: 4,
          bytesDownloaded: 2,
          partialOffsets: { a1: 2 },
          errorMessage: 'paused',
          savedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
    )

    // Seed durable offset at 2 bytes.
    await partial.appendPartialChunk({
      bookId: 55,
      assetId: 'a1',
      expectedOffset: 0,
      blob: new Blob([new Uint8Array([1, 2])]),
      expectedSize: 4,
      etag: '"etag-serve"',
      contentType: 'audio/mp4',
    })

    const ranges: string[] = []
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      const range = new Headers(init?.headers).get('Range') ?? ''
      ranges.push(range)
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      const start = Number(match?.[1] ?? 0)
      const end = Number(match?.[2] ?? 3)
      const file = new Uint8Array([1, 2, 3, 4])
      return rangeResponse(file.slice(start, end + 1), start, 4, 'audio/mp4')
    })

    const { bindOfflineDownloadAutoResume, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)
    const stop = bindOfflineDownloadAutoResume(() => 7)
    await vi.waitFor(() => expect(ranges.some((range) => range.startsWith('bytes=2-'))).toBe(true))
    await vi.waitFor(() => expect(current?.status).toBe('ready'))
    stop()
  })

  it('releases the wake lock when save fails', async () => {
    apiMock.mockImplementation(async () => {
      throw new Error('network down')
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline, OfflineStorageError } = await import('../offline-storage')
    await expect(
      saveAudiobookOffline({
        userId: 7,
        detail: detail(),
        manifest: manifest(),
        passwordProtected: false,
      }),
    ).rejects.toBeInstanceOf(OfflineStorageError)

    expect(wakeLock.acquireOfflineSaveWakeLock).toHaveBeenCalled()
    expect(wakeLock.releaseOfflineSaveWakeLock).toHaveBeenCalled()
  })

  it('cancel during an active download awaits the run and prevents stale downloading checkpoints', async () => {
    const secondChunk = { release: undefined as undefined | (() => void) }
    const secondChunkGate = new Promise<void>((resolve) => {
      secondChunk.release = resolve
    })
    const file = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
    let rangeCalls = 0
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      rangeCalls += 1
      const range = new Headers(init?.headers).get('Range') ?? ''
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      const start = Number(match?.[1] ?? 0)
      const end = Number(match?.[2] ?? start + 1)
      if (rangeCalls >= 2) {
        await Promise.race([
          secondChunkGate,
          new Promise<never>((_resolve, reject) => {
            const signal = init?.signal
            if (signal?.aborted) {
              reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
              return
            }
            signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
          }),
        ])
      }
      return rangeResponse(file.slice(start, end + 1), start, file.byteLength)
    })

    let current: Record<string, unknown> | undefined
    db.putOfflineBook.mockImplementation(async (record) => {
      current = { ...(record as object) }
    })
    db.getOfflineBook.mockImplementation(async () => current)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'm4b', durationMs: 1000, sizeBytes: 8, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, cancelOfflineDownload, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)
    const pending = saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })

    await vi.waitFor(() => expect(partial.metas.get('42:a1')?.bytesReceived).toBe(2))
    await cancelOfflineDownload(42)
    secondChunk.release?.()
    await expect(pending).rejects.toMatchObject({ code: 'cancelled' })
    expect(current?.status).toBe('cancelled')
    expect(current?.downloadPhase).toBeNull()
    const lastPut = db.putOfflineBook.mock.calls.at(-1)?.[0] as { status: string } | undefined
    expect(lastPut?.status).toBe('cancelled')
    expect(cacheStore.map.size).toBe(0)
    expect(partial.metas.has('42:a1')).toBe(false)
  })

  it('remove during assembly deletes the book and rejects stale cache commits', async () => {
    const file = new Uint8Array([1, 2, 3, 4])
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      const range = new Headers(init?.headers).get('Range') ?? ''
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      const start = Number(match?.[1] ?? 0)
      const end = Number(match?.[2] ?? 3)
      return rangeResponse(file.slice(start, end + 1), start, file.byteLength)
    })

    let current: Record<string, unknown> | undefined
    db.putOfflineBook.mockImplementation(async (record) => {
      current = { ...(record as object) }
    })
    db.getOfflineBook.mockImplementation(async () => current)
    db.deleteOfflineBook.mockImplementation(async () => {
      current = undefined
    })

    const assembly = {
      releasePut: undefined as undefined | (() => void),
      putStarted: undefined as undefined | (() => void),
    }
    const putStartedGate = new Promise<void>((resolve) => {
      assembly.putStarted = resolve
    })
    const putGate = new Promise<void>((resolve) => {
      assembly.releasePut = resolve
    })
    cacheStore.put.mockImplementation(async (key, response) => {
      assembly.putStarted?.()
      await putGate
      const headers = new Headers(response.headers)
      const blob = await new Response(response.body).blob()
      if (!headers.has('Content-Length')) headers.set('Content-Length', String(blob.size))
      cacheStore.map.set(key, new Response(blob, { status: 200, statusText: 'OK', headers }))
    })

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'm4b', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, removeOfflineAudiobook, OfflineStorageError, __setOfflineDownloadChunkSizeForTests } =
      await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(4)
    const pending = saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })

    await putStartedGate
    // remove sets externalAction synchronously, then awaits run.done; release assembly so the stale run can exit.
    const removePromise = removeOfflineAudiobook(42)
    assembly.releasePut?.()
    await expect(pending).rejects.toBeInstanceOf(OfflineStorageError)
    await removePromise
    expect(current).toBeUndefined()
    expect(db.deleteOfflineBook).toHaveBeenCalledWith(42)
    expect(cacheStore.map.size).toBe(0)
  })

  it('retry after cancel starts a fresh generation that can complete', async () => {
    let cancelOnce = true
    const file = new Uint8Array([9, 8, 7, 6])
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      if (cancelOnce) {
        const signal = init?.signal
        await new Promise<never>((_resolve, reject) => {
          if (signal?.aborted) {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
            return
          }
          signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), {
            once: true,
          })
        })
      }
      const range = new Headers(init?.headers).get('Range') ?? ''
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      const start = Number(match?.[1] ?? 0)
      const end = Number(match?.[2] ?? 3)
      return rangeResponse(file.slice(start, end + 1), start, file.byteLength)
    })

    let current: Record<string, unknown> | undefined
    db.putOfflineBook.mockImplementation(async (record) => {
      current = { ...(record as object) }
    })
    db.getOfflineBook.mockImplementation(async () => current)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'm4b', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, cancelOfflineDownload, OfflineStorageError, __setOfflineDownloadChunkSizeForTests } =
      await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(4)

    const first = saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })
    await vi.waitFor(() => expect(apiMock).toHaveBeenCalled())
    await cancelOfflineDownload(42)
    await expect(first).rejects.toBeInstanceOf(OfflineStorageError)
    expect(current?.status).toBe('cancelled')

    cancelOnce = false
    const second = await saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })
    expect(second.status).toBe('ready')
    expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a1/content')).toBe(true)
  })

  it('falls back to a full 200 body when the server ignores Range', async () => {
    const file = new Uint8Array([1, 2, 3, 4])
    apiMock.mockImplementation(async (url: string) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      const copy = Uint8Array.from(file)
      return new Response(copy.buffer, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': String(copy.byteLength),
          ETag: '"full"',
        },
      })
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)
    const record = await saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })
    expect(record.status).toBe('ready')
    expect(partial.appendPartialChunk).toHaveBeenCalled()
    expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a1/content')).toBe(true)
  })

  it('treats an If-Range mismatch 200 as a full restart and still completes', async () => {
    const file = new Uint8Array([1, 2, 3, 4, 5, 6])
    await partial.appendPartialChunk({
      bookId: 42,
      assetId: 'a1',
      expectedOffset: 0,
      blob: new Blob([new Uint8Array([1, 2])]),
      expectedSize: 6,
      etag: '"old-etag"',
      contentType: 'audio/mpeg',
    })

    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      const ifRange = new Headers(init?.headers).get('If-Range')
      expect(ifRange).toBe('"old-etag"')
      // Server validates If-Range against a new validator and returns the full entity.
      const copy = Uint8Array.from(file)
      return new Response(copy.buffer, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': String(copy.byteLength),
          ETag: '"new-etag"',
        },
      })
    })

    let current: Record<string, unknown> | undefined = {
      bookId: 42,
      userId: 7,
      libraryId: 9,
      passwordProtected: false,
      title: 'Dune',
      authors: ['Herbert'],
      narrators: [],
      hasCover: false,
      manifest: {
        ...manifest(),
        assets: [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 6, etag: 'e1' }],
        book: { id: 42, title: 'Dune', authors: ['Herbert'], narrators: [], hasCover: false },
      },
      card: { id: 42, files: [], authors: ['Herbert'], genres: [], tags: [], lockedFields: [], customMetadata: [] },
      status: 'downloading',
      downloadPhase: 'paused',
      progress: 33,
      bytesTotal: 6,
      bytesDownloaded: 2,
      partialOffsets: { a1: 2 },
      errorMessage: null,
      savedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    db.putOfflineBook.mockImplementation(async (record) => {
      current = { ...(record as object) }
    })
    db.getOfflineBook.mockImplementation(async () => current)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 6, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)
    const record = await saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })
    expect(record.status).toBe('ready')
    expect(partial.clearPartialAsset).toHaveBeenCalled()
    expect(cacheStore.map.get('/api/v1/audiobooks/42/assets/a1/content')).toBeTruthy()
  })

  it('caps restarts after repeated HTTP 416 responses', async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */4' } })
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, OfflineStorageError, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)
    await expect(
      saveAudiobookOffline({
        userId: 7,
        detail: book,
        manifest: single,
        passwordProtected: false,
      }),
    ).rejects.toBeInstanceOf(OfflineStorageError)
    // Initial attempt + capped restarts (MAX_RANGE_RESTARTS = 3) => at most 4 range GETs.
    expect(apiMock.mock.calls.filter((call) => String(call[0]).includes('/content')).length).toBeLessThanOrEqual(4)
  })

  it('rejects a truncated 200 whose body is shorter than Content-Length', async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      const copy = new Uint8Array([1, 2])
      return new Response(copy.buffer, {
        status: 200,
        headers: {
          'Content-Type': 'audio/mpeg',
          'Content-Length': '8',
          ETag: '"trunc"',
        },
      })
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 8, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, OfflineStorageError, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)
    await expect(
      saveAudiobookOffline({
        userId: 7,
        detail: book,
        manifest: single,
        passwordProtected: false,
      }),
    ).rejects.toBeInstanceOf(OfflineStorageError)
    expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a1/content')).toBe(false)
  })

  it('rejects assembled files whose durable byte total does not match the expected size', async () => {
    const file = new Uint8Array([1, 2, 3, 4])
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      const range = new Headers(init?.headers).get('Range') ?? ''
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      const start = Number(match?.[1] ?? 0)
      const end = Number(match?.[2] ?? 3)
      return rangeResponse(file.slice(start, end + 1), start, file.byteLength)
    })
    // Corrupt the durable total right before commit by lying about expectedSize on the last append.
    const originalAppend = partial.appendPartialChunk.getMockImplementation()!
    partial.appendPartialChunk.mockImplementation(async (input) => {
      const meta = await originalAppend(input)
      if (meta.bytesReceived >= 4) {
        meta.expectedSize = 99
        partial.metas.set(`${input.bookId}:${input.assetId}`, meta)
      }
      return meta
    })
    db.putOfflineBook.mockResolvedValue(undefined)
    db.getOfflineBook.mockResolvedValue(undefined)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, OfflineStorageError, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(4)
    await expect(
      saveAudiobookOffline({
        userId: 7,
        detail: book,
        manifest: single,
        passwordProtected: false,
      }),
    ).rejects.toBeInstanceOf(OfflineStorageError)
    expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a1/content')).toBe(false)
  })

  it('queues a third download while two are active', async () => {
    const blockers: Array<() => void> = []
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      await new Promise<void>((resolve, reject) => {
        blockers.push(resolve)
        const signal = init?.signal
        if (signal?.aborted) {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          return
        }
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      })
      return rangeResponse(new Uint8Array([1, 2, 3, 4]), 0, 4)
    })

    const records = new Map<number, Record<string, unknown>>()
    db.putOfflineBook.mockImplementation(async (record) => {
      const row = record as { bookId: number }
      records.set(row.bookId, { ...(record as object) })
    })
    db.getOfflineBook.mockImplementation(async (bookId: number) => records.get(bookId))

    const { saveAudiobookOffline, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(4)

    const makeBook = (id: number) => {
      const single = manifest(id)
      single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
      single.book.hasCover = false
      const book = detail(id)
      book.coverSource = null
      return { single, book }
    }

    const one = makeBook(101)
    const two = makeBook(102)
    const three = makeBook(103)
    const p1 = saveAudiobookOffline({ userId: 7, detail: one.book, manifest: one.single, passwordProtected: false })
    const p2 = saveAudiobookOffline({ userId: 7, detail: two.book, manifest: two.single, passwordProtected: false })
    const p3 = saveAudiobookOffline({ userId: 7, detail: three.book, manifest: three.single, passwordProtected: false })

    await vi.waitFor(() => expect(records.get(103)?.downloadPhase).toBe('queued'))
    expect(blockers.length).toBe(2)

    // Unblock active downloads; the queued book should start and finish.
    const releaseAll = () => {
      while (blockers.length > 0) {
        const release = blockers.shift()
        release?.()
      }
    }
    releaseAll()
    await vi.waitFor(() => expect(blockers.length).toBeGreaterThan(0))
    releaseAll()
    await Promise.all([p1, p2, p3])
    expect(records.get(103)?.status).toBe('ready')
  })

  it('does not auto-resume terminal error or quota failures on visibility changes', async () => {
    const listeners = new Map<string, Set<() => void>>()
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: (type: string, handler: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(handler)
      },
      removeEventListener: (type: string, handler: () => void) => {
        listeners.get(type)?.delete(handler)
      },
    })
    vi.stubGlobal('window', {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })

    db.listOfflineBooks.mockResolvedValue([
      {
        bookId: 77,
        userId: 7,
        status: 'error',
        downloadPhase: 'failed',
        passwordProtected: false,
        errorMessage: 'quota',
        manifest: manifest(77),
        card: { id: 77, files: [], authors: [], genres: [], tags: [], lockedFields: [], customMetadata: [] },
        title: 'X',
        authors: [],
        narrators: [],
        hasCover: false,
        libraryId: 1,
        progress: 0,
        bytesTotal: 4,
        bytesDownloaded: 0,
        partialOffsets: {},
        savedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ])
    db.getOfflineBook.mockResolvedValue(undefined)

    const { bindOfflineDownloadAutoResume } = await import('../offline-storage')
    const stop = bindOfflineDownloadAutoResume(() => 7)
    for (const handler of listeners.get('visibilitychange') ?? []) handler()
    await Promise.resolve()
    expect(apiMock).not.toHaveBeenCalled()
    stop()
  })

  it('classifies quota failures by DOMException name/code, not English text', async () => {
    const { classifyOfflineDownloadError } = await import('../offline-storage')
    const byName = Object.assign(new Error('Speicher voll'), { name: 'QuotaExceededError' })
    expect(classifyOfflineDownloadError(byName).code).toBe('quota')
    const byCode = Object.assign(new Error('anything'), { name: 'Error', code: 22 })
    expect(classifyOfflineDownloadError(byCode).code).toBe('quota')
    const byMessageOnly = new Error('Not enough browser storage to save this audiobook offline')
    expect(classifyOfflineDownloadError(byMessageOnly).code).toBe('unknown')
  })

  it('resumes an orphaned downloading row (page kill/reload) from the saved byte offset on visibility', async () => {
    const listeners = new Map<string, Set<() => void>>()
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: (type: string, handler: () => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(handler)
      },
      removeEventListener: (type: string, handler: () => void) => {
        listeners.get(type)?.delete(handler)
      },
    })
    vi.stubGlobal('window', {
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    })

    const single = manifest(66)
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'm4b', durationMs: 1000, sizeBytes: 8, etag: 'e1' }]
    single.book.hasCover = false
    const orphaned = {
      bookId: 66,
      userId: 7,
      libraryId: 9,
      passwordProtected: false,
      title: 'Dune',
      authors: ['Herbert'],
      narrators: [],
      hasCover: false,
      manifest: single,
      card: {
        id: 66,
        libraryId: 9,
        status: 'active',
        title: 'Dune',
        authors: ['Herbert'],
        files: [{ id: 1, format: 'm4b', role: 'content', sizeBytes: 8 }],
        genres: [],
        tags: [],
        lockedFields: [],
        customMetadata: [],
      },
      status: 'downloading' as const,
      // Still says downloading: the tab was killed mid-run with no live controller.
      downloadPhase: 'downloading' as const,
      progress: 50,
      bytesTotal: 8,
      bytesDownloaded: 4,
      partialOffsets: { a1: 4 },
      errorMessage: null,
      savedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }

    let current: Record<string, unknown> = { ...orphaned }
    const phases: Array<string | null | undefined> = []
    db.listOfflineBooks.mockResolvedValue([orphaned])
    db.putOfflineBook.mockImplementation(async (record) => {
      current = { ...(record as object) }
      phases.push((record as { downloadPhase?: string | null }).downloadPhase)
    })
    db.getOfflineBook.mockImplementation(async () => current)

    await partial.appendPartialChunk({
      bookId: 66,
      assetId: 'a1',
      expectedOffset: 0,
      blob: new Blob([new Uint8Array([1, 2])]),
      expectedSize: 8,
      etag: '"etag-serve"',
      contentType: 'audio/mp4',
    })
    await partial.appendPartialChunk({
      bookId: 66,
      assetId: 'a1',
      expectedOffset: 2,
      blob: new Blob([new Uint8Array([3, 4])]),
      expectedSize: 8,
      etag: '"etag-serve"',
      contentType: 'audio/mp4',
    })

    const ranges: string[] = []
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      const range = new Headers(init?.headers).get('Range') ?? ''
      ranges.push(range)
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      const start = Number(match?.[1] ?? 0)
      const end = Number(match?.[2] ?? 7)
      const file = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])
      return rangeResponse(file.slice(start, end + 1), start, 8, 'audio/mp4')
    })

    const { bindOfflineDownloadAutoResume, onOfflineDownloadProgress, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)
    const seenPhases: Array<string | null | undefined> = []
    const stopProgress = onOfflineDownloadProgress((update) => {
      seenPhases.push(update.downloadPhase)
    })
    const stop = bindOfflineDownloadAutoResume(() => 7)

    for (const handler of listeners.get('visibilitychange') ?? []) handler()
    await vi.waitFor(() => expect(ranges.some((range) => range.startsWith('bytes=4-'))).toBe(true))
    await vi.waitFor(() => expect(current.status).toBe('ready'))
    expect(ranges.every((range) => !range.startsWith('bytes=0-'))).toBe(true)
    expect(phases.includes('paused') || seenPhases.includes('paused')).toBe(true)
    stopProgress()
    stop()
  })

  it('cancels a queued download before it starts and leaves it cancelled', async () => {
    const blockers: Array<() => void> = []
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      await new Promise<void>((resolve, reject) => {
        blockers.push(resolve)
        const signal = init?.signal
        if (signal?.aborted) {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          return
        }
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true })
      })
      return rangeResponse(new Uint8Array([1, 2, 3, 4]), 0, 4)
    })

    const records = new Map<number, Record<string, unknown>>()
    db.putOfflineBook.mockImplementation(async (record) => {
      const row = record as { bookId: number }
      records.set(row.bookId, { ...(record as object) })
    })
    db.getOfflineBook.mockImplementation(async (bookId: number) => records.get(bookId))

    const { saveAudiobookOffline, cancelOfflineDownload, OfflineStorageError, __setOfflineDownloadChunkSizeForTests } =
      await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(4)

    const makeBook = (id: number) => {
      const single = manifest(id)
      single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
      single.book.hasCover = false
      const book = detail(id)
      book.coverSource = null
      return { single, book }
    }

    const one = makeBook(201)
    const two = makeBook(202)
    const three = makeBook(203)
    const p1 = saveAudiobookOffline({ userId: 7, detail: one.book, manifest: one.single, passwordProtected: false })
    const p2 = saveAudiobookOffline({ userId: 7, detail: two.book, manifest: two.single, passwordProtected: false })
    const p3 = saveAudiobookOffline({ userId: 7, detail: three.book, manifest: three.single, passwordProtected: false })

    await vi.waitFor(() => expect(records.get(203)?.downloadPhase).toBe('queued'))
    expect(blockers.length).toBe(2)

    await cancelOfflineDownload(203)
    await expect(p3).rejects.toBeInstanceOf(OfflineStorageError)
    expect(records.get(203)?.status).toBe('cancelled')
    expect(apiMock.mock.calls.some((call) => String(call[0]).includes('/audiobooks/203/'))).toBe(false)

    while (blockers.length > 0) {
      const release = blockers.shift()
      release?.()
    }
    await Promise.allSettled([p1, p2])
  })

  it('drains pending checkpoints before writing ready so a late checkpoint cannot clobber it', async () => {
    const file = new Uint8Array([1, 2, 3, 4])
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (!String(url).includes('/content')) return new Response(null, { status: 404 })
      const range = new Headers(init?.headers).get('Range') ?? ''
      const match = /^bytes=(\d+)-(\d+)$/.exec(range)
      const start = Number(match?.[1] ?? 0)
      const end = Number(match?.[2] ?? 3)
      return rangeResponse(file.slice(start, end + 1), start, file.byteLength)
    })

    const order: string[] = []
    let releaseCheckpoint: (() => void) | undefined
    let holdingCheckpoint = false
    let current: Record<string, unknown> | undefined

    db.putOfflineBook.mockImplementation(async (record) => {
      const row = record as { status: string; progress: number }
      if (row.status === 'downloading' && row.progress > 0 && row.progress < 100 && !holdingCheckpoint) {
        holdingCheckpoint = true
        order.push('checkpoint-start')
        await new Promise<void>((resolve) => {
          releaseCheckpoint = resolve
        })
        order.push('checkpoint-end')
      }
      if (row.status === 'ready') order.push('ready')
      if (row.status === 'error') order.push('error')
      current = { ...(record as object) }
    })
    db.getOfflineBook.mockImplementation(async () => current)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'mp3', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline, __setOfflineDownloadChunkSizeForTests } = await import('../offline-storage')
    __setOfflineDownloadChunkSizeForTests(2)
    const pending = saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })

    await vi.waitFor(() => expect(order).toContain('checkpoint-start'))
    expect(order).not.toContain('ready')
    releaseCheckpoint?.()
    const record = await pending
    expect(record.status).toBe('ready')
    expect(current?.status).toBe('ready')
    expect(order.indexOf('checkpoint-end')).toBeGreaterThanOrEqual(0)
    expect(order.indexOf('ready')).toBeGreaterThan(order.indexOf('checkpoint-end'))
  })
})
