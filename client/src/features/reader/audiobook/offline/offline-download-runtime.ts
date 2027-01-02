/**
 * Per-book download run tracking + bounded concurrency queue.
 * Stale runs (superseded by cancel/remove/retry) must not write IndexedDB or Cache Storage.
 */

export type ExternalDownloadAction = 'cancel' | 'remove'

export type OfflineDownloadRun = {
  bookId: number
  generation: number
  controller: AbortController
  /** Set by cancel/remove before abort so the run skips conflicting writes. */
  externalAction: ExternalDownloadAction | null
  /** Resolves when the run has fully exited its finally block. */
  done: Promise<void>
  resolveDone: () => void
}

const runs = new Map<number, OfflineDownloadRun>()
let generationSeq = 0

export const MAX_CONCURRENT_OFFLINE_DOWNLOADS = 2

type QueueEntry = {
  bookId: number
  start: () => Promise<unknown>
  resolve: (value: unknown) => void
  reject: (reason: unknown) => void
  /** Called when the entry is about to start (leaves queued state). */
  onStart?: () => void
}

const queue: QueueEntry[] = []
let activeCount = 0

export function __resetOfflineDownloadRuntimeForTests(): void {
  runs.clear()
  queue.length = 0
  activeCount = 0
  generationSeq = 0
}

export function getOfflineDownloadRun(bookId: number): OfflineDownloadRun | undefined {
  return runs.get(bookId)
}

export function isOfflineDownloadRunActive(bookId: number): boolean {
  return runs.has(bookId) || queue.some((entry) => entry.bookId === bookId)
}

export function isCurrentOfflineDownloadGeneration(bookId: number, generation: number): boolean {
  const run = runs.get(bookId)
  return run != null && run.generation === generation
}

export function beginOfflineDownloadRun(bookId: number): OfflineDownloadRun {
  const existing = runs.get(bookId)
  if (existing) {
    throw new Error('A download is already in progress for this audiobook')
  }
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const run: OfflineDownloadRun = {
    bookId,
    generation: ++generationSeq,
    controller: new AbortController(),
    externalAction: null,
    done,
    resolveDone,
  }
  runs.set(bookId, run)
  return run
}

export function endOfflineDownloadRun(bookId: number, generation: number): void {
  const run = runs.get(bookId)
  if (!run || run.generation !== generation) return
  runs.delete(bookId)
  run.resolveDone()
}

export function queuedOfflineDownloadCount(): number {
  return queue.filter((entry, index, all) => all.findIndex((row) => row.bookId === entry.bookId) === index).length
}

export function activeOfflineDownloadCount(): number {
  return activeCount
}

export function removeQueuedOfflineDownload(bookId: number): boolean {
  const index = queue.findIndex((entry) => entry.bookId === bookId)
  if (index < 0) return false
  const [entry] = queue.splice(index, 1)
  entry?.reject(Object.assign(new Error('Download cancelled'), { name: 'OfflineStorageCancelled' }))
  return true
}

/**
 * Enqueue work with a global concurrency cap. If a slot is free, starts immediately.
 * Rejects immediately when the same bookId is already running or queued.
 */
export function enqueueOfflineDownload<T>(
  bookId: number,
  start: () => Promise<T>,
  options?: { onQueued?: () => void | Promise<void>; onStart?: () => void | Promise<void> },
): Promise<T> {
  if (runs.has(bookId) || queue.some((entry) => entry.bookId === bookId)) {
    return Promise.reject(Object.assign(new Error('A download is already in progress for this audiobook'), { name: 'OfflineStorageBusy' }))
  }

  return new Promise<T>((resolve, reject) => {
    const entry: QueueEntry = {
      bookId,
      start: () => start(),
      resolve: (value) => resolve(value as T),
      reject,
      onStart: () => {
        void options?.onStart?.()
      },
    }
    const willWait = activeCount >= MAX_CONCURRENT_OFFLINE_DOWNLOADS
    queue.push(entry)
    if (willWait) {
      void options?.onQueued?.()
    }
    pumpOfflineDownloadQueue()
  })
}

function pumpOfflineDownloadQueue(): void {
  while (activeCount < MAX_CONCURRENT_OFFLINE_DOWNLOADS && queue.length > 0) {
    const entry = queue.shift()!
    activeCount += 1
    entry.onStart?.()
    void entry
      .start()
      .then(entry.resolve, entry.reject)
      .finally(() => {
        activeCount = Math.max(0, activeCount - 1)
        pumpOfflineDownloadQueue()
      })
  }
}

/** Backoff tracker so visibility flaps do not hammer failed/paused resumes. */
const lastAutoResumeAttemptMs = new Map<number, number>()
const AUTO_RESUME_BACKOFF_MS = [5_000, 15_000, 45_000] as const
const autoResumeFailures = new Map<number, number>()

export function clearAutoResumeBackoff(bookId: number): void {
  lastAutoResumeAttemptMs.delete(bookId)
  autoResumeFailures.delete(bookId)
}

export function shouldSkipAutoResumeForBackoff(bookId: number, now = Date.now()): boolean {
  const last = lastAutoResumeAttemptMs.get(bookId)
  if (last == null) return false
  const failures = autoResumeFailures.get(bookId) ?? 0
  const delay = AUTO_RESUME_BACKOFF_MS[Math.min(failures, AUTO_RESUME_BACKOFF_MS.length - 1)]!
  return now - last < delay
}

export function markAutoResumeAttempt(bookId: number, failed: boolean, now = Date.now()): void {
  lastAutoResumeAttemptMs.set(bookId, now)
  if (failed) {
    autoResumeFailures.set(bookId, (autoResumeFailures.get(bookId) ?? 0) + 1)
  } else {
    autoResumeFailures.delete(bookId)
  }
}
