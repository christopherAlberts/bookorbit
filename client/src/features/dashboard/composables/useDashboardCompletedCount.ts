import { onMounted, ref } from 'vue'
import type { DashboardCompletedCountResponse } from '@bookorbit/types'
import { fetchCompletedCount } from '../api/dashboard-completed.api'

export function useDashboardCompletedCount() {
  const summary = ref<DashboardCompletedCountResponse | null>(null)
  const count = ref<number | null>(null)
  const loading = ref(false)
  const error = ref(false)

  async function load() {
    loading.value = true
    error.value = false
    try {
      const result = await fetchCompletedCount()
      summary.value = result
      count.value = result.count
    } catch {
      error.value = true
      summary.value = null
      count.value = null
    } finally {
      loading.value = false
    }
  }

  onMounted(() => {
    void load()
  })

  return { summary, count, loading, error, reload: load }
}
