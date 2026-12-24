import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<Response>>())

vi.mock('@/lib/api', () => ({
  api: apiMock,
}))

import { fetchCompletedCount } from '../dashboard-completed.api'

const summary = {
  count: 92,
  localCount: 21,
  localListenedCount: 2,
  localReadCount: 19,
  hardcoverOnlyCount: 71,
  hardcoverState: 'ready' as const,
}

describe('fetchCompletedCount', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  it('requests the completed-count endpoint and returns the completed summary payload', async () => {
    apiMock.mockResolvedValue({
      ok: true,
      json: async () => summary,
    } as Response)

    await expect(fetchCompletedCount()).resolves.toEqual(summary)
    expect(apiMock).toHaveBeenCalledWith('/api/v1/dashboard/completed-count')
  })

  it('throws when the request fails', async () => {
    apiMock.mockResolvedValue({ ok: false } as Response)
    await expect(fetchCompletedCount()).rejects.toThrow('Dashboard completed count failed')
  })
})
