import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import type { AudiobookManifest, BookDetail } from '@bookorbit/types'

const apiMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()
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
}))

vi.mock('../offline-db', () => db)

vi.mock('@/lib/uuid', () => ({
  createUuid: () => 'uuid-1',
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
    for (const value of Object.values(db)) value.mockReset()
    cacheStore.map.clear()
    cacheStore.put.mockClear()
    cacheStore.delete.mockClear()
    vi.stubGlobal('caches', {
      open: vi.fn<() => Promise<typeof cacheStore>>(async () => cacheStore),
    })
    vi.stubGlobal('navigator', {
      storage: {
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
    const lastPut = db.putOfflineBook.mock.calls.at(-1)?.[0]
    expect(lastPut).toMatchObject({ bookId: 42, userId: 7, status: 'ready', passwordProtected: false })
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

  it('clears cached blobs and resets bytesDownloaded when a download fails', async () => {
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

    expect(cacheStore.delete).toHaveBeenCalled()
    const lastPut = db.putOfflineBook.mock.calls.at(-1)?.[0] as { status: string; bytesDownloaded: number; progress: number }
    expect(lastPut.status).toBe('error')
    expect(lastPut.bytesDownloaded).toBe(0)
    expect(lastPut.progress).toBe(0)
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

  it('surfaces quota errors clearly and clears partial blobs', async () => {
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
    expect(lastPut.bytesDownloaded).toBe(0)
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
})
