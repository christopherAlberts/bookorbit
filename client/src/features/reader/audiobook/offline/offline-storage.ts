import type {
  AudiobookManifest,
  BookCard,
  BookDetail,
  OfflineAudiobookRecord,
  OfflineAudiobookStorageSummary,
  OfflineAudiobookStatus,
} from '@bookorbit/types'
import { i18n } from '@/i18n'
import { api, getValidToken, NetworkError } from '@/lib/api'
import { createUuid } from '@/lib/uuid'
import { audiobookAssetCacheKey, audiobookCoverCacheKey, OFFLINE_AUDIOBOOK_CACHE_NAME } from './byte-range'
import { deleteOfflineBook, getOfflineBook, listOfflineBooks, listReadyOfflineBooks, putOfflineBook } from './offline-db'
import { acquireOfflineSaveWakeLock, releaseOfflineSaveWakeLock } from './offline-wake-lock'

export class OfflineStorageError extends Error {
  readonly code: 'quota' | 'network' | 'interrupted' | 'cancelled' | 'unavailable' | 'unknown'

  constructor(code: OfflineStorageError['code'], message: string) {
    super(message)
    this.name = 'OfflineStorageError'
    this.code = code
  }
}

export type OfflineDownloadProgress = {
  bookId: number
  status: OfflineAudiobookStatus
  progress: number
  bytesDownloaded: number
  bytesTotal: number
  errorMessage?: string | null
}

type ProgressListener = (update: OfflineDownloadProgress) => void

const listeners = new Set<ProgressListener>()
const abortControllers = new Map<number, AbortController>()

const PROGRESS_EMIT_MIN_MS = 100
const TRANSIENT_RETRY_DELAYS_MS = [500, 1500, 3500] as const

/** Headers safe to keep when reconstructing a Response for Cache Storage. */
const CACHE_RESPONSE_HEADER_ALLOWLIST = new Set(['content-type', 'etag', 'last-modified', 'accept-ranges', 'cache-control'])

function emit(update: OfflineDownloadProgress) {
  for (const listener of listeners) listener(update)
}

export function onOfflineDownloadProgress(listener: ProgressListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

async function openOfflineCache(): Promise<Cache> {
  if (typeof caches === 'undefined') {
    throw new OfflineStorageError('unavailable', 'Cache Storage is unavailable in this browser')
  }
  return caches.open(OFFLINE_AUDIOBOOK_CACHE_NAME)
}

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: string }).name
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED'
}

/** True when a Cache.put / fetch failure looks like a transient drop (screen lock, brief offline). */
export function isTransientDownloadError(error: unknown): boolean {
  if (error instanceof OfflineStorageError) {
    return error.code === 'network' || error.code === 'interrupted'
  }
  if (error instanceof NetworkError) return true
  if (!error || typeof error !== 'object') return false
  const name = (error as { name?: string }).name ?? ''
  const message = String((error as { message?: string }).message ?? '')
  if (name === 'AbortError') return false
  if (/Cache\.put\(\)\s+encountered a network error/i.test(message)) return true
  if (/Failed to execute 'put' on 'Cache'/i.test(message)) return true
  if (/Failed to fetch|NetworkError|network error|Load failed|The network connection was lost/i.test(message)) return true
  if (name === 'TypeError' && /fetch|network|load failed/i.test(message)) return true
  return false
}

/** Map thrown errors to a stable Offline code + localized user-facing message. */
export function classifyOfflineDownloadError(error: unknown): { code: OfflineStorageError['code']; message: string } {
  if (error instanceof OfflineStorageError) {
    return { code: error.code, message: error.message }
  }
  if (isQuotaError(error)) {
    return { code: 'quota', message: i18n.global.t('book.offline.quotaError') }
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  if (/Cache\.put\(\)\s+encountered a network error/i.test(message) || /Failed to execute 'put' on 'Cache'/i.test(message)) {
    return { code: 'interrupted', message: i18n.global.t('book.offline.downloadInterrupted') }
  }
  if (error instanceof NetworkError || isTransientDownloadError(error)) {
    return { code: 'interrupted', message: i18n.global.t('book.offline.downloadInterrupted') }
  }
  return {
    code: 'unknown',
    message: message || i18n.global.t('book.offline.saveFailed'),
  }
}

async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false
    return await navigator.storage.persist()
  } catch {
    return false
  }
}

function nowIso(): string {
  return new Date().toISOString()
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new OfflineStorageError('cancelled', 'Download cancelled'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(new OfflineStorageError('cancelled', 'Download cancelled'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function cardFromDetail(detail: BookDetail, manifest: AudiobookManifest): BookCard {
  const authorNames = manifest.book.authors.length ? manifest.book.authors : detail.authors.map((author) => author.name)
  return {
    id: detail.id,
    libraryId: detail.libraryId,
    status: detail.status,
    coverAspectRatio: detail.coverAspectRatio ?? '2/3',
    title: manifest.book.title || detail.title,
    authors: authorNames,
    seriesName: detail.seriesName,
    seriesIndex: detail.seriesIndex,
    files: detail.files.map((file) => ({
      id: file.id,
      format: file.format,
      role: file.role,
      sizeBytes: file.sizeBytes ?? null,
    })),
    publishedDate: detail.publishedDate,
    publishedYear: detail.publishedYear,
    language: detail.language,
    genres: [...(detail.genres ?? [])],
    rating: detail.rating,
    readingProgress: null,
    readStatus: detail.readStatus,
    addedAt: detail.addedAt,
    updatedAt: detail.updatedAt,
    coverVersion: detail.coverVersion,
    metadataScore: detail.metadataScore,
    hasCover: Boolean(manifest.book.hasCover || detail.coverSource),
    hasMetadataLocks: (detail.lockedFields?.length ?? 0) > 0,
    lockedFields: [...(detail.lockedFields ?? [])],
    subtitle: detail.subtitle,
    publisher: detail.publisher,
    pageCount: detail.pageCount,
    isbn13: detail.isbn13,
    narrators: [...manifest.book.narrators],
    tags: [...(detail.tags ?? [])],
    customMetadata: [...(detail.customMetadata ?? [])],
  }
}

type ByteProgressCallback = (loadedInPart: number, partTotal: number | null) => void

/** Count bytes into Cache Storage without buffering the whole body in memory. */
function pipeBodyWithByteCount(
  body: ReadableStream<Uint8Array>,
  onBytes: ByteProgressCallback,
  partTotal: number | null,
): ReadableStream<Uint8Array> {
  let loaded = 0
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) {
        controller.close()
        return
      }
      loaded += value.byteLength
      onBytes(loaded, partTotal)
      controller.enqueue(value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

/**
 * Build Cache Storage response headers without hop-by-hop / encoding fields that can make
 * Cache.put() fail on mobile browsers when the body is a JS ReadableStream (decoded body with
 * Content-Encoding still set, Transfer-Encoding, mismatched Content-Length, etc.).
 */
export function buildCacheResponseHeaders(source: Headers, bodyByteLength: number | null): Headers {
  const headers = new Headers()
  for (const name of CACHE_RESPONSE_HEADER_ALLOWLIST) {
    const value = source.get(name)
    if (value) headers.set(name, value)
  }
  if (!headers.has('Accept-Ranges')) headers.set('Accept-Ranges', 'bytes')
  headers.set('Cache-Control', 'private, max-age=31536000, immutable')
  if (bodyByteLength != null && bodyByteLength >= 0) {
    headers.set('Content-Length', String(bodyByteLength))
  }
  return headers
}

async function putCachedResponse(cache: Cache, requestUrl: string, response: Response, onBytes?: ByteProgressCallback): Promise<number> {
  const lengthHeader = response.headers.get('Content-Length')
  const knownLength = lengthHeader != null && Number.isFinite(Number(lengthHeader)) && Number(lengthHeader) > 0 ? Number(lengthHeader) : null
  const report: ByteProgressCallback = onBytes ?? (() => {})

  // Stream when a body is available so large .m4b files are not held as one blob while downloading.
  if (response.body) {
    let counted = 0
    report(0, knownLength)
    const streamed = pipeBodyWithByteCount(
      response.body,
      (loaded, partTotal) => {
        counted = loaded
        report(loaded, partTotal)
      },
      knownLength,
    )
    const headers = buildCacheResponseHeaders(response.headers, knownLength)
    try {
      await cache.put(requestUrl, new Response(streamed, { status: 200, statusText: 'OK', headers }))
    } catch (error) {
      await cache.delete(requestUrl).catch(() => false)
      throw error
    }
    return knownLength ?? counted
  }

  const blob = await response.blob()
  report(blob.size, knownLength ?? blob.size)
  const headers = buildCacheResponseHeaders(response.headers, blob.size)
  try {
    await cache.put(requestUrl, new Response(blob, { status: 200, statusText: 'OK', headers }))
  } catch (error) {
    await cache.delete(requestUrl).catch(() => false)
    throw error
  }
  return blob.size
}

/** True when Cache Storage already holds a complete copy of this asset. */
export async function isCompleteCachedAsset(
  cache: Cache,
  requestUrl: string,
  expectedSizeBytes: number | null | undefined,
): Promise<{ complete: boolean; size: number }> {
  const match = await cache.match(requestUrl)
  if (!match) return { complete: false, size: 0 }

  const lengthHeader = match.headers.get('Content-Length')
  const headerSize = lengthHeader != null && Number.isFinite(Number(lengthHeader)) ? Number(lengthHeader) : null

  if (expectedSizeBytes != null && expectedSizeBytes > 0) {
    if (headerSize != null && headerSize === expectedSizeBytes) {
      return { complete: true, size: expectedSizeBytes }
    }
    // Header missing or mismatched: verify via Blob.size (does not load bytes into JS heap).
    const blob = await match.blob()
    if (blob.size === expectedSizeBytes) return { complete: true, size: blob.size }
    await cache.delete(requestUrl).catch(() => false)
    return { complete: false, size: 0 }
  }

  if (headerSize != null && headerSize > 0) return { complete: true, size: headerSize }
  const blob = await match.blob()
  if (blob.size > 0) return { complete: true, size: blob.size }
  await cache.delete(requestUrl).catch(() => false)
  return { complete: false, size: 0 }
}

async function downloadAsset(cache: Cache, bookId: number, assetId: string, signal: AbortSignal, onBytes?: ByteProgressCallback): Promise<number> {
  // Proactive refresh so a multi-part save longer than the access-token TTL does not 401 mid-way.
  await getValidToken()
  const url = audiobookAssetCacheKey(bookId, assetId)
  const response = await api(url, { signal })
  if (!response.ok) {
    throw new OfflineStorageError('network', `Failed to download audio part (${response.status})`)
  }
  return putCachedResponse(cache, url, response, onBytes)
}

async function downloadAssetWithRetry(
  cache: Cache,
  bookId: number,
  assetId: string,
  signal: AbortSignal,
  onBytes?: ByteProgressCallback,
): Promise<number> {
  let lastError: unknown
  for (let attempt = 0; attempt <= TRANSIENT_RETRY_DELAYS_MS.length; attempt++) {
    if (signal.aborted) throw new OfflineStorageError('cancelled', 'Download cancelled')
    try {
      return await downloadAsset(cache, bookId, assetId, signal, onBytes)
    } catch (error) {
      lastError = error
      if (signal.aborted || (error instanceof OfflineStorageError && error.code === 'cancelled')) {
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }
      if (isQuotaError(error)) throw error
      const canRetry = attempt < TRANSIENT_RETRY_DELAYS_MS.length && isTransientDownloadError(error)
      if (!canRetry) throw error
      // Drop a corrupt/partial entry for this asset before retrying the same URL.
      await cache.delete(audiobookAssetCacheKey(bookId, assetId)).catch(() => false)
      await sleep(TRANSIENT_RETRY_DELAYS_MS[attempt]!, signal)
    }
  }
  throw lastError
}

async function downloadCover(cache: Cache, bookId: number, signal: AbortSignal, onBytes?: ByteProgressCallback): Promise<number> {
  await getValidToken()
  const url = audiobookCoverCacheKey(bookId)
  const response = await api(`/api/v1/books/${bookId}/cover`, { signal })
  if (!response.ok) return 0
  return putCachedResponse(cache, url, response, onBytes)
}

async function removeCachedBook(bookId: number, assetIds: string[]): Promise<void> {
  if (typeof caches === 'undefined') return
  const cache = await openOfflineCache()
  await cache.delete(audiobookCoverCacheKey(bookId))
  await Promise.all(assetIds.map((assetId) => cache.delete(audiobookAssetCacheKey(bookId, assetId))))
}

export async function getOfflineRecord(bookId: number, userId?: number | null): Promise<OfflineAudiobookRecord | undefined> {
  const record = await getOfflineBook(bookId)
  if (!record) return undefined
  if (userId != null && record.userId !== userId) return undefined
  return record
}

export async function listDeviceOfflineBooks(userId: number): Promise<OfflineAudiobookRecord[]> {
  return listOfflineBooks(userId)
}

export async function listDeviceReadyOfflineBooks(userId: number): Promise<OfflineAudiobookRecord[]> {
  return listReadyOfflineBooks(userId)
}

export async function getOfflineStorageSummary(userId: number): Promise<OfflineAudiobookStorageSummary> {
  const books = await listOfflineBooks(userId)
  const readyOrPartial = books.filter((book) => book.status === 'ready' || book.status === 'downloading')
  return {
    bookCount: readyOrPartial.filter((book) => book.status === 'ready').length,
    bytesUsed: readyOrPartial.reduce((sum, book) => sum + Math.max(0, book.bytesDownloaded), 0),
  }
}

export async function hasReadyOfflineCopy(bookId: number, userId?: number | null): Promise<boolean> {
  const record = await getOfflineRecord(bookId, userId)
  return record?.status === 'ready'
}

async function clearAllDownloadArtifacts(bookId: number, existing: OfflineAudiobookRecord): Promise<void> {
  const assetIds = existing.manifest.assets.map((asset) => asset.assetId)
  await removeCachedBook(bookId, assetIds)
}

/** Remove only one asset URL (the part that failed or was interrupted). Completed parts stay cached. */
async function clearSingleAssetArtifact(bookId: number, assetId: string): Promise<void> {
  if (typeof caches === 'undefined') return
  const cache = await openOfflineCache()
  await cache.delete(audiobookAssetCacheKey(bookId, assetId))
}

export async function cancelOfflineDownload(bookId: number): Promise<void> {
  const controller = abortControllers.get(bookId)
  controller?.abort()
  abortControllers.delete(bookId)

  const existing = await getOfflineBook(bookId)
  if (!existing) return
  if (existing.status === 'ready') return

  await clearAllDownloadArtifacts(bookId, existing)

  const updated: OfflineAudiobookRecord = {
    ...existing,
    status: 'cancelled',
    progress: 0,
    bytesDownloaded: 0,
    errorMessage: null,
    updatedAt: nowIso(),
  }
  await putOfflineBook(updated)
  emit({
    bookId,
    status: 'cancelled',
    progress: 0,
    bytesDownloaded: 0,
    bytesTotal: updated.bytesTotal,
  })
}

export async function removeOfflineAudiobook(bookId: number): Promise<void> {
  abortControllers.get(bookId)?.abort()
  abortControllers.delete(bookId)

  const existing = await getOfflineBook(bookId)
  const assetIds = existing?.manifest.assets.map((asset) => asset.assetId) ?? []
  await removeCachedBook(bookId, assetIds)
  await deleteOfflineBook(bookId)
  emit({
    bookId,
    status: 'cancelled',
    progress: 0,
    bytesDownloaded: 0,
    bytesTotal: 0,
  })
}

export type SaveOfflineInput = {
  userId: number
  detail: BookDetail
  manifest: AudiobookManifest
  passwordProtected: boolean
}

/**
 * Save an audiobook for offline playback on this device.
 * Stores manifest/metadata in IndexedDB and audio/cover blobs in Cache Storage.
 */
export async function saveAudiobookOffline(input: SaveOfflineInput): Promise<OfflineAudiobookRecord> {
  const { userId, detail, manifest, passwordProtected } = input
  const bookId = detail.id

  if (abortControllers.has(bookId)) {
    throw new OfflineStorageError('unknown', 'A download is already in progress for this audiobook')
  }

  await requestPersistentStorage()
  await acquireOfflineSaveWakeLock()

  const bytesTotal = manifest.assets.reduce((sum, asset) => sum + (asset.sizeBytes ?? 0), 0)
  const savedAt = nowIso()
  let record: OfflineAudiobookRecord = {
    bookId,
    userId,
    libraryId: detail.libraryId,
    passwordProtected,
    title: manifest.book.title || detail.title || 'Untitled',
    authors: manifest.book.authors.length ? manifest.book.authors : detail.authors.map((author) => author.name),
    narrators: manifest.book.narrators,
    hasCover: Boolean(manifest.book.hasCover || detail.coverSource),
    coverVersion: detail.coverVersion,
    manifest,
    card: cardFromDetail(detail, manifest),
    status: 'downloading',
    progress: 0,
    bytesTotal,
    bytesDownloaded: 0,
    errorMessage: null,
    savedAt,
    updatedAt: savedAt,
  }

  await putOfflineBook(record)
  emit({
    bookId,
    status: 'downloading',
    progress: 0,
    bytesDownloaded: 0,
    bytesTotal,
  })

  const controller = new AbortController()
  abortControllers.set(bookId, controller)
  let failedAssetId: string | null = null

  try {
    const cache = await openOfflineCache()
    let bytesDownloaded = 0
    let effectiveTotal = bytesTotal
    const assets = manifest.assets
    let lastEmitAt = 0
    let lastEmittedProgress = -1
    let lastPersistedProgress = 0

    function downloadPercent(downloaded: number, total: number): number {
      if (total > 0) return Math.min(99, Math.max(0, Math.round((downloaded / total) * 100)))
      if (assets.length === 0) return 0
      return 0
    }

    function emitLive(force = false) {
      const progress = downloadPercent(bytesDownloaded, effectiveTotal)
      const now = Date.now()
      // Emit on whole-percent changes immediately; otherwise throttle chunk spam.
      if (!force && progress === lastEmittedProgress && now - lastEmitAt < PROGRESS_EMIT_MIN_MS) return
      lastEmitAt = now
      lastEmittedProgress = progress
      emit({
        bookId,
        status: 'downloading',
        progress,
        bytesDownloaded,
        bytesTotal: effectiveTotal,
      })
    }

    async function persistCheckpoint(force = false) {
      const progress = downloadPercent(bytesDownloaded, effectiveTotal)
      if (!force && progress < lastPersistedProgress + 5 && bytesDownloaded > 0) return
      lastPersistedProgress = progress
      record = {
        ...record,
        status: 'downloading',
        progress,
        bytesDownloaded,
        bytesTotal: Math.max(effectiveTotal, bytesDownloaded),
        updatedAt: nowIso(),
      }
      effectiveTotal = record.bytesTotal
      await putOfflineBook(record)
      emitLive(true)
    }

    for (let index = 0; index < assets.length; index++) {
      if (controller.signal.aborted) {
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }
      const asset = assets[index]!
      const assetUrl = audiobookAssetCacheKey(bookId, asset.assetId)
      const cached = await isCompleteCachedAsset(cache, assetUrl, asset.sizeBytes)
      if (cached.complete) {
        bytesDownloaded += cached.size
        effectiveTotal = Math.max(effectiveTotal, bytesDownloaded)
        await persistCheckpoint(true)
        continue
      }

      failedAssetId = asset.assetId
      const baseBytes = bytesDownloaded
      const partBytes = await downloadAssetWithRetry(cache, bookId, asset.assetId, controller.signal, (loadedInPart, partTotal) => {
        bytesDownloaded = baseBytes + loadedInPart
        if (partTotal != null && partTotal > 0) {
          const remainingKnown = assets.slice(index + 1).reduce((sum, entry) => sum + (entry.sizeBytes ?? 0), 0)
          effectiveTotal = Math.max(bytesTotal, baseBytes + partTotal + remainingKnown)
        } else if (bytesDownloaded > effectiveTotal) {
          effectiveTotal = bytesDownloaded
        }
        emitLive(false)
      })
      bytesDownloaded = baseBytes + partBytes
      effectiveTotal = Math.max(effectiveTotal, bytesDownloaded)
      failedAssetId = null
      // Persist on each part boundary so a reload can resume metadata, without writing every chunk.
      await persistCheckpoint(true)
    }

    if (record.hasCover) {
      try {
        const coverUrl = audiobookCoverCacheKey(bookId)
        const coverCached = await isCompleteCachedAsset(cache, coverUrl, null)
        if (!coverCached.complete) {
          const baseBytes = bytesDownloaded
          const coverBytes = await downloadCover(cache, bookId, controller.signal, (loadedInPart) => {
            bytesDownloaded = baseBytes + loadedInPart
            emitLive(false)
          })
          bytesDownloaded = baseBytes + coverBytes
        } else {
          bytesDownloaded += coverCached.size
        }
      } catch {
        // Cover is optional for playback; keep the audio download.
      }
    }

    record = {
      ...record,
      status: 'ready',
      progress: 100,
      bytesDownloaded,
      bytesTotal: Math.max(effectiveTotal, bytesDownloaded),
      errorMessage: null,
      updatedAt: nowIso(),
    }
    await putOfflineBook(record)
    emit({
      bookId,
      status: 'ready',
      progress: 100,
      bytesDownloaded: record.bytesDownloaded,
      bytesTotal: record.bytesTotal,
    })
    return record
  } catch (error) {
    if (controller.signal.aborted || (error instanceof OfflineStorageError && error.code === 'cancelled')) {
      await clearAllDownloadArtifacts(bookId, record)
      const cancelled: OfflineAudiobookRecord = {
        ...record,
        status: 'cancelled',
        progress: 0,
        bytesDownloaded: 0,
        errorMessage: null,
        updatedAt: nowIso(),
      }
      await putOfflineBook(cancelled)
      emit({
        bookId,
        status: 'cancelled',
        progress: 0,
        bytesDownloaded: 0,
        bytesTotal: cancelled.bytesTotal,
      })
      throw new OfflineStorageError('cancelled', 'Download cancelled')
    }

    // Transient / hard failure: drop only the incomplete current part so retries keep finished ones.
    if (failedAssetId) {
      await clearSingleAssetArtifact(bookId, failedAssetId)
    }

    const classified = classifyOfflineDownloadError(error)
    const preservedBytes = await measureCompletedBytes(bookId, record.manifest)
    const progress = record.bytesTotal > 0 ? Math.min(99, Math.max(0, Math.round((preservedBytes / record.bytesTotal) * 100))) : 0

    const failed: OfflineAudiobookRecord = {
      ...record,
      status: 'error',
      progress,
      bytesDownloaded: preservedBytes,
      errorMessage: classified.message,
      updatedAt: nowIso(),
    }
    await putOfflineBook(failed)
    emit({
      bookId,
      status: 'error',
      progress,
      bytesDownloaded: preservedBytes,
      bytesTotal: failed.bytesTotal,
      errorMessage: classified.message,
    })
    throw new OfflineStorageError(classified.code, classified.message)
  } finally {
    abortControllers.delete(bookId)
    releaseOfflineSaveWakeLock()
  }
}

async function measureCompletedBytes(bookId: number, manifest: AudiobookManifest): Promise<number> {
  if (typeof caches === 'undefined') return 0
  try {
    const cache = await openOfflineCache()
    let total = 0
    for (const asset of manifest.assets) {
      const cached = await isCompleteCachedAsset(cache, audiobookAssetCacheKey(bookId, asset.assetId), asset.sizeBytes)
      if (cached.complete) total += cached.size
    }
    return total
  } catch {
    return 0
  }
}

/** Stable id helper for queue rows (exposed for tests). */
export function createOfflineQueueId(): string {
  return createUuid()
}
