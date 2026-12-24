import { beforeEach, describe, expect, it, vi } from 'vitest'

describe('offline-persist-storage', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  it('does not call persist() when storage is already persisted', async () => {
    const persisted = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)
    const persist = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)
    vi.stubGlobal('navigator', { storage: { persisted, persist } })

    const { requestPersistentStorage } = await import('../offline-persist-storage')
    await expect(requestPersistentStorage()).resolves.toBe(true)
    expect(persisted).toHaveBeenCalledTimes(1)
    expect(persist).not.toHaveBeenCalled()
  })

  it('calls persist() once when storage is not yet persisted', async () => {
    const persisted = vi.fn<() => Promise<boolean>>().mockResolvedValue(false)
    const persist = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)
    vi.stubGlobal('navigator', { storage: { persisted, persist } })

    const { requestPersistentStorage } = await import('../offline-persist-storage')
    await expect(requestPersistentStorage()).resolves.toBe(true)
    expect(persisted).toHaveBeenCalledTimes(1)
    expect(persist).toHaveBeenCalledTimes(1)
  })

  it('resolves safely when navigator.storage / persist is unsupported', async () => {
    vi.stubGlobal('navigator', {})
    const { requestPersistentStorage } = await import('../offline-persist-storage')
    await expect(requestPersistentStorage()).resolves.toBe(false)

    vi.stubGlobal('navigator', { storage: {} })
    vi.resetModules()
    const again = await import('../offline-persist-storage')
    await expect(again.requestPersistentStorage()).resolves.toBe(false)
  })

  it('swallows rejected or throwing persisted() / persist() without surfacing errors', async () => {
    const persistedThrow = vi.fn<() => Promise<boolean>>().mockRejectedValue(new Error('persisted failed'))
    const persist = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)
    vi.stubGlobal('navigator', { storage: { persisted: persistedThrow, persist } })

    const { requestPersistentStorage } = await import('../offline-persist-storage')
    await expect(requestPersistentStorage()).resolves.toBe(false)
    expect(persist).not.toHaveBeenCalled()

    const persisted = vi.fn<() => Promise<boolean>>().mockResolvedValue(false)
    const persistReject = vi.fn<() => Promise<boolean>>().mockRejectedValue(new Error('NotAllowedError'))
    vi.stubGlobal('navigator', { storage: { persisted, persist: persistReject } })
    vi.resetModules()
    const again = await import('../offline-persist-storage')
    await expect(again.requestPersistentStorage()).resolves.toBe(false)
    expect(persistReject).toHaveBeenCalledTimes(1)
  })

  it('kickOffPersistentStorageRequest never throws even when persist rejects', async () => {
    const persist = vi.fn<() => Promise<boolean>>().mockRejectedValue(new Error('denied'))
    vi.stubGlobal('navigator', {
      storage: {
        persisted: vi.fn<() => Promise<boolean>>().mockResolvedValue(false),
        persist,
      },
    })

    const { kickOffPersistentStorageRequest } = await import('../offline-persist-storage')
    expect(() => kickOffPersistentStorageRequest()).not.toThrow()
    await vi.waitFor(() => expect(persist).toHaveBeenCalledTimes(1))
  })
})
