import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { HardcoverUnmatchedBook, HardcoverUnmatchedBooksResponse } from '@bookorbit/types'

import { i18n } from '@/i18n'
import { FROM_HARDCOVER_SORT_STORAGE_KEY } from '../../lib/from-hardcover-sort'

const fetchMock = vi.hoisted(() => vi.fn<(refresh?: boolean) => Promise<HardcoverUnmatchedBooksResponse>>())

vi.mock('@/features/hardcover/api/hardcover.api', () => ({
  fetchHardcoverUnmatchedBooks: (refresh?: boolean) => fetchMock(refresh),
}))

import { useFromHardcoverShelf } from '../useFromHardcoverShelf'

function shelfBook(overrides: Partial<HardcoverUnmatchedBook> = {}): HardcoverUnmatchedBook {
  return {
    hardcoverBookId: 1,
    hardcoverUserBookId: 10,
    title: 'Wanted',
    authors: ['A'],
    coverUrl: null,
    status: 'want_to_read',
    rating: null,
    releaseYear: 2020,
    slug: 'wanted',
    url: 'https://hardcover.app/books/wanted',
    dateAdded: '2020-01-01',
    updatedAt: '2024-01-01T00:00:00.000Z',
    dateRead: null,
    reviewedAt: null,
    matchedBookId: null,
    ...overrides,
  }
}

function readyResponse(overrides: Partial<HardcoverUnmatchedBooksResponse> = {}): HardcoverUnmatchedBooksResponse {
  return {
    state: 'ready',
    books: [
      shelfBook(),
      shelfBook({
        hardcoverBookId: 2,
        hardcoverUserBookId: 11,
        title: 'Finished',
        authors: ['B'],
        status: 'read',
        rating: 5,
        releaseYear: 2019,
        slug: 'finished',
        url: 'https://hardcover.app/books/finished',
        dateAdded: '2019-01-01',
        updatedAt: '2023-01-01T00:00:00.000Z',
        dateRead: '2019-06-01',
        matchedBookId: 99,
      }),
      shelfBook({
        hardcoverBookId: 3,
        hardcoverUserBookId: 12,
        title: 'Paused',
        authors: ['C'],
        status: 'on_hold',
        releaseYear: null,
        slug: 'paused',
        url: 'https://hardcover.app/books/paused',
        dateAdded: '2021-01-01',
        updatedAt: '2025-01-01T00:00:00.000Z',
      }),
    ],
    counts: { all: 3, want_to_read: 1, reading: 0, read: 1, on_hold: 1, abandoned: 0 },
    unmatchedCounts: { all: 2, want_to_read: 1, reading: 0, read: 0, on_hold: 1, abandoned: 0 },
    cachedAt: '2026-03-23T00:00:00.000Z',
    stale: false,
    error: null,
    ...overrides,
  }
}

function mountComposable() {
  let api!: ReturnType<typeof useFromHardcoverShelf>
  mount(
    {
      setup() {
        api = useFromHardcoverShelf()
        return () => null
      },
    },
    { global: { plugins: [i18n] } },
  )
  return api
}

describe('useFromHardcoverShelf', () => {
  beforeEach(() => {
    localStorage.clear()
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(readyResponse())
  })

  it('defaults the filter to Want to Read when that status has books', async () => {
    const shelf = mountComposable()
    await flushPromises()

    expect(shelf.filter.value).toBe('want_to_read')
    expect(shelf.books.value.map((book) => book.title)).toEqual(['Wanted'])
    expect(shelf.visibleFilters.value.map((item) => item.id)).toEqual(['all', 'want_to_read', 'reading', 'read', 'on_hold'])
  })

  it('falls back to All when Want to Read is empty', async () => {
    fetchMock.mockResolvedValue(
      readyResponse({
        books: [
          shelfBook({
            hardcoverBookId: 2,
            hardcoverUserBookId: 11,
            title: 'Finished',
            authors: ['B'],
            status: 'read',
            rating: 5,
            releaseYear: 2019,
            slug: 'finished',
            url: 'https://hardcover.app/books/finished',
            dateRead: '2019-06-01',
            matchedBookId: 99,
          }),
        ],
        counts: { all: 1, want_to_read: 0, reading: 0, read: 1, on_hold: 0, abandoned: 0 },
        unmatchedCounts: { all: 0, want_to_read: 0, reading: 0, read: 0, on_hold: 0, abandoned: 0 },
      }),
    )

    const shelf = mountComposable()
    await flushPromises()

    expect(shelf.filter.value).toBe('all')
    expect(shelf.books.value).toHaveLength(1)
    expect(shelf.books.value[0]?.matchedBookId).toBe(99)
  })

  it('sorts filtered books and persists the sort mode', async () => {
    const shelf = mountComposable()
    await flushPromises()
    shelf.setFilter('all')

    expect(shelf.sort.value).toBe('latest')
    expect(shelf.books.value.map((book) => book.title)).toEqual(['Paused', 'Wanted', 'Finished'])

    shelf.setSort('date_read')
    await flushPromises()

    expect(localStorage.getItem(FROM_HARDCOVER_SORT_STORAGE_KEY)).toBe('"date_read"')
    expect(shelf.books.value.map((book) => book.title)).toEqual(['Paused', 'Wanted', 'Finished'])
  })

  it('restores a valid stored sort preference', async () => {
    localStorage.setItem(FROM_HARDCOVER_SORT_STORAGE_KEY, '"recently_updated"')
    const shelf = mountComposable()
    await flushPromises()

    expect(shelf.sort.value).toBe('recently_updated')
  })

  it('refreshes with refresh=true and keeps the current filter when it still has books', async () => {
    const shelf = mountComposable()
    await flushPromises()
    shelf.setFilter('read')

    fetchMock.mockResolvedValueOnce(readyResponse())
    await shelf.refresh()
    await flushPromises()

    expect(fetchMock).toHaveBeenLastCalledWith(true)
    expect(shelf.filter.value).toBe('read')
    expect(shelf.books.value.map((book) => book.title)).toEqual(['Finished'])
  })

  it('marks offline soft errors without throwing', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network'))
    const shelf = mountComposable()
    await flushPromises()

    expect(shelf.offline.value).toBe(true)
    expect(shelf.data.value.state).toBe('error')
    expect(shelf.loading.value).toBe(false)
  })
})
