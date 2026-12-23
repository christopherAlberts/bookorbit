import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMock = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const db = vi.hoisted(() => ({
  upsertProgressByOperationId: vi.fn<(...args: unknown[]) => Promise<void>>(),
  enqueueListeningHistoryItem: vi.fn<(...args: unknown[]) => Promise<void>>(),
  listProgressQueue: vi.fn<(userId: number) => Promise<unknown[]>>(),
  listListeningHistoryQueue: vi.fn<(userId: number) => Promise<unknown[]>>(),
  deleteProgressItem: vi.fn<(id: string) => Promise<void>>(),
  deleteListeningHistoryItem: vi.fn<(id: string) => Promise<void>>(),
  updateProgressItem: vi.fn<(item: unknown) => Promise<void>>(),
  updateListeningHistoryItem: vi.fn<(item: unknown) => Promise<void>>(),
}))

vi.mock('@/lib/api', () => ({
  api: (...args: [string, RequestInit?]) => apiMock(...args),
}))

vi.mock('../offline-db', () => db)

vi.mock('@/lib/uuid', () => ({
  createUuid: () => 'uuid-1',
}))

describe('offline-sync', () => {
  beforeEach(() => {
    apiMock.mockReset()
    for (const value of Object.values(db)) value.mockReset()
    vi.resetModules()
  })

  it('queues progress checkpoints with capturedAt and operationId', async () => {
    const { queueOfflineProgress } = await import('../offline-sync')
    await queueOfflineProgress({
      userId: 7,
      bookId: 42,
      assetId: 'a1',
      positionMs: 1200,
      capturedAt: '2026-01-01T00:00:00.000Z',
      operationId: 'op-1',
      baseRevision: 3,
      manifestRevision: 'rev-1',
    })
    expect(db.upsertProgressByOperationId).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 7,
        bookId: 42,
        assetId: 'a1',
        positionMs: 1200,
        capturedAt: '2026-01-01T00:00:00.000Z',
        operationId: 'op-1',
        baseRevision: 3,
        manifestRevision: 'rev-1',
      }),
    )
  })

  it('flushes progress and listening-history queues on reconnect', async () => {
    db.listProgressQueue.mockResolvedValue([
      {
        id: 'p1',
        bookId: 42,
        userId: 7,
        assetId: 'a1',
        positionMs: 100,
        capturedAt: '2026-01-01T00:00:00.000Z',
        operationId: 'op-1',
        baseRevision: 1,
        manifestRevision: 'rev',
        createdAt: '2026-01-01T00:00:00.000Z',
        attempts: 0,
      },
    ])
    db.listListeningHistoryQueue.mockResolvedValue([
      {
        id: 'h1',
        bookId: 42,
        userId: 7,
        assetId: 'a1',
        positionMs: 100,
        absolutePositionMs: 100,
        percentage: 1,
        chapterTitle: null,
        eventType: 'checkpoint',
        createdAt: '2026-01-01T00:00:00.000Z',
        attempts: 0,
      },
    ])
    apiMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ id: 1 }) })

    const { flushOfflineSyncQueues, resetOfflineSyncState } = await import('../offline-sync')
    resetOfflineSyncState()
    await flushOfflineSyncQueues(7)

    expect(apiMock).toHaveBeenCalledWith('/api/v1/audiobooks/42/playback-state', expect.objectContaining({ method: 'PUT' }))
    expect(apiMock).toHaveBeenCalledWith('/api/v1/audiobooks/42/listening-history', expect.objectContaining({ method: 'POST' }))
    expect(db.deleteProgressItem).toHaveBeenCalledWith('p1')
    expect(db.deleteListeningHistoryItem).toHaveBeenCalledWith('h1')
  })

  it('keeps progress items for retry when the network fails', async () => {
    db.listProgressQueue.mockResolvedValue([
      {
        id: 'p1',
        bookId: 42,
        userId: 7,
        assetId: 'a1',
        positionMs: 100,
        capturedAt: '2026-01-01T00:00:00.000Z',
        operationId: 'op-1',
        baseRevision: 1,
        manifestRevision: 'rev',
        createdAt: '2026-01-01T00:00:00.000Z',
        attempts: 0,
      },
    ])
    db.listListeningHistoryQueue.mockResolvedValue([])
    apiMock.mockRejectedValue(new Error('offline'))

    const { flushOfflineSyncQueues, resetOfflineSyncState } = await import('../offline-sync')
    resetOfflineSyncState()
    await flushOfflineSyncQueues(7)

    expect(db.updateProgressItem).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1', attempts: 1 }))
    expect(db.deleteProgressItem).not.toHaveBeenCalled()
  })
})
