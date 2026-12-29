import type { BookCard, UserBookStatus } from '@bookorbit/types'
import type { Ref } from 'vue'
import { useBookEvents } from './useBookEvents'

/**
 * KeepAlive'd grids keep their book cards across detail round-trips. When this tab changes a
 * book's reading status, patch the matching card so the completed checkmark and emerald border
 * update immediately without resetting scroll.
 */
export function useBookStatusListSync(books: Ref<BookCard[]>, updateBook: (book: BookCard) => void): void {
  useBookEvents().onBookStatusChanged(({ bookId, readStatus }) => {
    const current = books.value.find((book) => book.id === bookId)
    if (!current) return
    if (sameReadStatus(current.readStatus, readStatus)) return
    updateBook({ ...current, readStatus })
  })
}

function sameReadStatus(left: UserBookStatus | null | undefined, right: UserBookStatus): boolean {
  if (!left) return false
  return (
    left.status === right.status &&
    left.source === right.source &&
    left.startedAt === right.startedAt &&
    left.finishedAt === right.finishedAt &&
    (left.elsewhere === true) === (right.elsewhere === true)
  )
}
