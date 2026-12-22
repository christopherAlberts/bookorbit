import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useListeningHistory } from '../useListeningHistory'

const apiMock = vi.hoisted(() => vi.fn<(url: string, init?: RequestInit) => Promise<unknown>>())

vi.mock('@/lib/api', () => ({
  api: apiMock,
}))

const BOOK_ID = 42
const ASSET_ID = 'aud_11111111-1111-4111-8111-111111111111'

function jsonResponse(body: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: () => Promise.resolve(body),
  }
}

describe('useListeningHistory', () => {
  beforeEach(() => {
    apiMock.mockReset()
  })

  it('loads history newest-first from the API', async () => {
    apiMock.mockResolvedValueOnce(
      jsonResponse([
        {
          id: 2,
          bookId: BOOK_ID,
          assetId: ASSET_ID,
          positionMs: 12_000,
          absolutePositionMs: 12_000,
          percentage: 20,
          chapterTitle: 'Chapter 2',
          eventType: 'paused',
          createdAt: '2026-02-02T10:00:00.000Z',
        },
      ]),
    )

    const history = useListeningHistory(BOOK_ID)
    await history.load()

    expect(apiMock).toHaveBeenCalledWith(`/api/v1/audiobooks/${BOOK_ID}/listening-history`)
    expect(history.entries.value).toHaveLength(1)
    expect(history.entries.value[0]?.eventType).toBe('paused')
    expect(history.hasEntries.value).toBe(true)
  })

  it('posts before_seek entries and prepends the created row', async () => {
    apiMock.mockResolvedValueOnce(
      jsonResponse({
        id: 9,
        bookId: BOOK_ID,
        assetId: ASSET_ID,
        positionMs: 30_000,
        absolutePositionMs: 30_000,
        percentage: 40,
        chapterTitle: 'Chapter 1',
        eventType: 'before_seek',
        createdAt: '2026-02-02T11:00:00.000Z',
      }),
    )

    const history = useListeningHistory(BOOK_ID)
    history.recordBeforeSeek({
      assetId: ASSET_ID,
      positionSeconds: 30,
      absoluteSeconds: 30,
      percentage: 40,
      chapterTitle: 'Chapter 1',
    })

    await vi.waitFor(() => expect(history.entries.value).toHaveLength(1))

    expect(apiMock).toHaveBeenCalledWith(`/api/v1/audiobooks/${BOOK_ID}/listening-history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assetId: ASSET_ID,
        positionMs: 30_000,
        absolutePositionMs: 30_000,
        percentage: 40,
        chapterTitle: 'Chapter 1',
        eventType: 'before_seek',
      }),
    })
    expect(history.entries.value[0]?.id).toBe(9)
  })

  it('skips pause logs when the position barely moved', async () => {
    apiMock.mockResolvedValueOnce(
      jsonResponse([
        {
          id: 1,
          bookId: BOOK_ID,
          assetId: ASSET_ID,
          positionMs: 60_000,
          absolutePositionMs: 60_000,
          percentage: 50,
          chapterTitle: null,
          eventType: 'checkpoint',
          createdAt: '2026-02-02T12:00:00.000Z',
        },
      ]),
    )

    const history = useListeningHistory(BOOK_ID)
    await history.load()
    history.recordPaused({
      assetId: ASSET_ID,
      positionSeconds: 65,
      absoluteSeconds: 65,
      percentage: 52,
      chapterTitle: null,
    })

    await Promise.resolve()
    expect(apiMock).toHaveBeenCalledTimes(1)
  })
})
