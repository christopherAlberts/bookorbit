import type { AudiobookListeningHistoryEntry, AudiobookPlaybackState } from '@bookorbit/types'
import { api } from '@/lib/api'
import { createUuid } from '@/lib/uuid'
import {
  deleteListeningHistoryItem,
  deleteProgressItem,
  enqueueListeningHistoryItem,
  listListeningHistoryQueue,
  listProgressQueue,
  updateListeningHistoryItem,
  updateProgressItem,
  upsertProgressByOperationId,
} from './offline-db'

export type QueueProgressInput = {
  userId: number
  bookId: number
  assetId: string
  positionMs: number
  capturedAt: string
  operationId: string
  baseRevision: number
  manifestRevision: string
}

export type QueueListeningHistoryInput = {
  userId: number
  bookId: number
  assetId: string
  positionMs: number
  absolutePositionMs: number
  percentage: number
  chapterTitle?: string | null
  eventType: AudiobookListeningHistoryEntry['eventType']
}

let flushInFlight: Promise<void> | null = null
let onlineBound = false

export async function queueOfflineProgress(input: QueueProgressInput): Promise<void> {
  await upsertProgressByOperationId({
    id: createUuid(),
    bookId: input.bookId,
    userId: input.userId,
    assetId: input.assetId,
    positionMs: input.positionMs,
    capturedAt: input.capturedAt,
    operationId: input.operationId,
    baseRevision: input.baseRevision,
    manifestRevision: input.manifestRevision,
    createdAt: new Date().toISOString(),
    attempts: 0,
  })
}

export async function queueOfflineListeningHistory(input: QueueListeningHistoryInput): Promise<void> {
  await enqueueListeningHistoryItem({
    id: createUuid(),
    bookId: input.bookId,
    userId: input.userId,
    assetId: input.assetId,
    positionMs: input.positionMs,
    absolutePositionMs: input.absolutePositionMs,
    percentage: input.percentage,
    chapterTitle: input.chapterTitle ?? null,
    eventType: input.eventType,
    createdAt: new Date().toISOString(),
    attempts: 0,
  })
}

async function flushProgressForUser(userId: number): Promise<void> {
  const items = await listProgressQueue(userId)
  for (const item of items) {
    try {
      const res = await api(`/api/v1/audiobooks/${item.bookId}/playback-state`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: item.assetId,
          positionMs: item.positionMs,
          capturedAt: item.capturedAt,
          operationId: item.operationId,
          baseRevision: item.baseRevision,
          manifestRevision: item.manifestRevision,
        }),
      })
      if (res.ok) {
        await deleteProgressItem(item.id)
        continue
      }
      if (res.status === 409) {
        const current = await api(`/api/v1/audiobooks/${item.bookId}/playback-state`)
        if (current.ok) {
          const server = (await current.json()) as AudiobookPlaybackState | null
          if (server && Date.parse(server.capturedAt) >= Date.parse(item.capturedAt)) {
            await deleteProgressItem(item.id)
            continue
          }
        }
      }
      if (res.status === 412 || (res.status < 500 && res.status !== 429)) {
        await deleteProgressItem(item.id)
        continue
      }
      await updateProgressItem({ ...item, attempts: item.attempts + 1 })
    } catch {
      await updateProgressItem({ ...item, attempts: item.attempts + 1 })
      return
    }
  }
}

async function flushListeningHistoryForUser(userId: number): Promise<void> {
  const items = await listListeningHistoryQueue(userId)
  for (const item of items) {
    try {
      const res = await api(`/api/v1/audiobooks/${item.bookId}/listening-history`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assetId: item.assetId,
          positionMs: item.positionMs,
          absolutePositionMs: item.absolutePositionMs,
          percentage: item.percentage,
          chapterTitle: item.chapterTitle,
          eventType: item.eventType,
        }),
      })
      if (res.ok) {
        await deleteListeningHistoryItem(item.id)
        continue
      }
      if (res.status < 500 && res.status !== 429) {
        await deleteListeningHistoryItem(item.id)
        continue
      }
      await updateListeningHistoryItem({ ...item, attempts: item.attempts + 1 })
    } catch {
      await updateListeningHistoryItem({ ...item, attempts: item.attempts + 1 })
      return
    }
  }
}

export async function flushOfflineSyncQueues(userId: number): Promise<void> {
  if (flushInFlight) return flushInFlight
  flushInFlight = (async () => {
    await flushProgressForUser(userId)
    await flushListeningHistoryForUser(userId)
  })().finally(() => {
    flushInFlight = null
  })
  return flushInFlight
}

export function bindOfflineSyncFlush(getUserId: () => number | null | undefined): () => void {
  if (typeof window === 'undefined') return () => undefined
  if (onlineBound) return () => undefined
  onlineBound = true

  const run = () => {
    const userId = getUserId()
    if (userId == null) return
    void flushOfflineSyncQueues(userId)
  }

  window.addEventListener('online', run)
  // App open / resume: flush any queued checkpoints from a previous offline session.
  queueMicrotask(run)

  return () => {
    window.removeEventListener('online', run)
    onlineBound = false
  }
}

/** Test helper */
export function resetOfflineSyncState(): void {
  flushInFlight = null
  onlineBound = false
}
