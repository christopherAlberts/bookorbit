import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import type { BookCard, OfflineAudiobookRecord } from '@bookorbit/types'

const listDeviceReadyOfflineBooks = vi.fn<(userId: number) => Promise<OfflineAudiobookRecord[]>>()
const userRef = ref<{ id: number } | null>({ id: 7 })

vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: () => ({ user: userRef }),
}))

vi.mock('@/features/reader/audiobook/offline/offline-storage', () => ({
  listDeviceReadyOfflineBooks: (...args: unknown[]) => listDeviceReadyOfflineBooks(...(args as [number])),
}))

vi.mock('@/features/book/composables/useBookProgressRefresh', () => ({
  useBookProgressRefresh: () => undefined,
}))

vi.mock('@/lib/api', () => ({
  api: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}))

function card(id: number, title: string): BookCard {
  return {
    id,
    libraryId: 1,
    status: 'active',
    coverAspectRatio: '2/3',
    title,
    authors: ['Author'],
    seriesName: null,
    seriesIndex: null,
    files: [{ id: 1, format: 'm4b', role: 'primary', sizeBytes: 1 }],
    publishedDate: null,
    publishedYear: null,
    language: null,
    genres: [],
    rating: null,
    readingProgress: null,
    readStatus: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    coverVersion: 'v1',
    metadataScore: null,
    hasCover: true,
    hasMetadataLocks: false,
    lockedFields: [],
    subtitle: null,
    publisher: null,
    pageCount: null,
    isbn13: null,
    narrators: [],
    tags: [],
    customMetadata: [],
  }
}

function record(bookId: number, passwordProtected: boolean, title: string): OfflineAudiobookRecord {
  return {
    bookId,
    userId: 7,
    libraryId: 1,
    passwordProtected,
    title,
    authors: [],
    narrators: [],
    hasCover: true,
    manifest: {
      schema: 'bookorbit.audiobook-manifest',
      schemaVersion: 2,
      revision: 'r',
      book: { id: bookId, title, authors: [], narrators: [], hasCover: true },
      assets: [],
      chapters: [],
      totalDurationMs: 0,
    },
    card: card(bookId, title),
    status: 'ready',
    progress: 100,
    bytesTotal: 10,
    bytesDownloaded: 10,
    savedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }
}

describe('downloaded-audiobooks shelf', () => {
  beforeEach(() => {
    listDeviceReadyOfflineBooks.mockReset()
    userRef.value = { id: 7 }
    vi.resetModules()
  })

  it('loads local ready downloads and never reveals password-protected library books', async () => {
    listDeviceReadyOfflineBooks.mockResolvedValue([record(1, false, 'Public'), record(2, true, 'Private')])

    const { useDashboardScroller } = await import('../useDashboardScroller')
    let scroller!: ReturnType<typeof useDashboardScroller>
    mount({
      setup() {
        scroller = useDashboardScroller('downloaded-audiobooks', 20)
        return () => null
      },
    })

    await vi.waitFor(() => expect(scroller.loading.value).toBe(false))
    expect(listDeviceReadyOfflineBooks).toHaveBeenCalledWith(7)
    expect(scroller.books.value.map((book) => book.id)).toEqual([1])
    expect(scroller.books.value.map((book) => book.title)).toEqual(['Public'])
  })

  it('shows an empty list when nothing is downloaded on this device', async () => {
    listDeviceReadyOfflineBooks.mockResolvedValue([])
    const { useDashboardScroller } = await import('../useDashboardScroller')
    let scroller!: ReturnType<typeof useDashboardScroller>
    mount({
      setup() {
        scroller = useDashboardScroller('downloaded-audiobooks', 20)
        return () => null
      },
    })
    await vi.waitFor(() => expect(scroller.loading.value).toBe(false))
    expect(scroller.books.value).toEqual([])
  })

  it('honors a shelf limit above the old twenty-book default while still excluding private libraries', async () => {
    listDeviceReadyOfflineBooks.mockResolvedValue(Array.from({ length: 35 }, (_, index) => record(index + 1, index === 5, `Book ${index + 1}`)))

    const { useDashboardScroller } = await import('../useDashboardScroller')
    let scroller!: ReturnType<typeof useDashboardScroller>
    mount({
      setup() {
        scroller = useDashboardScroller('downloaded-audiobooks', 30)
        return () => null
      },
    })

    await vi.waitFor(() => expect(scroller.loading.value).toBe(false))
    expect(scroller.books.value).toHaveLength(30)
    expect(scroller.books.value.some((book) => book.id === 6)).toBe(false)
  })
})
