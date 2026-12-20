import { onMounted, ref } from 'vue'
import { fetchCompletedCount } from '../api/dashboard-completed.api'

export function useDashboardCompletedCount() {
  const count = ref<number | null>(null)
  const loading = ref(false)
  const error = ref(false)

  async function load() {
    loading.value = true
    error.value = false
    try {
      const result = await fetchCompletedCount()
      count.value = result.count
    } catch {
      error.value = true
      count.value = null
    } finally {
      loading.value = false
    }
  }

  onMounted(() => {
    void load()
  })

  return { count, loading, error, reload: load }
}
