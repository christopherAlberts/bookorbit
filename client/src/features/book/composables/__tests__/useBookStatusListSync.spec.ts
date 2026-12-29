import { describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import type { BookCard, UserBookStatus } from '@bookorbit/types'

type BookStatusChangedEvent = { bookId: number; readStatus: UserBookStatus }
const onBookStatusChanged = vi.fn<(event: BookStatusChangedEvent) => void>()

vi.mock('../useBookEvents', () => ({
  useBookEvents: () => ({
    onBookStatusChanged: (cb: (event: BookStatusChangedEvent) => void) => {
      onBookStatusChanged.mockImplementation(cb)
      return () => undefined
    },
  }),
}))

const { useBookStatusListSync } = await import('../useBookStatusListSync')

function makeBook(overrides: Partial<BookCard> = {}): BookCard {
  return {
    id: 10,
    libraryId: 1,
    status: 'present',
    coverAspectRatio: '2/3',
    title: 'Dune',
    seriesId: null,
    seriesName: null,
    seriesIndex: null,
    seriesUnit: null,
    seriesVolumeIndex: null,
    seriesMemberships: [],
    authors: [],
    files: [],
    publishedDate: null,
    publishedYear: null,
    language: null,
    genres: [],
    rating: null,
    readingProgress: null,
    readStatus: null,
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    coverVersion: 'legacy:2026-01-01T00:00:00.000Z',
    metadataScore: null,
    hasCover: false,
    hasMetadataLocks: false,
    lockedFields: [],
    subtitle: null,
    publisher: null,
    editionName: null,
    pageCount: null,
    isbn13: null,
    hardcoverId: null,
    hardcoverEditionId: null,
    narrators: [],
    tags: [],
    customMetadata: [],
    ...overrides,
  }
}

describe('useBookStatusListSync', () => {
  it('patches the matching KeepAlive card so completed chrome updates without a reload', () => {
    const books = ref([makeBook()])
    const updateBook = vi.fn<(book: BookCard) => void>()
    const scope = effectScope()
    scope.run(() => useBookStatusListSync(books, updateBook))

    const readStatus: UserBookStatus = {
      status: 'read',
      source: 'manual',
      startedAt: null,
      finishedAt: null,
      updatedAt: '2026-07-12T00:00:00.000Z',
      elsewhere: false,
    }
    onBookStatusChanged({ bookId: 10, readStatus })

    expect(updateBook).toHaveBeenCalledWith(expect.objectContaining({ id: 10, readStatus }))
    scope.stop()
  })

  it('ignores status events for books that are not in the current window', () => {
    const books = ref([makeBook({ id: 11 })])
    const updateBook = vi.fn<(book: BookCard) => void>()
    const scope = effectScope()
    scope.run(() => useBookStatusListSync(books, updateBook))

    onBookStatusChanged({
      bookId: 10,
      readStatus: {
        status: 'read',
        source: 'manual',
        startedAt: null,
        finishedAt: null,
        updatedAt: '2026-07-12T00:00:00.000Z',
      },
    })

    expect(updateBook).not.toHaveBeenCalled()
    scope.stop()
  })
})
