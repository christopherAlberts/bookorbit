import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick } from 'vue'
import { mount } from '@vue/test-utils'

const recordsRef = vi.hoisted(() => ({ value: [] as unknown[] }))

vi.mock('@/features/auth/composables/useAuth', () => ({
  useAuth: () => ({ user: { value: { id: 7 } } }),
}))

vi.mock('@/features/library/composables/useLibraries', () => ({
  useLibraries: () => ({ libraries: { value: [] } }),
}))

vi.mock('../offline-storage', () => ({
  cancelOfflineDownload: vi.fn<() => Promise<void>>(),
  getOfflineRecord: vi.fn<() => Promise<unknown>>(),
  getOfflineStorageSummary: vi.fn<() => Promise<{ bookCount: number; bytesUsed: number }>>(async () => ({ bookCount: 1, bytesUsed: 100 })),
  isOfflineDownloadActive: vi.fn<(bookId: number) => boolean>((bookId) => bookId === 1),
  listDeviceOfflineBooks: vi.fn<() => Promise<unknown[]>>(async () => recordsRef.value),
  listDeviceReadyOfflineBooks: vi.fn<() => Promise<unknown[]>>(async () =>
    recordsRef.value.filter(
      (row): row is { status: string } => typeof row === 'object' && row != null && (row as { status?: string }).status === 'ready',
    ),
  ),
  onOfflineDownloadProgress: vi.fn<() => () => void>(() => () => undefined),
  removeOfflineAudiobook: vi.fn<() => Promise<void>>(),
  resumeOfflineAudiobookFromRecord: vi.fn<() => Promise<unknown>>(),
  saveAudiobookOffline: vi.fn<() => Promise<unknown>>(),
  bindOfflineDownloadAutoResume: vi.fn<() => () => void>(() => () => undefined),
}))

vi.mock('../offline-sync', () => ({
  bindOfflineSyncFlush: vi.fn<() => () => void>(() => () => undefined),
  flushOfflineSyncQueues: vi.fn<() => Promise<void>>(async () => undefined),
}))

describe('useOfflineAudiobooks downloads state', () => {
  beforeEach(() => {
    recordsRef.value = [
      {
        bookId: 1,
        status: 'downloading',
        downloadPhase: 'downloading',
        progress: 40,
        bytesDownloaded: 40,
        bytesTotal: 100,
        passwordProtected: false,
      },
      {
        bookId: 2,
        status: 'downloading',
        downloadPhase: 'paused',
        progress: 20,
        bytesDownloaded: 20,
        bytesTotal: 100,
        passwordProtected: false,
      },
      {
        bookId: 3,
        status: 'ready',
        downloadPhase: null,
        progress: 100,
        bytesDownloaded: 50,
        bytesTotal: 50,
        passwordProtected: false,
      },
      {
        bookId: 4,
        status: 'error',
        downloadPhase: 'failed',
        progress: 10,
        bytesDownloaded: 10,
        bytesTotal: 100,
        passwordProtected: false,
      },
    ]
    vi.resetModules()
  })

  it('exposes in-progress downloads separately from saved offline books', async () => {
    const { useOfflineAudiobooks } = await import('../useOfflineAudiobooks')
    const Host = defineComponent({
      setup() {
        return useOfflineAudiobooks()
      },
      template: '<div />',
    })
    const wrapper = mount(Host)
    await nextTick()
    await vi.waitFor(() => expect(wrapper.vm.inProgressDownloads.length).toBe(3))
    expect(wrapper.vm.activeDownloadCount).toBe(3)
    expect(wrapper.vm.savedOfflineBooks.map((row: { bookId: number }) => row.bookId)).toEqual([3])
    expect(wrapper.vm.isDownloading(1)).toBe(true)
    expect(wrapper.vm.isDownloading(2)).toBe(true)
    expect(wrapper.vm.isReady(3)).toBe(true)
    wrapper.unmount()
  })
})
