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

const cacheStore = vi.hoisted(() => {
  const map = new Map<string, Response>()
  return {
    map,
    put: vi.fn<(key: string, response: Response) => Promise<void>>(async (key, response) => {
      // Mirror Cache.put consuming the body so streamed byte counters advance.
      const body = response.body as ReadableStream<Uint8Array> | null | undefined
      const reader = body?.getReader?.()
      if (reader) {
        for (;;) {
          const { done } = await reader.read()
          if (done) break
        }
      }
      map.set(key, response)
    }),
    delete: vi.fn<(key: string) => Promise<boolean>>(async (key) => map.delete(key)),
    match: vi.fn<(key: string) => Promise<Response | undefined>>(async (key) => map.get(key)),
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

vi.mock('../offline-wake-lock', () => wakeLock)

vi.mock('@/lib/uuid', () => ({
  createUuid: () => 'uuid-1',
}))

vi.mock('@/i18n', () => ({
  i18n: {
    global: {
      t: (key: string) => {
        if (key === 'book.offline.downloadInterrupted') {
          return 'The offline download was interrupted (for example, the network dropped or the screen locked). Keep the screen on and retry to continue from where it left off.'
        }
        if (key === 'book.offline.quotaError') return 'Not enough browser storage to save this audiobook offline'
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

describe('offline-storage', () => {
  beforeEach(() => {
    apiMock.mockReset()
    getValidTokenMock.mockReset().mockResolvedValue('token')
    for (const value of Object.values(db)) value.mockReset()
    wakeLock.acquireOfflineSaveWakeLock.mockClear()
    wakeLock.releaseOfflineSaveWakeLock.mockClear()
    cacheStore.map.clear()
    cacheStore.put.mockClear()
    cacheStore.delete.mockClear()
    cacheStore.match.mockClear()
    vi.stubGlobal('caches', {
      open: vi.fn<() => Promise<typeof cacheStore>>(async () => cacheStore),
    })
    vi.stubGlobal('navigator', {
      storage: {
        persisted: vi.fn<() => Promise<boolean>>(async () => false),
        persist: vi.fn<() => Promise<boolean>>(async () => true),
      },
    })
    vi.resetModules()
  })

  it('saves manifest metadata and audio parts, then marks ready', async () => {
    apiMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/content')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '4' },
        })
      }
      if (String(url).includes('/cover')) {
        return new Response(new Uint8Array([9]), { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
      }
      return new Response(null, { status: 404 })
    })
    db.putOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline } = await import('../offline-storage')
    const record = await saveAudiobookOffline({
      userId: 7,
      detail: detail(),
      manifest: manifest(),
      passwordProtected: false,
    })

    expect(record.status).toBe('ready')
    expect(record.progress).toBe(100)
    expect(record.bytesDownloaded).toBeGreaterThan(0)
    expect(cacheStore.put).toHaveBeenCalled()
    expect(db.putOfflineBook).toHaveBeenCalled()
    expect(wakeLock.acquireOfflineSaveWakeLock).toHaveBeenCalled()
    expect(wakeLock.releaseOfflineSaveWakeLock).toHaveBeenCalled()
    expect(getValidTokenMock).toHaveBeenCalled()
    const lastPut = db.putOfflineBook.mock.calls.at(-1)?.[0]
    expect(lastPut).toMatchObject({ bookId: 42, userId: 7, status: 'ready', passwordProtected: false })
  })

  it('kicks off persistent storage early and still completes when persist rejects or stays pending', async () => {
    const persist = vi.fn<() => Promise<boolean>>()
    // Never resolves: a hanging permission prompt must not block the download.
    persist.mockImplementationOnce(() => new Promise<boolean>(() => {}))
    const persisted = vi.fn<() => Promise<boolean>>().mockResolvedValue(false)
    vi.stubGlobal('navigator', { storage: { persisted, persist } })

    apiMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/content')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '4' },
        })
      }
      if (String(url).includes('/cover')) {
        return new Response(new Uint8Array([9]), { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
      }
      return new Response(null, { status: 404 })
    })
    db.putOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline } = await import('../offline-storage')
    const pendingRecord = await saveAudiobookOffline({
      userId: 7,
      detail: detail(101),
      manifest: manifest(101),
      passwordProtected: false,
    })
    expect(pendingRecord.status).toBe('ready')
    expect(persisted).toHaveBeenCalled()
    expect(persist).toHaveBeenCalledTimes(1)

    // Rejection / denial must also be swallowed and never abort the save.
    vi.resetModules()
    persist.mockReset().mockRejectedValue(new Error('NotAllowedError'))
    persisted.mockReset().mockResolvedValue(false)
    vi.stubGlobal('navigator', { storage: { persisted, persist } })
    vi.stubGlobal('caches', {
      open: vi.fn<() => Promise<typeof cacheStore>>(async () => cacheStore),
    })
    db.putOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline: saveAgain } = await import('../offline-storage')
    const rejectedRecord = await saveAgain({
      userId: 7,
      detail: detail(102),
      manifest: manifest(102),
      passwordProtected: false,
    })
    expect(rejectedRecord.status).toBe('ready')
    expect(persist).toHaveBeenCalledTimes(1)
  })

  it('marks a partial download as cancelled when cancelOfflineDownload runs and clears cached blobs', async () => {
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
    expect(db.putOfflineBook).toHaveBeenCalledWith(
      expect.objectContaining({ bookId: 42, status: 'cancelled', errorMessage: null, progress: 0, bytesDownloaded: 0 }),
    )
  })

  it('preserves completed parts when a later part fails, and skips them on retry', async () => {
    vi.useFakeTimers()
    apiMock.mockImplementation(async (url: string) => {
      const path = String(url)
      if (path.includes('/assets/a1/content')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '4' },
        })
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

    const { saveAudiobookOffline, OfflineStorageError } = await import('../offline-storage')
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

    // a1 stayed cached; only a2 was deleted for the failed attempt.
    expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a1/content')).toBe(true)
    expect(cacheStore.map.has('/api/v1/audiobooks/42/assets/a2/content')).toBe(false)
    const failedPut = db.putOfflineBook.mock.calls.at(-1)?.[0] as {
      status: string
      bytesDownloaded: number
      progress: number
      errorMessage: string | null
    }
    expect(failedPut.status).toBe('error')
    expect(failedPut.bytesDownloaded).toBe(4)
    expect(failedPut.progress).toBeGreaterThan(0)
    expect(String(failedPut.errorMessage)).toMatch(/interrupted|screen locked/i)

    // Retry should skip a1 (already cached) and only fetch a2 + cover.
    apiMock.mockClear()
    apiMock.mockImplementation(async (url: string) => {
      const path = String(url)
      if (path.includes('/assets/a1/content')) {
        throw new Error('should not re-download completed part a1')
      }
      if (path.includes('/assets/a2/content')) {
        return new Response(new Uint8Array([5, 6, 7, 8]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '4' },
        })
      }
      if (path.includes('/cover')) {
        return new Response(new Uint8Array([9]), { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
      }
      return new Response(null, { status: 404 })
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

  it('retries transient network errors with backoff before failing', async () => {
    vi.useFakeTimers()
    let attempts = 0
    apiMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/content')) {
        attempts += 1
        if (attempts < 3) {
          throw Object.assign(new Error('Failed to fetch'), { name: 'TypeError' })
        }
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '4' },
        })
      }
      return new Response(null, { status: 404 })
    })
    db.putOfflineBook.mockResolvedValue(undefined)

    const single = manifest()
    single.assets = [{ assetId: 'a1', fileId: 1, sequence: 0, format: 'm4b', durationMs: 1000, sizeBytes: 4, etag: 'e1' }]
    single.book.hasCover = false
    const book = detail()
    book.coverSource = null

    const { saveAudiobookOffline } = await import('../offline-storage')
    const pending = saveAudiobookOffline({
      userId: 7,
      detail: book,
      manifest: single,
      passwordProtected: false,
    })
    const recordPromise = pending.then((record) => record)
    await vi.runAllTimersAsync()
    const record = await recordPromise
    expect(record.status).toBe('ready')
    expect(attempts).toBe(3)
    vi.useRealTimers()
  })

  it('wipes all offline artifacts on cancel even when some parts completed', async () => {
    apiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const path = String(url)
      if (path.includes('/assets/a1/content')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '4' },
        })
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

    const { saveAudiobookOffline, cancelOfflineDownload, OfflineStorageError } = await import('../offline-storage')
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
  })

  it('surfaces quota errors clearly and clears the incomplete part', async () => {
    apiMock.mockImplementation(async () => {
      const error = new Error('quota')
      error.name = 'QuotaExceededError'
      throw error
    })
    db.putOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline, OfflineStorageError } = await import('../offline-storage')
    await expect(
      saveAudiobookOffline({
        userId: 7,
        detail: detail(),
        manifest: manifest(),
        passwordProtected: false,
      }),
    ).rejects.toBeInstanceOf(OfflineStorageError)

    expect(cacheStore.delete).toHaveBeenCalled()
    const lastPut = db.putOfflineBook.mock.calls.at(-1)?.[0] as {
      status: string
      errorMessage: string | null
      bytesDownloaded: number
    }
    expect(lastPut.status).toBe('error')
    expect(String(lastPut.errorMessage)).toMatch(/storage/i)
    expect(wakeLock.releaseOfflineSaveWakeLock).toHaveBeenCalled()
  })

  it('classifies Cache.put network errors as interrupted with a friendly message', async () => {
    const { classifyOfflineDownloadError, isTransientDownloadError } = await import('../offline-storage')
    const error = new Error("Failed to execute 'put' on 'Cache': Cache.put() encountered a network error")
    expect(isTransientDownloadError(error)).toBe(true)
    const classified = classifyOfflineDownloadError(error)
    expect(classified.code).toBe('interrupted')
    expect(classified.message).toMatch(/interrupted/i)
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

  it('stores responses via blob/stream without arrayBuffer', async () => {
    const arrayBufferSpy = vi.spyOn(Response.prototype, 'arrayBuffer')
    apiMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/content')) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '4' },
        })
      }
      if (String(url).includes('/cover')) {
        return new Response(new Uint8Array([9]), { status: 200, headers: { 'Content-Type': 'image/jpeg', 'Content-Length': '1' } })
      }
      return new Response(null, { status: 404 })
    })
    db.putOfflineBook.mockResolvedValue(undefined)

    const { saveAudiobookOffline } = await import('../offline-storage')
    await saveAudiobookOffline({
      userId: 7,
      detail: detail(),
      manifest: manifest(),
      passwordProtected: false,
    })

    expect(arrayBufferSpy).not.toHaveBeenCalled()
    expect(cacheStore.put).toHaveBeenCalled()
    arrayBufferSpy.mockRestore()
  })

  it('summarizes per-device offline storage used', async () => {
    db.listOfflineBooks.mockResolvedValue([
      { bookId: 1, status: 'ready', bytesDownloaded: 100 },
      { bookId: 2, status: 'downloading', bytesDownloaded: 40 },
      { bookId: 3, status: 'error', bytesDownloaded: 10 },
    ])
    const { getOfflineStorageSummary } = await import('../offline-storage')
    await expect(getOfflineStorageSummary(7)).resolves.toEqual({ bookCount: 1, bytesUsed: 140 })
  })

  it('emits live byte progress while a single streamed asset downloads', async () => {
    const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4, 5, 6])]
    apiMock.mockImplementation(async (url: string) => {
      if (String(url).includes('/content')) {
        let index = 0
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'Content-Type': 'audio/mpeg', 'Content-Length': '6' }),
          body: {
            getReader: () => ({
              read: async () => (index < chunks.length ? { done: false, value: chunks[index++] } : { done: true, value: undefined }),
              cancel: async () => undefined,
            }),
          },
        } as unknown as Response
      }
      return new Response(null, { status: 404 })
    })
    db.putOfflineBook.mockImplementation(async (record) => {
      expect(() => structuredClone(record)).not.toThrow()
    })

    const { saveAudiobookOffline, onOfflineDownloadProgress } = await import('../offline-storage')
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
    expect(seen.some((entry) => entry.bytesDownloaded > 0 && entry.bytesDownloaded < 6)).toBe(true)
    expect(seen.some((entry) => entry.progress > 0 && entry.progress < 100)).toBe(true)
    expect(seen.at(-1)?.bytesDownloaded).toBe(6)
  })

  it('releases the wake lock when save fails', async () => {
    apiMock.mockImplementation(async () => {
      throw new Error('network down')
    })
    db.putOfflineBook.mockResolvedValue(undefined)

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
})
