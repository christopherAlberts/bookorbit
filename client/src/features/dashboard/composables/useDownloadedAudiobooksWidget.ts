import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { DownloadedAudiobooksWidgetData } from '@bookorbit/types'
import { useOfflineAudiobooks } from '@/features/reader/audiobook/offline/useOfflineAudiobooks'

/**
 * Client-only dashboard widget: reads this device's offline audiobook list.
 * Never asks the server batch route (private-library books stay local and filtered).
 */
export function useDownloadedAudiobooksWidget() {
  const { dashboardSummary, refresh, loading: offlineLoading } = useOfflineAudiobooks()
  const data = computed<DownloadedAudiobooksWidgetData>(() => ({
    count: dashboardSummary.value.bookCount,
    bytesUsed: dashboardSummary.value.bytesUsed,
  }))
  const loading = ref(true)
  const error = ref(false)

  async function load() {
    loading.value = true
    error.value = false
    try {
      await refresh()
    } catch {
      error.value = true
    } finally {
      loading.value = false
    }
  }

  onMounted(() => {
    void load()
  })

  watch(offlineLoading, (value) => {
    if (!value && loading.value) loading.value = false
  })

  onUnmounted(() => {
    // useOfflineAudiobooks manages shared subscriptions
  })

  return { data, loading, error, refresh: load }
}
