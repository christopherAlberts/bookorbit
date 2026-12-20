import type { DashboardCompletedCountResponse } from '@bookorbit/types'
import { api } from '@/lib/api'

/** True completed total for the dashboard header; not capped by shelf limits. */
export async function fetchCompletedCount(): Promise<DashboardCompletedCountResponse> {
  const response = await api('/api/v1/dashboard/completed-count')
  if (!response.ok) throw new Error('Dashboard completed count failed')
  return (await response.json()) as DashboardCompletedCountResponse
}
