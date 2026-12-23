import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'

const refresh = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
const dashboardSummary = ref({ bookCount: 2, bytesUsed: 4096 })

vi.mock('@/features/reader/audiobook/offline/useOfflineAudiobooks', () => ({
  useOfflineAudiobooks: () => ({
    dashboardSummary,
    refresh,
    loading: ref(false),
  }),
}))

describe('useDownloadedAudiobooksWidget', () => {
  beforeEach(() => {
    refresh.mockClear()
    dashboardSummary.value = { bookCount: 2, bytesUsed: 4096 }
  })

  it('exposes this-device download count and bytes used, hiding nothing from the filtered summary', async () => {
    const { useDownloadedAudiobooksWidget } = await import('../useDownloadedAudiobooksWidget')
    let result!: ReturnType<typeof useDownloadedAudiobooksWidget>
    mount({
      setup() {
        result = useDownloadedAudiobooksWidget()
        return () => null
      },
    })

    await Promise.resolve()
    expect(refresh).toHaveBeenCalled()
    expect(result.data.value).toEqual({ count: 2, bytesUsed: 4096 })
  })
})
