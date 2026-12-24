import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

describe('offline-wake-lock', () => {
  let releaseFn: ReturnType<typeof vi.fn>
  let addEventListenerSpy: ReturnType<typeof vi.fn>
  let requestFn: ReturnType<typeof vi.fn>
  let docAddEventListenerSpy: ReturnType<typeof vi.spyOn>
  let docRemoveEventListenerSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.resetModules()
    vi.restoreAllMocks()
    releaseFn = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
    addEventListenerSpy = vi.fn<(type: string, listener: EventListenerOrEventListenerObject) => void>()
    requestFn = vi
      .fn<() => Promise<{ release: typeof releaseFn; addEventListener: typeof addEventListenerSpy; released?: boolean }>>()
      .mockResolvedValue({
        release: releaseFn,
        addEventListener: addEventListenerSpy,
        released: false,
      })

    Object.defineProperty(navigator, 'wakeLock', {
      value: { request: requestFn },
      writable: true,
      configurable: true,
    })
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      writable: true,
      configurable: true,
    })

    docAddEventListenerSpy = vi.spyOn(document, 'addEventListener')
    docRemoveEventListenerSpy = vi.spyOn(document, 'removeEventListener')
  })

  afterEach(async () => {
    const { resetOfflineSaveWakeLockForTests } = await import('../offline-wake-lock')
    resetOfflineSaveWakeLockForTests()
    vi.restoreAllMocks()
  })

  it('acquires a screen wake lock when a save starts', async () => {
    const { acquireOfflineSaveWakeLock, releaseOfflineSaveWakeLock } = await import('../offline-wake-lock')
    await acquireOfflineSaveWakeLock()
    expect(requestFn).toHaveBeenCalledWith('screen')
    expect(docAddEventListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    releaseOfflineSaveWakeLock()
    expect(releaseFn).toHaveBeenCalled()
    expect(docRemoveEventListenerSpy).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
  })

  it('re-acquires on visibilitychange when a save is still active', async () => {
    const { acquireOfflineSaveWakeLock, releaseOfflineSaveWakeLock } = await import('../offline-wake-lock')
    await acquireOfflineSaveWakeLock()
    const handler = docAddEventListenerSpy.mock.calls.find((call: unknown[]) => call[0] === 'visibilitychange')?.[1] as () => void
    expect(handler).toBeTypeOf('function')

    requestFn.mockClear()
    // Simulate browser releasing the lock while backgrounded.
    const releaseListener = addEventListenerSpy.mock.calls.find((call: unknown[]) => call[0] === 'release')?.[1] as () => void
    releaseListener?.()

    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      writable: true,
      configurable: true,
    })
    handler()
    await vi.waitFor(() => expect(requestFn).toHaveBeenCalledWith('screen'))
    releaseOfflineSaveWakeLock()
  })

  it('falls back when wakeLock API is missing', async () => {
    Object.defineProperty(navigator, 'wakeLock', {
      value: undefined,
      writable: true,
      configurable: true,
    })
    const { acquireOfflineSaveWakeLock, releaseOfflineSaveWakeLock } = await import('../offline-wake-lock')
    await expect(acquireOfflineSaveWakeLock()).resolves.toBeUndefined()
    expect(() => releaseOfflineSaveWakeLock()).not.toThrow()
  })

  it('falls back when wake lock request is rejected', async () => {
    requestFn.mockRejectedValueOnce(new Error('NotAllowedError'))
    const { acquireOfflineSaveWakeLock, releaseOfflineSaveWakeLock } = await import('../offline-wake-lock')
    await expect(acquireOfflineSaveWakeLock()).resolves.toBeUndefined()
    expect(() => releaseOfflineSaveWakeLock()).not.toThrow()
  })

  it('keeps the lock until the last nested session ends', async () => {
    const { acquireOfflineSaveWakeLock, releaseOfflineSaveWakeLock } = await import('../offline-wake-lock')
    await acquireOfflineSaveWakeLock()
    await acquireOfflineSaveWakeLock()
    releaseOfflineSaveWakeLock()
    expect(releaseFn).not.toHaveBeenCalled()
    releaseOfflineSaveWakeLock()
    expect(releaseFn).toHaveBeenCalled()
  })
})
