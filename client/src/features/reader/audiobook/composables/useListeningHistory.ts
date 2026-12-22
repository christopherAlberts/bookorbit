import { computed, ref } from 'vue'
import type { AudiobookListeningHistoryEntry, AudiobookListeningHistoryEventType } from '@bookorbit/types'
import { api } from '@/lib/api'

const CHECKPOINT_INTERVAL_MS = 5 * 60 * 1000
const PAUSE_MIN_DELTA_SECONDS = 15
const DEDUPE_ABS_SECONDS = 1

export type ListeningHistoryRecordInput = {
  assetId: string
  positionSeconds: number
  absoluteSeconds: number
  percentage: number
  chapterTitle?: string | null
  eventType: AudiobookListeningHistoryEventType
}

export function useListeningHistory(bookId: number) {
  const entries = ref<AudiobookListeningHistoryEntry[]>([])
  const loading = ref(false)
  const loaded = ref(false)

  let lastCheckpointAt = 0
  let lastLoggedAbsolute: number | null = null
  let lastLoggedEvent: AudiobookListeningHistoryEventType | null = null
  let lastChapterStartMs: number | null = null
  let inFlight = false
  const pending: ListeningHistoryRecordInput[] = []

  const hasEntries = computed(() => entries.value.length > 0)

  async function load() {
    loading.value = true
    try {
      const res = await api(`/api/v1/audiobooks/${bookId}/listening-history`)
      if (!res.ok) return
      const data: AudiobookListeningHistoryEntry[] = await res.json()
      entries.value = Array.isArray(data) ? data : []
      loaded.value = true
      const newest = entries.value[0]
      if (newest) {
        lastLoggedAbsolute = newest.absolutePositionMs / 1000
        lastLoggedEvent = newest.eventType
        if (newest.eventType === 'checkpoint') {
          lastCheckpointAt = Date.parse(newest.createdAt) || Date.now()
        }
      }
    } finally {
      loading.value = false
    }
  }

  function shouldSkip(input: ListeningHistoryRecordInput): boolean {
    if (lastLoggedAbsolute == null || lastLoggedEvent == null) return false
    return lastLoggedEvent === input.eventType && Math.abs(lastLoggedAbsolute - input.absoluteSeconds) < DEDUPE_ABS_SECONDS
  }

  async function flushQueue() {
    if (inFlight) return
    inFlight = true
    try {
      while (pending.length > 0) {
        const next = pending.shift()!
        if (shouldSkip(next)) continue
        const res = await api(`/api/v1/audiobooks/${bookId}/listening-history`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            assetId: next.assetId,
            positionMs: Math.max(0, Math.round(next.positionSeconds * 1000)),
            absolutePositionMs: Math.max(0, Math.round(next.absoluteSeconds * 1000)),
            percentage: Math.max(0, Math.min(100, next.percentage)),
            chapterTitle: next.chapterTitle ?? null,
            eventType: next.eventType,
          }),
        })
        if (!res.ok) continue
        const created = (await res.json()) as AudiobookListeningHistoryEntry | null
        if (!created) continue
        lastLoggedAbsolute = created.absolutePositionMs / 1000
        lastLoggedEvent = created.eventType
        if (created.eventType === 'checkpoint') lastCheckpointAt = Date.now()
        const withoutDup = entries.value.filter((entry) => entry.id !== created.id)
        entries.value = [created, ...withoutDup]
      }
    } finally {
      inFlight = false
      if (pending.length > 0) void flushQueue()
    }
  }

  function record(input: ListeningHistoryRecordInput) {
    if (!input.assetId) return
    if (!Number.isFinite(input.absoluteSeconds) || !Number.isFinite(input.positionSeconds)) return
    if (shouldSkip(input) && pending.length === 0) return
    pending.push(input)
    void flushQueue()
  }

  function recordBeforeSeek(input: Omit<ListeningHistoryRecordInput, 'eventType'>) {
    record({ ...input, eventType: 'before_seek' })
  }

  function recordStarted(input: Omit<ListeningHistoryRecordInput, 'eventType'>) {
    record({ ...input, eventType: 'started' })
  }

  function recordPaused(input: Omit<ListeningHistoryRecordInput, 'eventType'>) {
    if (lastLoggedAbsolute != null && Math.abs(input.absoluteSeconds - lastLoggedAbsolute) < PAUSE_MIN_DELTA_SECONDS) {
      return
    }
    record({ ...input, eventType: 'paused' })
  }

  function maybeCheckpoint(input: Omit<ListeningHistoryRecordInput, 'eventType'> & { chapterStartMs?: number | null }) {
    const now = Date.now()
    const chapterChanged = input.chapterStartMs != null && lastChapterStartMs != null && input.chapterStartMs !== lastChapterStartMs
    if (input.chapterStartMs != null) lastChapterStartMs = input.chapterStartMs

    const due = lastCheckpointAt === 0 || now - lastCheckpointAt >= CHECKPOINT_INTERVAL_MS
    if (!due && !chapterChanged) return
    // Avoid checkpoint spam right after another log at the same spot.
    if (lastLoggedAbsolute != null && Math.abs(input.absoluteSeconds - lastLoggedAbsolute) < DEDUPE_ABS_SECONDS) {
      if (due) lastCheckpointAt = now
      return
    }
    record({ ...input, eventType: 'checkpoint' })
  }

  function resetSessionMarkers() {
    lastCheckpointAt = 0
    lastChapterStartMs = null
  }

  return {
    entries,
    loading,
    loaded,
    hasEntries,
    load,
    record,
    recordBeforeSeek,
    recordStarted,
    recordPaused,
    maybeCheckpoint,
    resetSessionMarkers,
  }
}
