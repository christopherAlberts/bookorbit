import { computed, onMounted, ref, watch } from 'vue'
import type { HardcoverUnmatchedBook, HardcoverUnmatchedBooksResponse, HardcoverUnmatchedShelfStatus } from '@bookorbit/types'

import { fetchHardcoverUnmatchedBooks } from '@/features/hardcover/api/hardcover.api'
import { type FromHardcoverSort, loadFromHardcoverSort, persistFromHardcoverSort, sortFromHardcoverBooks } from '../lib/from-hardcover-sort'

export type FromHardcoverFilter = 'all' | HardcoverUnmatchedShelfStatus
export type { FromHardcoverSort }

const EMPTY_COUNTS = { all: 0, want_to_read: 0, reading: 0, read: 0, on_hold: 0, abandoned: 0 }

const EMPTY_RESPONSE: HardcoverUnmatchedBooksResponse = {
  state: 'unconfigured',
  books: [],
  counts: { ...EMPTY_COUNTS },
  unmatchedCounts: { ...EMPTY_COUNTS },
  cachedAt: null,
  stale: false,
  error: null,
}

function defaultFilter(counts: HardcoverUnmatchedBooksResponse['counts']): FromHardcoverFilter {
  if (counts.want_to_read > 0) return 'want_to_read'
  if (counts.all > 0) return 'all'
  return 'want_to_read'
}

export function useFromHardcoverShelf() {
  const data = ref<HardcoverUnmatchedBooksResponse>({ ...EMPTY_RESPONSE })
  const loading = ref(true)
  const refreshing = ref(false)
  const filter = ref<FromHardcoverFilter>('want_to_read')
  const sort = ref<FromHardcoverSort>(loadFromHardcoverSort('latest'))
  const offline = ref(false)

  const books = computed(() => {
    const filtered = filter.value === 'all' ? data.value.books : data.value.books.filter((book) => book.status === filter.value)
    return sortFromHardcoverBooks(filtered, sort.value)
  })

  const visibleFilters = computed(() => {
    const counts = data.value.counts
    const filters: Array<{ id: FromHardcoverFilter; count: number }> = [
      { id: 'all', count: counts.all },
      { id: 'want_to_read', count: counts.want_to_read },
      { id: 'reading', count: counts.reading },
      { id: 'read', count: counts.read },
    ]
    if (counts.on_hold > 0) filters.push({ id: 'on_hold', count: counts.on_hold })
    if (counts.abandoned > 0) filters.push({ id: 'abandoned', count: counts.abandoned })
    return filters
  })

  watch(sort, (next) => {
    persistFromHardcoverSort(next)
  })

  async function load(refresh = false) {
    if (refresh) refreshing.value = true
    else loading.value = true
    offline.value = false

    try {
      const response = await fetchHardcoverUnmatchedBooks(refresh)
      data.value = response
      const currentStillHasBooks = response.books.some((book) => matchesFilter(book, filter.value))
      if (!currentStillHasBooks) filter.value = defaultFilter(response.counts)
    } catch {
      offline.value = true
      if (data.value.state === 'unconfigured' || data.value.books.length === 0) {
        data.value = {
          ...EMPTY_RESPONSE,
          state: 'error',
          error: 'offline',
        }
      }
    } finally {
      loading.value = false
      refreshing.value = false
    }
  }

  function setFilter(next: FromHardcoverFilter) {
    filter.value = next
  }

  function setSort(next: FromHardcoverSort) {
    sort.value = next
  }

  function refresh() {
    return load(true)
  }

  onMounted(() => {
    void load(false)
  })

  return {
    data,
    books,
    loading,
    refreshing,
    filter,
    sort,
    offline,
    visibleFilters,
    setFilter,
    setSort,
    refresh,
    reload: () => load(false),
  }
}

function matchesFilter(book: HardcoverUnmatchedBook, selected: FromHardcoverFilter): boolean {
  return selected === 'all' || book.status === selected
}
