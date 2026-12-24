import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'

import type { DashboardCompletedCountResponse } from '@bookorbit/types'

const fetchCompletedCount = vi.hoisted(() => vi.fn<() => Promise<DashboardCompletedCountResponse>>())

vi.mock('../../api/dashboard-completed.api', () => ({
  fetchCompletedCount,
}))

import { useDashboardCompletedCount } from '../useDashboardCompletedCount'

function summary(overrides: Partial<DashboardCompletedCountResponse> = {}): DashboardCompletedCountResponse {
  return {
    count: 12,
    localCount: 12,
    localListenedCount: 1,
    localReadCount: 11,
    hardcoverOnlyCount: 0,
    hardcoverState: 'unconfigured',
    ...overrides,
  }
}

function mountComposable() {
  let api!: ReturnType<typeof useDashboardCompletedCount>
  const Comp = defineComponent({
    setup() {
      api = useDashboardCompletedCount()
      return () => null
    },
  })
  const wrapper = mount(Comp)
  return { api, wrapper }
}

describe('useDashboardCompletedCount', () => {
  beforeEach(() => {
    fetchCompletedCount.mockReset()
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('loads the completed summary on mount', async () => {
    fetchCompletedCount.mockResolvedValue(summary({ count: 12 }))
    const { api, wrapper } = mountComposable()

    await flushPromises()

    expect(fetchCompletedCount).toHaveBeenCalledTimes(1)
    expect(api.count.value).toBe(12)
    expect(api.summary.value).toEqual(summary({ count: 12 }))
    expect(api.loading.value).toBe(false)
    expect(api.error.value).toBe(false)
    wrapper.unmount()
  })

  it('records an error without inventing a count when the request fails', async () => {
    fetchCompletedCount.mockRejectedValue(new Error('network'))
    const { api, wrapper } = mountComposable()

    await flushPromises()

    expect(api.count.value).toBeNull()
    expect(api.summary.value).toBeNull()
    expect(api.error.value).toBe(true)
    expect(api.loading.value).toBe(false)
    wrapper.unmount()
  })

  it('reloads the count on demand', async () => {
    fetchCompletedCount.mockResolvedValueOnce(summary({ count: 3 })).mockResolvedValueOnce(summary({ count: 9 }))
    const { api, wrapper } = mountComposable()
    await flushPromises()

    await api.reload()
    await flushPromises()

    expect(fetchCompletedCount).toHaveBeenCalledTimes(2)
    expect(api.count.value).toBe(9)
    wrapper.unmount()
  })
})
