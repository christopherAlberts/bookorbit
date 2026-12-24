import { computed, onMounted, onUnmounted, ref, shallowRef } from 'vue'
import type { AudiobookManifest, BookDetail, OfflineAudiobookRecord, OfflineAudiobookStorageSummary } from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { useLibraries } from '@/features/library/composables/useLibraries'
import {
  cancelOfflineDownload,
  getOfflineRecord,
  getOfflineStorageSummary,
  listDeviceOfflineBooks,
  listDeviceReadyOfflineBooks,
  onOfflineDownloadProgress,
  removeOfflineAudiobook,
  saveAudiobookOffline,
  type OfflineDownloadProgress,
} from './offline-storage'
import { bindOfflineSyncFlush, flushOfflineSyncQueues } from './offline-sync'

const records = shallowRef<OfflineAudiobookRecord[]>([])
const summary = ref<OfflineAudiobookStorageSummary>({ bookCount: 0, bytesUsed: 0 })
const loading = ref(false)
let hydratedUserId: number | null = null
let syncUnbind: (() => void) | null = null
let progressUnbind: (() => void) | null = null
let subscriberCount = 0

async function refreshForUser(userId: number): Promise<void> {
  loading.value = true
  try {
    records.value = await listDeviceOfflineBooks(userId)
    summary.value = await getOfflineStorageSummary(userId)
  } finally {
    loading.value = false
  }
}

function ensureSubscriptions(userId: number) {
  if (hydratedUserId === userId && syncUnbind && progressUnbind) return
  syncUnbind?.()
  progressUnbind?.()
  hydratedUserId = userId
  syncUnbind = bindOfflineSyncFlush(() => userId)
  progressUnbind = onOfflineDownloadProgress((update: OfflineDownloadProgress) => {
    const current = records.value
    const index = current.findIndex((row) => row.bookId === update.bookId)
    if (index >= 0) {
      const next = current.slice()
      const prev = next[index]!
      next[index] = {
        ...prev,
        status: update.status,
        progress: update.progress,
        bytesDownloaded: update.bytesDownloaded,
        bytesTotal: update.bytesTotal,
        errorMessage: update.errorMessage !== undefined ? update.errorMessage : prev.errorMessage,
      }
      records.value = next
      summary.value = {
        bookCount: next.filter((book) => book.status === 'ready').length,
        bytesUsed: next
          .filter((book) => book.status === 'ready' || book.status === 'downloading')
          .reduce((sum, book) => sum + Math.max(0, book.bytesDownloaded), 0),
      }
    }

    // Terminal states re-read IndexedDB so cancelled/error cleanup and ready cards stay authoritative.
    if (update.status === 'ready' || update.status === 'error' || update.status === 'cancelled' || index < 0) {
      void refreshForUser(userId)
    }
  })
  void refreshForUser(userId)
  void flushOfflineSyncQueues(userId)
}

/**
 * Per-device offline audiobook state. Shared across callers on this page.
 * Dashboard shelf/widget and book detail all read the same IndexedDB-backed list.
 */
export function useOfflineAudiobooks() {
  const { user } = useAuth()
  const { libraries } = useLibraries()

  const userId = computed(() => user.value?.id ?? null)

  const byBookId = computed(() => {
    const map = new Map<number, OfflineAudiobookRecord>()
    for (const record of records.value) map.set(record.bookId, record)
    return map
  })

  /** Ready downloads visible on the dashboard (always hide password-protected libraries). */
  const dashboardReadyBooks = computed(() => {
    return records.value.filter((record) => record.status === 'ready' && !record.passwordProtected)
  })

  const dashboardSummary = computed<OfflineAudiobookStorageSummary>(() => {
    const visible = dashboardReadyBooks.value
    return {
      bookCount: visible.length,
      bytesUsed: visible.reduce((sum, book) => sum + Math.max(0, book.bytesDownloaded), 0),
    }
  })

  function statusFor(bookId: number): OfflineAudiobookRecord | undefined {
    return byBookId.value.get(bookId)
  }

  function isReady(bookId: number): boolean {
    return statusFor(bookId)?.status === 'ready'
  }

  function isDownloading(bookId: number): boolean {
    const status = statusFor(bookId)?.status
    return status === 'downloading' || status === 'pending'
  }

  async function refresh(): Promise<void> {
    const id = userId.value
    if (id == null) {
      records.value = []
      summary.value = { bookCount: 0, bytesUsed: 0 }
      return
    }
    ensureSubscriptions(id)
    await refreshForUser(id)
  }

  async function save(detail: BookDetail, manifest: AudiobookManifest): Promise<OfflineAudiobookRecord> {
    const id = userId.value
    if (id == null) throw new Error('Sign in to save audiobooks offline')
    const library = libraries.value.find((entry) => entry.id === detail.libraryId)
    const passwordProtected = Boolean(library?.passwordProtected)
    const record = await saveAudiobookOffline({ userId: id, detail, manifest, passwordProtected })
    await refresh()
    return record
  }

  async function cancel(bookId: number): Promise<void> {
    await cancelOfflineDownload(bookId)
    await refresh()
  }

  async function remove(bookId: number): Promise<void> {
    await removeOfflineAudiobook(bookId)
    await refresh()
  }

  onMounted(() => {
    subscriberCount += 1
    const id = userId.value
    if (id != null) ensureSubscriptions(id)
  })

  onUnmounted(() => {
    subscriberCount = Math.max(0, subscriberCount - 1)
    if (subscriberCount === 0) {
      syncUnbind?.()
      progressUnbind?.()
      syncUnbind = null
      progressUnbind = null
      hydratedUserId = null
    }
  })

  return {
    records,
    summary,
    dashboardSummary,
    dashboardReadyBooks,
    loading,
    byBookId,
    statusFor,
    isReady,
    isDownloading,
    refresh,
    save,
    cancel,
    remove,
    getOfflineRecord,
    listDeviceReadyOfflineBooks,
  }
}

export type { OfflineDownloadProgress }
