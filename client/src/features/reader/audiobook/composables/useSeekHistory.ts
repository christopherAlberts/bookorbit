import { computed, ref } from 'vue'
import { storage } from '@/services/storage'

export interface SeekHistoryEntry {
  absoluteSeconds: number
  assetId: string
  positionInFile: number
  chapterTitle: string | null
  recordedAt: number
}

export interface SeekHistoryOptions {
  /** Maximum stack depth. Defaults to 10. */
  maxEntries?: number
  /** Minimum absolute jump (seconds) before recording. Defaults to 10. */
  minJumpSeconds?: number
}

const DEFAULT_MAX_ENTRIES = 10
const DEFAULT_MIN_JUMP_SECONDS = 10

function storageKey(bookId: number): string {
  return `audiobook:seek-history:${bookId}`
}

function isValidEntry(value: unknown): value is SeekHistoryEntry {
  if (!value || typeof value !== 'object') return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.absoluteSeconds === 'number' &&
    Number.isFinite(entry.absoluteSeconds) &&
    entry.absoluteSeconds >= 0 &&
    typeof entry.assetId === 'string' &&
    entry.assetId.length > 0 &&
    typeof entry.positionInFile === 'number' &&
    Number.isFinite(entry.positionInFile) &&
    entry.positionInFile >= 0 &&
    (entry.chapterTitle === null || typeof entry.chapterTitle === 'string') &&
    typeof entry.recordedAt === 'number'
  )
}

function loadEntries(bookId: number, maxEntries: number): SeekHistoryEntry[] {
  const raw = storage.get<unknown>(storageKey(bookId), [])
  if (!Array.isArray(raw)) return []
  return raw.filter(isValidEntry).slice(-maxEntries)
}

function persist(bookId: number, entries: SeekHistoryEntry[]) {
  if (entries.length === 0) {
    storage.remove(storageKey(bookId))
    return
  }
  storage.set(storageKey(bookId), entries)
}

/**
 * Per-book stack of pre-seek listening positions so the player can undo an
 * accidental scrub, chapter jump, or track change.
 */
export function useSeekHistory(bookId: number, options: SeekHistoryOptions = {}) {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
  const minJumpSeconds = options.minJumpSeconds ?? DEFAULT_MIN_JUMP_SECONDS
  const entries = ref<SeekHistoryEntry[]>(loadEntries(bookId, maxEntries))

  const canUndo = computed(() => entries.value.length > 0)
  const lastEntry = computed(() => entries.value[entries.value.length - 1] ?? null)

  function push(entry: Omit<SeekHistoryEntry, 'recordedAt'> & { recordedAt?: number }) {
    const next: SeekHistoryEntry = {
      absoluteSeconds: entry.absoluteSeconds,
      assetId: entry.assetId,
      positionInFile: entry.positionInFile,
      chapterTitle: entry.chapterTitle ?? null,
      recordedAt: entry.recordedAt ?? Date.now(),
    }
    const stack = entries.value.slice()
    const top = stack[stack.length - 1]
    // Collapse near-duplicate tops so continuous scrubbing / rapid jumps do not spam.
    if (top && Math.abs(top.absoluteSeconds - next.absoluteSeconds) < 1 && top.assetId === next.assetId) {
      stack[stack.length - 1] = next
    } else {
      stack.push(next)
    }
    entries.value = stack.slice(-maxEntries)
    persist(bookId, entries.value)
  }

  /**
   * Record the position the user was at before a seek, when the jump is large enough.
   * Returns true when an entry was pushed.
   */
  function recordBeforeSeek(params: {
    fromAbsoluteSeconds: number
    toAbsoluteSeconds: number
    assetId: string
    positionInFile: number
    chapterTitle?: string | null
  }): boolean {
    if (!params.assetId) return false
    if (!Number.isFinite(params.fromAbsoluteSeconds) || !Number.isFinite(params.toAbsoluteSeconds)) return false
    if (Math.abs(params.toAbsoluteSeconds - params.fromAbsoluteSeconds) < minJumpSeconds) return false
    push({
      absoluteSeconds: Math.max(0, params.fromAbsoluteSeconds),
      assetId: params.assetId,
      positionInFile: Math.max(0, params.positionInFile),
      chapterTitle: params.chapterTitle ?? null,
    })
    return true
  }

  /**
   * Pop the most recent entry. Optionally push `swapWith` so a second undo toggles back.
   */
  function pop(swapWith?: Omit<SeekHistoryEntry, 'recordedAt'> & { recordedAt?: number }): SeekHistoryEntry | null {
    if (entries.value.length === 0) return null
    const stack = entries.value.slice()
    const previous = stack.pop()!
    entries.value = stack
    if (swapWith) {
      push(swapWith)
    } else {
      persist(bookId, entries.value)
    }
    return previous
  }

  function clear() {
    entries.value = []
    persist(bookId, entries.value)
  }

  return {
    entries,
    canUndo,
    lastEntry,
    minJumpSeconds,
    push,
    recordBeforeSeek,
    pop,
    clear,
  }
}
