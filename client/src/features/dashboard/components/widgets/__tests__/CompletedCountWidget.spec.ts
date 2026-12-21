import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'

const mocks = vi.hoisted(() => ({
  data: null as unknown as ReturnType<typeof ref<{ count: number } | null>>,
  loading: null as unknown as ReturnType<typeof ref<boolean>>,
  error: null as unknown as ReturnType<typeof ref<boolean>>,
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: { count?: number }) => (params?.count !== undefined ? `${key}:${params.count}` : key),
  }),
}))

vi.mock('../../../composables/useCompletedCountWidget', () => ({
  useCompletedCountWidget: () => ({
    data: mocks.data,
    loading: mocks.loading,
    error: mocks.error,
  }),
}))

const { default: CompletedCountWidget } = await import('../CompletedCountWidget.vue')

describe('CompletedCountWidget', () => {
  it('renders the completed count with an emerald accent and emits scroll-to-shelf', async () => {
    mocks.data = ref({ count: 18 })
    mocks.loading = ref(false)
    mocks.error = ref(false)

    const wrapper = mount(CompletedCountWidget)
    await flushPromises()

    const button = wrapper.get('[data-testid="completed-count-widget"]')
    expect(button.text()).toContain('18')
    expect(button.text()).toContain('dashboard.widgets.completed.label:18')
    expect(button.classes().join(' ')).toContain('hover:bg-emerald-500/5')

    await button.trigger('click')
    expect(wrapper.emitted('scrollToShelf')).toHaveLength(1)
  })

  it('shows a loading placeholder while the count is fetching', () => {
    mocks.data = ref(null)
    mocks.loading = ref(true)
    mocks.error = ref(false)

    const wrapper = mount(CompletedCountWidget)
    expect(wrapper.find('.animate-pulse').exists()).toBe(true)
  })
})
