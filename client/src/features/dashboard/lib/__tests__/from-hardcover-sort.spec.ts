import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HardcoverUnmatchedBook } from '@bookorbit/types'

import {
  FROM_HARDCOVER_SORT_STORAGE_KEY,
  loadFromHardcoverSort,
  parseHardcoverDate,
  persistFromHardcoverSort,
  sortFromHardcoverBooks,
} from '../from-hardcover-sort'

function book(overrides: Partial<HardcoverUnmatchedBook> = {}): HardcoverUnmatchedBook {
  return {
    hardcoverBookId: 1,
    hardcoverUserBookId: 10,
    title: 'Alpha',
    authors: ['A'],
    coverUrl: null,
    status: 'read',
    rating: null,
    releaseYear: 2020,
    slug: 'alpha',
    url: 'https://hardcover.app/books/alpha',
    dateAdded: null,
    updatedAt: null,
    dateRead: null,
    reviewedAt: null,
    matchedBookId: null,
    ...overrides,
  }
}

describe('from-hardcover-sort', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('parses date-only and ISO timestamps for comparison', () => {
    expect(parseHardcoverDate('2020-01-15')).toBe(Date.parse('2020-01-15T00:00:00.000Z'))
    expect(parseHardcoverDate('2020-01-15T18:30:00.000Z')).toBe(Date.parse('2020-01-15T18:30:00.000Z'))
    expect(parseHardcoverDate('  ')).toBeNull()
    expect(parseHardcoverDate(null)).toBeNull()
  })

  it('sorts by latest using dateRead then dateAdded then updatedAt', () => {
    const books = [
      book({ hardcoverUserBookId: 1, title: 'Only updated', updatedAt: '2024-01-01T00:00:00.000Z' }),
      book({ hardcoverUserBookId: 2, title: 'Has date added', dateAdded: '2023-06-01', updatedAt: '2025-01-01T00:00:00.000Z' }),
      book({
        hardcoverUserBookId: 3,
        title: 'Has date read',
        dateRead: '2022-12-01',
        dateAdded: '2021-01-01',
        updatedAt: '2025-06-01T00:00:00.000Z',
      }),
      book({ hardcoverUserBookId: 4, title: 'Undated' }),
    ]

    expect(sortFromHardcoverBooks(books, 'latest').map((item) => item.title)).toEqual(['Only updated', 'Has date added', 'Has date read', 'Undated'])
  })

  it('sorts by date read with fallbacks, pushing undated items last', () => {
    const books = [
      book({ hardcoverUserBookId: 1, title: 'Read older', dateRead: '2020-01-01' }),
      book({ hardcoverUserBookId: 2, title: 'Read newer', dateRead: '2021-05-05T12:00:00.000Z' }),
      book({ hardcoverUserBookId: 3, title: 'Fallback added', dateAdded: '2024-01-01' }),
      book({ hardcoverUserBookId: 4, title: 'Fallback updated', updatedAt: '2023-01-01T00:00:00.000Z' }),
      book({ hardcoverUserBookId: 5, title: 'No dates' }),
    ]

    expect(sortFromHardcoverBooks(books, 'date_read').map((item) => item.title)).toEqual([
      'Fallback added',
      'Fallback updated',
      'Read newer',
      'Read older',
      'No dates',
    ])
  })

  it('sorts by date added with updatedAt fallback', () => {
    const books = [
      book({ hardcoverUserBookId: 1, title: 'Added older', dateAdded: '2019-01-01' }),
      book({ hardcoverUserBookId: 2, title: 'Added newer', dateAdded: '2022-01-01' }),
      book({ hardcoverUserBookId: 3, title: 'Updated only', updatedAt: '2021-06-01T00:00:00.000Z' }),
    ]

    expect(sortFromHardcoverBooks(books, 'date_added').map((item) => item.title)).toEqual(['Added newer', 'Updated only', 'Added older'])
  })

  it('sorts by recently updated with dateAdded fallback', () => {
    const books = [
      book({ hardcoverUserBookId: 1, title: 'Updated older', updatedAt: '2020-01-01T00:00:00.000Z' }),
      book({ hardcoverUserBookId: 2, title: 'Updated newer', updatedAt: '2024-01-01T00:00:00.000Z' }),
      book({ hardcoverUserBookId: 3, title: 'Added only', dateAdded: '2022-01-01' }),
    ]

    expect(sortFromHardcoverBooks(books, 'recently_updated').map((item) => item.title)).toEqual(['Updated newer', 'Added only', 'Updated older'])
  })

  it('compares date-only strings against ISO timestamps on the same day', () => {
    const books = [
      book({ hardcoverUserBookId: 1, title: 'Midnight', dateRead: '2020-01-15' }),
      book({ hardcoverUserBookId: 2, title: 'Afternoon', dateRead: '2020-01-15T18:00:00.000Z' }),
      book({ hardcoverUserBookId: 3, title: 'Next day', dateRead: '2020-01-16' }),
    ]

    expect(sortFromHardcoverBooks(books, 'date_read').map((item) => item.title)).toEqual(['Next day', 'Afternoon', 'Midnight'])
  })

  it('tie-breaks equal dates by title then hardcoverUserBookId', () => {
    const books = [
      book({ hardcoverUserBookId: 10, title: 'Same', dateAdded: '2020-01-01' }),
      book({ hardcoverUserBookId: 20, title: 'Same', dateAdded: '2020-01-01' }),
      book({ hardcoverUserBookId: 5, title: 'Beta', dateAdded: '2020-01-01' }),
      book({ hardcoverUserBookId: 6, title: 'Alpha', dateAdded: '2020-01-01' }),
    ]

    expect(sortFromHardcoverBooks(books, 'date_added').map((item) => `${item.title}:${item.hardcoverUserBookId}`)).toEqual([
      'Alpha:6',
      'Beta:5',
      'Same:20',
      'Same:10',
    ])
  })

  it('loads and persists sort preference in localStorage', () => {
    expect(loadFromHardcoverSort()).toBe('latest')

    persistFromHardcoverSort('date_read')
    expect(localStorage.getItem(FROM_HARDCOVER_SORT_STORAGE_KEY)).toBe('"date_read"')
    expect(loadFromHardcoverSort()).toBe('date_read')
  })

  it('ignores invalid stored values and storage failures', () => {
    localStorage.setItem(FROM_HARDCOVER_SORT_STORAGE_KEY, '"nope"')
    expect(loadFromHardcoverSort()).toBe('latest')

    localStorage.setItem(FROM_HARDCOVER_SORT_STORAGE_KEY, '{bad')
    expect(loadFromHardcoverSort('date_added')).toBe('date_added')

    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(loadFromHardcoverSort('recently_updated')).toBe('recently_updated')
    getItem.mockRestore()

    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    expect(() => persistFromHardcoverSort('latest')).not.toThrow()
    setItem.mockRestore()
  })
})
