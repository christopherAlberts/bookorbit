import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSeekHistory } from '../useSeekHistory'

const BOOK_ID = 42
const STORAGE_KEY = `audiobook:seek-history:${BOOK_ID}`

describe('useSeekHistory', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-09-01T10:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    localStorage.clear()
  })

  it('starts empty when nothing is stored', () => {
    const history = useSeekHistory(BOOK_ID)
    expect(history.canUndo.value).toBe(false)
    expect(history.lastEntry.value).toBeNull()
    expect(history.entries.value).toEqual([])
  })

  it('loads and validates persisted entries from localStorage', () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([
        {
          absoluteSeconds: 754,
          assetId: 'aud_a',
          positionInFile: 120,
          chapterTitle: 'Chapter 2',
          recordedAt: 1,
        },
        { absoluteSeconds: 'bad', assetId: 'x' },
        {
          absoluteSeconds: 900,
          assetId: 'aud_b',
          positionInFile: 10,
          chapterTitle: null,
          recordedAt: 2,
        },
      ]),
    )

    const history = useSeekHistory(BOOK_ID)
    expect(history.entries.value).toHaveLength(2)
    expect(history.lastEntry.value).toMatchObject({
      absoluteSeconds: 900,
      assetId: 'aud_b',
      chapterTitle: null,
    })
    expect(history.canUndo.value).toBe(true)
  })

  it('records a seek only when the jump exceeds the threshold', () => {
    const history = useSeekHistory(BOOK_ID, { minJumpSeconds: 10 })

    expect(
      history.recordBeforeSeek({
        fromAbsoluteSeconds: 100,
        toAbsoluteSeconds: 108,
        assetId: 'aud_a',
        positionInFile: 100,
      }),
    ).toBe(false)
    expect(history.canUndo.value).toBe(false)

    expect(
      history.recordBeforeSeek({
        fromAbsoluteSeconds: 100,
        toAbsoluteSeconds: 0,
        assetId: 'aud_a',
        positionInFile: 100,
        chapterTitle: 'Chapter 1',
      }),
    ).toBe(true)

    expect(history.lastEntry.value).toMatchObject({
      absoluteSeconds: 100,
      assetId: 'aud_a',
      positionInFile: 100,
      chapterTitle: 'Chapter 1',
      recordedAt: Date.now(),
    })
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toHaveLength(1)
  })

  it('caps the stack and collapses near-duplicate tops', () => {
    const history = useSeekHistory(BOOK_ID, { maxEntries: 3, minJumpSeconds: 1 })

    for (let i = 0; i < 5; i++) {
      history.recordBeforeSeek({
        fromAbsoluteSeconds: i * 60,
        toAbsoluteSeconds: i * 60 + 30,
        assetId: 'aud_a',
        positionInFile: i * 60,
      })
    }
    expect(history.entries.value.map((e) => e.absoluteSeconds)).toEqual([120, 180, 240])

    history.push({
      absoluteSeconds: 240.4,
      assetId: 'aud_a',
      positionInFile: 240.4,
      chapterTitle: null,
    })
    expect(history.entries.value).toHaveLength(3)
    expect(history.lastEntry.value?.absoluteSeconds).toBe(240.4)
  })

  it('pops the last entry and supports toggle via swapWith', () => {
    const history = useSeekHistory(BOOK_ID, { minJumpSeconds: 1 })
    history.recordBeforeSeek({
      fromAbsoluteSeconds: 754,
      toAbsoluteSeconds: 0,
      assetId: 'aud_a',
      positionInFile: 754,
      chapterTitle: 'Mid chapter',
    })

    const restored = history.pop({
      absoluteSeconds: 0,
      assetId: 'aud_a',
      positionInFile: 0,
      chapterTitle: null,
    })
    expect(restored).toMatchObject({ absoluteSeconds: 754, chapterTitle: 'Mid chapter' })
    expect(history.lastEntry.value).toMatchObject({ absoluteSeconds: 0 })

    const toggled = history.pop({
      absoluteSeconds: 754,
      assetId: 'aud_a',
      positionInFile: 754,
      chapterTitle: 'Mid chapter',
    })
    expect(toggled).toMatchObject({ absoluteSeconds: 0 })
    expect(history.lastEntry.value).toMatchObject({ absoluteSeconds: 754 })
  })

  it('clears history and removes the storage key', () => {
    const history = useSeekHistory(BOOK_ID, { minJumpSeconds: 1 })
    history.recordBeforeSeek({
      fromAbsoluteSeconds: 50,
      toAbsoluteSeconds: 0,
      assetId: 'aud_a',
      positionInFile: 50,
    })
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull()

    history.clear()
    expect(history.canUndo.value).toBe(false)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('ignores corrupt localStorage payloads', () => {
    localStorage.setItem(STORAGE_KEY, '{not-json')
    const history = useSeekHistory(BOOK_ID)
    expect(history.entries.value).toEqual([])
  })
})
