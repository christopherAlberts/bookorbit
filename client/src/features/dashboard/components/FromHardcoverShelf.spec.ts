import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref, type Ref } from 'vue'
import type { HardcoverUnmatchedBook, HardcoverUnmatchedBooksResponse } from '@bookorbit/types'

import { i18n } from '@/i18n'
import en from '@/locales/en.json'
import FromHardcoverShelf from './FromHardcoverShelf.vue'

type FilterId = 'all' | 'want_to_read' | 'reading' | 'read' | 'on_hold' | 'abandoned'

const mocks = vi.hoisted(() => {
  return {
    data: null as unknown as Ref<HardcoverUnmatchedBooksResponse>,
    books: null as unknown as Ref<HardcoverUnmatchedBook[]>,
    loading: null as unknown as Ref<boolean>,
    refreshing: null as unknown as Ref<boolean>,
    filter: null as unknown as Ref<FilterId>,
    offline: null as unknown as Ref<boolean>,
    visibleFilters: null as unknown as Ref<Array<{ id: FilterId; count: number }>>,
    setFilter: vi.fn<(next: FilterId) => void>(),
    refresh: vi.fn<() => Promise<void>>(),
  }
})

vi.mock('../composables/useFromHardcoverShelf', () => ({
  useFromHardcoverShelf: () => ({
    data: mocks.data,
    books: mocks.books,
    loading: mocks.loading,
    refreshing: mocks.refreshing,
    filter: mocks.filter,
    offline: mocks.offline,
    visibleFilters: mocks.visibleFilters,
    setFilter: mocks.setFilter,
    refresh: mocks.refresh,
  }),
}))

const push = vi.fn<(to: { name: string }) => Promise<void>>()
vi.mock('vue-router', () => ({
  useRouter: () => ({ push }),
}))

function seedReadyState() {
  const book: HardcoverUnmatchedBook = {
    hardcoverBookId: 1,
    hardcoverUserBookId: 10,
    title: 'Wanted Book',
    authors: ['Ada Lovelace'],
    coverUrl: 'https://covers.example/wanted.jpg',
    status: 'want_to_read',
    rating: 4,
    releaseYear: 2020,
    slug: 'wanted-book',
    url: 'https://hardcover.app/books/wanted-book',
  }
  mocks.data = ref({
    state: 'ready',
    books: [book],
    counts: { all: 1, want_to_read: 1, reading: 0, read: 0, on_hold: 0, abandoned: 0 },
    cachedAt: '2026-03-23T00:00:00.000Z',
    stale: false,
    error: null,
  })
  mocks.books = ref([book])
  mocks.loading = ref(false)
  mocks.refreshing = ref(false)
  mocks.filter = ref('want_to_read')
  mocks.offline = ref(false)
  mocks.visibleFilters = ref([
    { id: 'all', count: 1 },
    { id: 'want_to_read', count: 1 },
    { id: 'reading', count: 0 },
    { id: 'read', count: 0 },
  ])
  mocks.setFilter.mockImplementation((next) => {
    mocks.filter.value = next
  })
}

describe('FromHardcoverShelf', () => {
  beforeEach(() => {
    push.mockReset()
    mocks.setFilter.mockClear()
    mocks.refresh.mockReset()
    seedReadyState()
  })

  it('renders Hardcover cards that open in a new tab', async () => {
    const wrapper = mount(FromHardcoverShelf, {
      props: { title: en.dashboard.settings.shelfNames.fromHardcover },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    const link = wrapper.get('a[href="https://hardcover.app/books/wanted-book"]')
    expect(link.attributes('target')).toBe('_blank')
    expect(link.attributes('rel')).toBe('noopener noreferrer')
    expect(wrapper.text()).toContain('Wanted Book')
    expect(wrapper.text()).toContain('Ada Lovelace')
    expect(wrapper.text()).toContain(en.dashboard.fromHardcover.status.want_to_read)
  })

  it('shows a connect prompt when Hardcover is unconfigured', async () => {
    mocks.data.value = {
      state: 'unconfigured',
      books: [],
      counts: { all: 0, want_to_read: 0, reading: 0, read: 0, on_hold: 0, abandoned: 0 },
      cachedAt: null,
      stale: false,
      error: null,
    }
    mocks.books.value = []

    const wrapper = mount(FromHardcoverShelf, {
      props: { title: en.dashboard.settings.shelfNames.fromHardcover },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    expect(wrapper.text()).toContain(en.dashboard.fromHardcover.empty.unconfigured)
    const connectButton = wrapper.findAll('button').find((button) => button.text().includes(en.dashboard.fromHardcover.connect))
    expect(connectButton).toBeTruthy()
    await connectButton!.trigger('click')
    expect(push).toHaveBeenCalledWith({ name: 'settings-hardcover' })
  })

  it('invokes refresh from the header button', async () => {
    mocks.refresh.mockResolvedValue(undefined)
    const wrapper = mount(FromHardcoverShelf, {
      props: { title: en.dashboard.settings.shelfNames.fromHardcover },
      global: { plugins: [i18n] },
    })
    await flushPromises()

    const refreshButton = wrapper.findAll('button').find((button) => button.attributes('aria-label') === en.dashboard.fromHardcover.refresh)
    expect(refreshButton).toBeTruthy()
    await refreshButton!.trigger('click')
    expect(mocks.refresh).toHaveBeenCalled()
  })
})
