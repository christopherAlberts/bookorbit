/**
 * Best-effort Persistent Storage request for offline audiobook Cache Storage / IndexedDB.
 * Where supported (notably Android Chrome and iOS Safari Home Screen apps), this asks the
 * browser to shield the origin's storage bucket from automatic low-storage eviction.
 */

/**
 * Ask the browser to mark this origin's storage as persistent.
 * Never throws. Returns true only when the browser confirms persistence.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined') return false
    const storage = navigator.storage
    if (!storage) return false

    if (typeof storage.persisted === 'function') {
      const alreadyPersisted = await storage.persisted()
      if (alreadyPersisted) return true
    }

    if (typeof storage.persist !== 'function') return false
    return await storage.persist()
  } catch {
    return false
  }
}

/**
 * Kick off a persistent-storage request without blocking the caller.
 * Safe when the API is missing, denied, slow (permission prompt), or rejects.
 */
export function kickOffPersistentStorageRequest(): void {
  void requestPersistentStorage()
}
