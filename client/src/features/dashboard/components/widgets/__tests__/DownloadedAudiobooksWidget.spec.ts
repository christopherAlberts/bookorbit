import { describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'

const mocks = vi.hoisted(() => ({
  data: null as unknown as ReturnType<typeof ref<{ count: number; bytesUsed: number }>>,
  loading: null as unknown as ReturnType<typeof ref<boolean>>,
  error: null as unknown as ReturnType<typeof ref<boolean>>,
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    t: (key: string, params?: { count?: number; size?: string }) => {
      if (params?.count !== undefined) return `${key}:${params.count}`
      if (params?.size !== undefined) return `${key}:${params.size}`
      return key
    },
  }),
}))

vi.mock('@/lib/formatting', () => ({
  formatBytes: (value: number) => `${value}B`,
}))

vi.mock('../../../composables/useDownloadedAudiobooksWidget', () => ({
  useDownloadedAudiobooksWidget: () => ({
    data: mocks.data,
    loading: mocks.loading,
    error: mocks.error,
  }),
}))

const { default: DownloadedAudiobooksWidget } = await import('../DownloadedAudiobooksWidget.vue')

describe('DownloadedAudiobooksWidget', () => {
  it('renders the local download count, storage used, and emits scroll-to-shelf', async () => {
    mocks.data = ref({ count: 3, bytesUsed: 12_582_912 })
    mocks.loading = ref(false)
    mocks.error = ref(false)

    const wrapper = mount(DownloadedAudiobooksWidget)
    await flushPromises()

    const button = wrapper.get('[data-testid="downloaded-audiobooks-widget"]')
    expect(button.text()).toContain('3')
    expect(button.text()).toContain('dashboard.widgets.downloadedAudiobooks.label:3')
    expect(button.text()).toContain('dashboard.widgets.downloadedAudiobooks.storageUsed:12582912B')
    expect(button.text()).toContain('dashboard.widgets.downloadedAudiobooks.hint')
    expect(button.classes().join(' ')).toContain('overflow-hidden')
    expect(button.classes().join(' ')).toContain('min-h-0')

    await button.trigger('click')
    expect(wrapper.emitted('scrollToShelf')).toHaveLength(1)
  })
})
