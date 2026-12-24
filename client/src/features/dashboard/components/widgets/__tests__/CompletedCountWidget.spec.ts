import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'

import type { DashboardCompletedCountResponse } from '@bookorbit/types'

const mocks = vi.hoisted(() => ({
  data: null as unknown as ReturnType<typeof ref<DashboardCompletedCountResponse | null>>,
  loading: null as unknown as ReturnType<typeof ref<boolean>>,
  error: null as unknown as ReturnType<typeof ref<boolean>>,
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: Record<string, number>) => {
      if (!params) return key
      return `${key}:${Object.entries(params)
        .map(([name, value]) => `${name}=${value}`)
        .join(',')}`
    },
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

function completedSummary(overrides: Partial<DashboardCompletedCountResponse> = {}): DashboardCompletedCountResponse {
  return {
    count: 18,
    localCount: 18,
    localListenedCount: 2,
    localReadCount: 16,
    hardcoverOnlyCount: 0,
    hardcoverState: 'unconfigured',
    ...overrides,
  }
}

describe('CompletedCountWidget', () => {
  it('renders the completed count with an emerald accent and emits scroll-to-shelf', async () => {
    mocks.data = ref(completedSummary())
    mocks.loading = ref(false)
    mocks.error = ref(false)

    const wrapper = mount(CompletedCountWidget)
    await flushPromises()

    const button = wrapper.get('[data-testid="completed-count-widget"]')
    expect(button.text()).toContain('18')
    expect(button.text()).toContain('dashboard.widgets.completed.label:count=18')
    expect(button.text()).toContain('dashboard.widgets.completed.hint')
    expect(button.classes().join(' ')).toContain('hover:bg-emerald-500/5')
    expect(button.classes().join(' ')).toContain('overflow-hidden')

    await button.trigger('click')
    expect(wrapper.emitted('scrollToShelf')).toHaveLength(1)
  })

  it('shows a visible local / listened / Hardcover-only breakdown when Hardcover is ready', async () => {
    mocks.data = ref(
      completedSummary({
        count: 92,
        localCount: 21,
        localListenedCount: 2,
        localReadCount: 19,
        hardcoverOnlyCount: 71,
        hardcoverState: 'ready',
      }),
    )
    mocks.loading = ref(false)
    mocks.error = ref(false)

    const wrapper = mount(CompletedCountWidget)
    await flushPromises()

    const breakdown = wrapper.get('[data-testid="completed-count-breakdown"]')
    expect(breakdown.text()).toContain('dashboard.widgets.completed.localCount:count=21')
    expect(breakdown.text()).toContain('dashboard.widgets.completed.localListened:count=2')
    expect(breakdown.text()).toContain('dashboard.widgets.completed.hardcoverOnly:count=71')
    expect(wrapper.text()).not.toContain('dashboard.widgets.completed.hint')
  })

  it('shows a loading placeholder while the count is fetching', () => {
    mocks.data = ref(null)
    mocks.loading = ref(true)
    mocks.error = ref(false)

    const wrapper = mount(CompletedCountWidget)
    expect(wrapper.find('.animate-pulse').exists()).toBe(true)
  })
})
