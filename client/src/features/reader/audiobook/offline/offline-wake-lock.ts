/**
 * Best-effort Screen Wake Lock while an offline audiobook save is actively downloading.
 * Keeps the screen from locking so mobile browsers are less likely to suspend the tab
 * and abort Cache.put() mid-stream.
 */

type WakeLockLike = {
  released?: boolean
  release: () => Promise<void>
  addEventListener: (type: 'release', listener: () => void) => void
}

let activeSessions = 0
let wakeLock: WakeLockLike | null = null
let visibilityBound = false

async function requestLock(): Promise<void> {
  if (typeof navigator === 'undefined') return
  if (!('wakeLock' in navigator)) return
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return
  if (wakeLock && !wakeLock.released) return

  try {
    const lock = (await navigator.wakeLock.request('screen')) as WakeLockLike
    wakeLock = lock
    lock.addEventListener('release', () => {
      if (wakeLock === lock) wakeLock = null
    })
  } catch {
    // Browser denied or temporarily unavailable (battery saver, permissions, etc.).
  }
}

function releaseLock(): void {
  const lock = wakeLock
  wakeLock = null
  lock?.release().catch(() => {})
}

function onVisibilityChange(): void {
  if (activeSessions <= 0) return
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    void requestLock()
  }
}

function bindVisibility(): void {
  if (visibilityBound || typeof document === 'undefined') return
  document.addEventListener('visibilitychange', onVisibilityChange)
  visibilityBound = true
}

function unbindVisibility(): void {
  if (!visibilityBound || typeof document === 'undefined') return
  document.removeEventListener('visibilitychange', onVisibilityChange)
  visibilityBound = false
}

/** Start (or nest) a wake-lock session for an active offline save. */
export async function acquireOfflineSaveWakeLock(): Promise<void> {
  activeSessions += 1
  bindVisibility()
  await requestLock()
}

/** End one wake-lock session; releases the lock when no saves remain active. */
export function releaseOfflineSaveWakeLock(): void {
  activeSessions = Math.max(0, activeSessions - 1)
  if (activeSessions > 0) return
  unbindVisibility()
  releaseLock()
}

/** Test helper: reset module state between suites. */
export function resetOfflineSaveWakeLockForTests(): void {
  activeSessions = 0
  unbindVisibility()
  releaseLock()
}
