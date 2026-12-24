import type { HardcoverUnmatchedBook } from '@bookorbit/types'

export const FROM_HARDCOVER_SORT_STORAGE_KEY = 'bookorbit:dashboard:from-hardcover:sort'

export const FROM_HARDCOVER_SORT_OPTIONS = ['latest', 'date_read', 'date_added', 'recently_updated'] as const

export type FromHardcoverSort = (typeof FROM_HARDCOVER_SORT_OPTIONS)[number]

const SORT_SET = new Set<string>(FROM_HARDCOVER_SORT_OPTIONS)

export function isFromHardcoverSort(value: unknown): value is FromHardcoverSort {
  return typeof value === 'string' && SORT_SET.has(value)
}

export function loadFromHardcoverSort(fallback: FromHardcoverSort = 'latest'): FromHardcoverSort {
  try {
    const raw = localStorage.getItem(FROM_HARDCOVER_SORT_STORAGE_KEY)
    if (raw == null) return fallback
    let parsed: unknown = raw
    try {
      parsed = JSON.parse(raw)
    } catch {
      // Accept a bare string value written without JSON quoting.
    }
    return isFromHardcoverSort(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

export function persistFromHardcoverSort(sort: FromHardcoverSort): void {
  try {
    localStorage.setItem(FROM_HARDCOVER_SORT_STORAGE_KEY, JSON.stringify(sort))
  } catch {
    // Storage may be unavailable (private mode, quota, SSR). Sorting still works in-memory.
  }
}

/** Parse date-only (`YYYY-MM-DD`) and full ISO timestamps into a comparable epoch ms. */
export function parseHardcoverDate(value: string | null | undefined): number | null {
  if (value == null) return null
  const trimmed = value.trim()
  if (!trimmed) return null

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T00:00:00.000Z`)
    return Number.isFinite(ms) ? ms : null
  }

  const ms = Date.parse(trimmed)
  return Number.isFinite(ms) ? ms : null
}

function primarySortDate(book: HardcoverUnmatchedBook, sort: FromHardcoverSort): number | null {
  switch (sort) {
    case 'latest':
      return parseHardcoverDate(book.dateRead ?? book.dateAdded ?? book.updatedAt)
    case 'date_read':
      return parseHardcoverDate(book.dateRead ?? book.dateAdded ?? book.updatedAt)
    case 'date_added':
      return parseHardcoverDate(book.dateAdded ?? book.updatedAt)
    case 'recently_updated':
      return parseHardcoverDate(book.updatedAt ?? book.dateAdded)
  }
}

function compareTitles(left: HardcoverUnmatchedBook, right: HardcoverUnmatchedBook): number {
  const leftTitle = (left.title ?? '').trim().toLocaleLowerCase()
  const rightTitle = (right.title ?? '').trim().toLocaleLowerCase()
  if (leftTitle !== rightTitle) return leftTitle.localeCompare(rightTitle)
  return right.hardcoverUserBookId - left.hardcoverUserBookId
}

export function compareFromHardcoverBooks(left: HardcoverUnmatchedBook, right: HardcoverUnmatchedBook, sort: FromHardcoverSort): number {
  const leftDate = primarySortDate(left, sort)
  const rightDate = primarySortDate(right, sort)

  if (leftDate != null && rightDate != null && leftDate !== rightDate) return rightDate - leftDate
  if (leftDate != null && rightDate == null) return -1
  if (leftDate == null && rightDate != null) return 1

  return compareTitles(left, right)
}

export function sortFromHardcoverBooks(books: readonly HardcoverUnmatchedBook[], sort: FromHardcoverSort): HardcoverUnmatchedBook[] {
  return [...books].sort((left, right) => compareFromHardcoverBooks(left, right, sort))
}
