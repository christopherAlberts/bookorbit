import { ref } from 'vue'
import { api } from '@/lib/api'
import type { PrivateLibraryUnlockStatus } from '@bookorbit/types'

const unlocked = ref(false)
const hasCustomPassword = ref(false)
const loading = ref(false)
const loaded = ref(false)

const dialogOpen = ref(false)
let resolveUnlockRequest: ((unlocked: boolean) => void) | null = null

export function resetPrivateLibraryUnlock(): void {
  unlocked.value = false
  hasCustomPassword.value = false
  loaded.value = false
  loading.value = false
  dialogOpen.value = false
  resolveUnlockRequest = null
}

export function usePrivateLibraryUnlock() {
  async function fetchStatus(): Promise<void> {
    if (loaded.value) return
    loading.value = true
    try {
      const res = await api('/api/v1/auth/private-library/status')
      if (res.ok) {
        const data = (await res.json()) as PrivateLibraryUnlockStatus
        unlocked.value = data.unlocked
        hasCustomPassword.value = data.hasCustomPassword
        loaded.value = true
      }
    } finally {
      loading.value = false
    }
  }

  async function refreshStatus(): Promise<void> {
    loaded.value = false
    return fetchStatus()
  }

  async function unlock(password: string): Promise<{ success: boolean; error?: string }> {
    try {
      const res = await api('/api/v1/auth/private-library/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      if (res.ok) {
        unlocked.value = true
        return { success: true }
      }
      const data = await res.json().catch(() => ({}))
      return { success: false, error: (data as { message?: string }).message ?? 'Invalid password' }
    } catch {
      return { success: false, error: 'Connection error' }
    }
  }

  async function lock(): Promise<void> {
    try {
      const res = await api('/api/v1/auth/private-library/lock', { method: 'POST' })
      if (res.ok) {
        unlocked.value = false
        void import('@/features/reader/audiobook/composables/useAudiobookPlayer').then(({ useAudiobookPlayer }) => {
          useAudiobookPlayer().stopIfPrivateLibraryLocked()
        })
      }
    } catch {
      // Ignore errors on lock
    }
  }

  function reset(): void {
    resetPrivateLibraryUnlock()
  }

  function requestUnlock(): Promise<boolean> {
    if (unlocked.value) return Promise.resolve(true)
    dialogOpen.value = true
    return new Promise((resolve) => {
      resolveUnlockRequest = resolve
    })
  }

  function closeDialog(wasUnlocked: boolean): void {
    dialogOpen.value = false
    if (resolveUnlockRequest) {
      resolveUnlockRequest(wasUnlocked)
      resolveUnlockRequest = null
    }
  }

  function handleDialogUnlocked(): void {
    closeDialog(true)
  }

  function handleDialogClose(): void {
    closeDialog(false)
  }

  return {
    unlocked,
    hasCustomPassword,
    loading,
    loaded,
    dialogOpen,
    fetchStatus,
    refreshStatus,
    unlock,
    lock,
    reset,
    requestUnlock,
    handleDialogUnlocked,
    handleDialogClose,
  }
}
