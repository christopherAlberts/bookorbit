import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<Response>>())

vi.mock('@/lib/api', () => ({
  api: apiMock,
}))

import { fetchCompletedCount } from '../dashboard-completed.api'

describe('fetchCompletedCount', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  it('requests the completed-count endpoint and returns the count payload', async () => {
    apiMock.mockResolvedValue({
      ok: true,
      json: async () => ({ count: 17 }),
    } as Response)

    await expect(fetchCompletedCount()).resolves.toEqual({ count: 17 })
    expect(apiMock).toHaveBeenCalledWith('/api/v1/dashboard/completed-count')
  })

  it('throws when the request fails', async () => {
    apiMock.mockResolvedValue({ ok: false } as Response)
    await expect(fetchCompletedCount()).rejects.toThrow('Dashboard completed count failed')
  })
})
