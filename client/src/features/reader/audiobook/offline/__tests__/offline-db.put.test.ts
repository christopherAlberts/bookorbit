import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'

type PutCapture = { store: string; value: unknown }

/**
 * Minimal IndexedDB stub that enforces structured-clone on every put, matching
 * the browser DataCloneError that Vue proxies trigger in production.
 */
function installStructuredCloneIdb(puts: PutCapture[]) {
  const stores = new Map<string, Map<IDBValidKey, unknown>>()

  class FakeRequest<T> {
    result: T
    error: DOMException | null = null
    onsuccess: ((ev: Event) => void) | null = null
    onerror: ((ev: Event) => void) | null = null
    constructor(result: T) {
      this.result = result
    }
    succeed() {
      this.onsuccess?.(new Event('success'))
    }
  }

  class FakeTx {
    onerror: ((ev: Event) => void) | null = null
    onabort: ((ev: Event) => void) | null = null
    error: DOMException | null = null
    #oncomplete: ((ev: Event) => void) | null = null
    #completeQueued = false

    set oncomplete(fn: ((ev: Event) => void) | null) {
      this.#oncomplete = fn
      if (this.#completeQueued && fn) fn(new Event('complete'))
    }
    get oncomplete() {
      return this.#oncomplete
    }

    finish() {
      this.#completeQueued = true
      this.#oncomplete?.(new Event('complete'))
    }

    objectStore(name: string) {
      return new FakeStore(name, this)
    }
  }

  class FakeStore {
    constructor(
      private readonly name: string,
      private readonly tx: FakeTx,
    ) {
      if (!stores.has(name)) stores.set(name, new Map())
    }

    put(value: unknown) {
      const cloned = structuredClone(value)
      puts.push({ store: this.name, value: cloned })
      const key = (cloned as { bookId?: number; id?: string }).bookId ?? (cloned as { id?: string }).id
      stores.get(this.name)!.set(key as IDBValidKey, cloned)
      const request = new FakeRequest(key)
      queueMicrotask(() => {
        request.succeed()
        this.tx.finish()
      })
      return request
    }

    get(key: IDBValidKey) {
      const request = new FakeRequest(stores.get(this.name)?.get(key))
      queueMicrotask(() => {
        request.succeed()
        this.tx.finish()
      })
      return request
    }

    delete(key: IDBValidKey) {
      stores.get(this.name)?.delete(key)
      const request = new FakeRequest(undefined)
      queueMicrotask(() => {
        request.succeed()
        this.tx.finish()
      })
      return request
    }

    index() {
      return {
        getAll: () => {
          const request = new FakeRequest([] as unknown[])
          queueMicrotask(() => {
            request.succeed()
            this.tx.finish()
          })
          return request
        },
      }
    }
  }

  class FakeDb {
    objectStoreNames = { contains: () => true }
    transaction(storeName: string) {
      void storeName
      return new FakeTx()
    }
  }

  vi.stubGlobal('indexedDB', {
    open: () => {
      const openRequest = {
        result: new FakeDb(),
        error: null as DOMException | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onupgradeneeded: null as ((ev: Event) => void) | null,
      }
      queueMicrotask(() => openRequest.onsuccess?.(new Event('success')))
      return openRequest
    },
  })
}

describe('offline-db put clone boundary', () => {
  const puts: PutCapture[] = []

  beforeEach(() => {
    puts.length = 0
    vi.resetModules()
    installStructuredCloneIdb(puts)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('putOfflineBook accepts a reactive Vue book record without DataCloneError', async () => {
    const { putOfflineBook, resetOfflineDbConnection } = await import('../offline-db')
    resetOfflineDbConnection()

    const record = reactive({
      bookId: 42,
      userId: 7,
      libraryId: 1,
      passwordProtected: false,
      title: 'Dune',
      authors: ['Herbert'],
      narrators: ['Brick'],
      hasCover: true,
      manifest: { assets: [] },
      card: {
        id: 42,
        genres: ['Sci-Fi'],
        tags: ['classic'],
        lockedFields: ['title'],
        customMetadata: [{ key: 'mood', value: 'grim' }],
      },
      status: 'downloading',
      progress: 0,
      bytesTotal: 10,
      bytesDownloaded: 0,
      errorMessage: null,
      savedAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    })

    await expect(putOfflineBook(record as never)).resolves.toBeUndefined()
    expect(puts).toHaveLength(1)
    expect(puts[0]?.store).toBe('books')
    expect(puts[0]?.value).toMatchObject({ bookId: 42, card: { genres: ['Sci-Fi'] } })
    expect(() => structuredClone(puts[0]?.value)).not.toThrow()
  })

  it('queue put helpers accept reactive progress and listening-history rows', async () => {
    const { enqueueProgressItem, enqueueListeningHistoryItem, resetOfflineDbConnection } = await import('../offline-db')
    resetOfflineDbConnection()

    await enqueueProgressItem(
      reactive({
        id: 'p1',
        bookId: 1,
        userId: 2,
        assetId: 'a',
        positionMs: 10,
        capturedAt: '2026-01-01T00:00:00.000Z',
        operationId: 'op',
        baseRevision: 0,
        manifestRevision: 'r',
        createdAt: '2026-01-01T00:00:00.000Z',
        attempts: 0,
      }) as never,
    )
    await enqueueListeningHistoryItem(
      reactive({
        id: 'h1',
        bookId: 1,
        userId: 2,
        assetId: 'a',
        positionMs: 10,
        absolutePositionMs: 10,
        percentage: 1,
        chapterTitle: null,
        eventType: 'checkpoint',
        createdAt: '2026-01-01T00:00:00.000Z',
        attempts: 0,
      }) as never,
    )

    expect(puts.map((entry) => entry.store)).toEqual(['progressQueue', 'listeningHistoryQueue'])
    for (const entry of puts) {
      expect(() => structuredClone(entry.value)).not.toThrow()
    }
  })
})
