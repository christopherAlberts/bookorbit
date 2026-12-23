import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { HardcoverUnmatchedBooksResponse } from '@bookorbit/types'

import { i18n } from '@/i18n'

const fetchMock = vi.hoisted(() => vi.fn<(refresh?: boolean) => Promise<HardcoverUnmatchedBooksResponse>>())

vi.mock('@/features/hardcover/api/hardcover.api', () => ({
  fetchHardcoverUnmatchedBooks: (refresh?: boolean) => fetchMock(refresh),
}))

import { useFromHardcoverShelf } from '../useFromHardcoverShelf'

function readyResponse(overrides: Partial<HardcoverUnmatchedBooksResponse> = {}): HardcoverUnmatchedBooksResponse {
  return {
    state: 'ready',
    books: [
      {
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
      },
      {
        hardcoverBookId: 2,
        hardcoverUserBookId: 11,
        title: 'Finished',
        authors: ['B'],
        coverUrl: null,
        status: 'read',
        rating: 5,
        releaseYear: 2019,
        slug: 'finished',
        url: 'https://hardcover.app/books/finished',
      },
      {
        hardcoverBookId: 3,
        hardcoverUserBookId: 12,
        title: 'Paused',
        authors: ['C'],
        coverUrl: null,
        status: 'on_hold',
        rating: null,
        releaseYear: null,
        slug: 'paused',
        url: 'https://hardcover.app/books/paused',
      },
    ],
    counts: { all: 3, want_to_read: 1, reading: 0, read: 1, on_hold: 1, abandoned: 0 },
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
          {
            hardcoverBookId: 2,
            hardcoverUserBookId: 11,
            title: 'Finished',
            authors: ['B'],
            coverUrl: null,
            status: 'read',
            rating: 5,
            releaseYear: 2019,
            slug: 'finished',
            url: 'https://hardcover.app/books/finished',
          },
        ],
        counts: { all: 1, want_to_read: 0, reading: 0, read: 1, on_hold: 0, abandoned: 0 },
      }),
    )

    const shelf = mountComposable()
    await flushPromises()

    expect(shelf.filter.value).toBe('all')
    expect(shelf.books.value).toHaveLength(1)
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
