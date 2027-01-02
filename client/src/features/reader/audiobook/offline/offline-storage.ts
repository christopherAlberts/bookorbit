import type {
  AudiobookManifest,
  BookCard,
  BookDetail,
  OfflineAudiobookRecord,
  OfflineAudiobookStorageSummary,
  OfflineAudiobookStatus,
  OfflineDownloadPhase,
} from '@bookorbit/types'
import { i18n } from '@/i18n'
import { api, getValidToken, NetworkError } from '@/lib/api'
import { createUuid } from '@/lib/uuid'
import { audiobookAssetCacheKey, audiobookCoverCacheKey, OFFLINE_AUDIOBOOK_CACHE_NAME } from './byte-range'
import { deleteOfflineBook, getOfflineBook, listOfflineBooks, listReadyOfflineBooks, putOfflineBook } from './offline-db'
import { kickOffPersistentStorageRequest } from './offline-persist-storage'
import {
  appendPartialChunk,
  clearAllPartialsForBook,
  clearPartialAsset,
  getPartialMeta,
  measurePartialBytesForBook,
  parseContentRange,
  streamPartialAsset,
  type OfflinePartialMeta,
} from './offline-partial-store'
import { acquireOfflineSaveWakeLock, releaseOfflineSaveWakeLock } from './offline-wake-lock'
import {
  beginOfflineDownloadRun,
  clearAutoResumeBackoff,
  endOfflineDownloadRun,
  enqueueOfflineDownload,
  getOfflineDownloadRun,
  isCurrentOfflineDownloadGeneration,
  isOfflineDownloadRunActive,
  markAutoResumeAttempt,
  removeQueuedOfflineDownload,
  shouldSkipAutoResumeForBackoff,
  __resetOfflineDownloadRuntimeForTests,
} from './offline-download-runtime'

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
  downloadPhase?: OfflineDownloadPhase | null
  progress: number
  bytesDownloaded: number
  bytesTotal: number
  errorMessage?: string | null
}

type ProgressListener = (update: OfflineDownloadProgress) => void

const listeners = new Set<ProgressListener>()

const PROGRESS_EMIT_MIN_MS = 100
const TRANSIENT_RETRY_DELAYS_MS = [500, 1500, 3500] as const
/** Cap Range restart loops when the server returns mismatched 206 / 416 responses. */
const MAX_RANGE_RESTARTS = 3
/** Default Range chunk size. Overridable in tests via `__setOfflineDownloadChunkSizeForTests`. */
let downloadChunkSizeBytes = 2 * 1024 * 1024

/** Headers safe to keep when reconstructing a Response for Cache Storage. */
const CACHE_RESPONSE_HEADER_ALLOWLIST = new Set(['content-type', 'etag', 'last-modified', 'accept-ranges', 'cache-control'])

export function __setOfflineDownloadChunkSizeForTests(size: number): void {
  downloadChunkSizeBytes = Math.max(1, Math.floor(size))
}

export function __getOfflineDownloadChunkSizeForTests(): number {
  return downloadChunkSizeBytes
}

export function __resetOfflineDownloadStateForTests(): void {
  __resetOfflineDownloadRuntimeForTests()
}

function emit(update: OfflineDownloadProgress) {
  for (const listener of listeners) listener(update)
}

export function onOfflineDownloadProgress(listener: ProgressListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function isOfflineDownloadActive(bookId: number): boolean {
  return isOfflineDownloadRunActive(bookId)
}

async function openOfflineCache(): Promise<Cache> {
  if (typeof caches === 'undefined') {
    throw new OfflineStorageError('unavailable', 'Cache Storage is unavailable in this browser')
  }
  return caches.open(OFFLINE_AUDIOBOOK_CACHE_NAME)
}

function isQuotaError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  if (error instanceof OfflineStorageError) return error.code === 'quota'
  const name = (error as { name?: string }).name
  const code = (error as { code?: number | string }).code
  // Prefer DOMException name / numeric code over localized message text.
  if (name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED') return true
  if (code === 22 || code === 1014 || code === 'QuotaExceededError') return true
  return false
}

async function assertEnoughSpaceForAssembly(additionalBytes: number): Promise<void> {
  if (additionalBytes <= 0) return
  const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined
  if (!storage?.estimate) return
  try {
    const estimate = await storage.estimate()
    if (estimate.quota == null || estimate.usage == null) return
    const remaining = estimate.quota - estimate.usage
    // Assembly keeps durable chunks until Cache.put finishes, so we need roughly one extra copy.
    if (remaining < additionalBytes) {
      throw new OfflineStorageError('quota', i18n.global.t('book.offline.quotaErrorAssembly'))
    }
  } catch (error) {
    if (error instanceof OfflineStorageError) throw error
  }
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

type DownloadFreshness = {
  /** True when cancel/remove/supersede means this run must not write Cache or IndexedDB. */
  isStale: () => boolean
}

async function commitPartialAssetToCache(
  cache: Cache,
  requestUrl: string,
  bookId: number,
  assetId: string,
  meta: OfflinePartialMeta,
  expectedSizeBytes?: number | null,
  freshness?: DownloadFreshness,
): Promise<number> {
  const expected = meta.expectedSize ?? expectedSizeBytes ?? null
  if (expected == null || expected <= 0) {
    throw new OfflineStorageError('unknown', 'Cannot commit an offline download part without a known size')
  }
  if (meta.bytesReceived !== expected) {
    throw new OfflineStorageError('interrupted', `Assembled offline part size mismatch: durable=${meta.bytesReceived} expected=${expected}`)
  }
  if (freshness?.isStale()) {
    throw new OfflineStorageError('cancelled', 'Download cancelled')
  }
  await assertEnoughSpaceForAssembly(expected)
  if (freshness?.isStale()) {
    throw new OfflineStorageError('cancelled', 'Download cancelled')
  }

  const headers = new Headers()
  if (meta.contentType) headers.set('Content-Type', meta.contentType)
  if (meta.etag) headers.set('ETag', meta.etag)
  if (meta.lastModified) headers.set('Last-Modified', meta.lastModified)
  headers.set('Accept-Ranges', 'bytes')
  headers.set('Cache-Control', 'private, max-age=31536000, immutable')
  headers.set('Content-Length', String(expected))

  const body = streamPartialAsset(bookId, assetId, meta.nextChunkIndex)
  try {
    await cache.put(requestUrl, new Response(body, { status: 200, statusText: 'OK', headers }))
  } catch (error) {
    await cache.delete(requestUrl).catch(() => false)
    if (isQuotaError(error)) throw new OfflineStorageError('quota', i18n.global.t('book.offline.quotaErrorAssembly'))
    throw error
  }

  // A cancel/remove that landed during put must not leave a committed Cache entry behind.
  if (freshness?.isStale()) {
    await cache.delete(requestUrl).catch(() => false)
    throw new OfflineStorageError('cancelled', 'Download cancelled')
  }

  const committed = await isCompleteCachedAsset(cache, requestUrl, expected)
  if (!committed.complete || committed.size !== expected) {
    await cache.delete(requestUrl).catch(() => false)
    throw new OfflineStorageError('interrupted', 'Offline assembly failed integrity check')
  }

  await clearPartialAsset(bookId, assetId)
  return expected
}

/**
 * Ingest a full (non-Range) response body into durable chunks so an interrupt mid-stream
 * still resumes from the last completed chunk after the next Range request.
 */
async function ingestFullBodyIntoPartials(
  bookId: number,
  assetId: string,
  response: Response,
  signal: AbortSignal,
  onBytes?: ByteProgressCallback,
  manifestSizeBytes?: number | null,
): Promise<OfflinePartialMeta> {
  await clearPartialAsset(bookId, assetId)
  const lengthHeader = response.headers.get('Content-Length')
  const headerSize = lengthHeader != null && Number.isFinite(Number(lengthHeader)) && Number(lengthHeader) > 0 ? Number(lengthHeader) : null
  const expectedSize = headerSize ?? (manifestSizeBytes != null && manifestSizeBytes > 0 ? manifestSizeBytes : null)
  const etag = response.headers.get('ETag')
  const contentType = response.headers.get('Content-Type')
  const lastModified = response.headers.get('Last-Modified')

  if (!response.body) {
    const blob = await response.blob()
    if (signal.aborted) throw new OfflineStorageError('cancelled', 'Download cancelled')
    if (expectedSize != null && blob.size !== expectedSize) {
      throw new OfflineStorageError('interrupted', `Full-body download truncated: received=${blob.size} expected=${expectedSize}`)
    }
    const meta = await appendPartialChunk({
      bookId,
      assetId,
      blob,
      expectedOffset: 0,
      expectedSize: expectedSize ?? blob.size,
      etag,
      contentType,
      lastModified,
    })
    onBytes?.(meta.bytesReceived, meta.expectedSize)
    return meta
  }

  const reader = response.body.getReader()
  let offset = 0
  let pending = new Uint8Array(0)
  let meta: OfflinePartialMeta | undefined

  const flush = async (force = false) => {
    while (pending.byteLength >= downloadChunkSizeBytes || (force && pending.byteLength > 0)) {
      const take = force ? pending.byteLength : Math.min(downloadChunkSizeBytes, pending.byteLength)
      if (!force && take < downloadChunkSizeBytes) break
      const slice = pending.slice(0, take)
      pending = pending.slice(take)
      meta = await appendPartialChunk({
        bookId,
        assetId,
        blob: new Blob([slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength)]),
        expectedOffset: offset,
        expectedSize,
        etag,
        contentType,
        lastModified,
      })
      offset = meta.bytesReceived
      onBytes?.(offset, meta.expectedSize)
    }
  }

  for (;;) {
    if (signal.aborted) throw new OfflineStorageError('cancelled', 'Download cancelled')
    const { done, value } = await reader.read()
    if (done) break
    if (!value || value.byteLength === 0) continue
    const merged = new Uint8Array(pending.byteLength + value.byteLength)
    merged.set(pending, 0)
    merged.set(value, pending.byteLength)
    pending = merged
    await flush(false)
  }
  await flush(true)

  if (!meta) {
    throw new OfflineStorageError('network', 'Server returned an empty audio part')
  }
  if (expectedSize != null && meta.bytesReceived !== expectedSize) {
    // A truncated 200 is not a complete part; keep durable bytes and fail so Range resume can continue.
    throw new OfflineStorageError('interrupted', `Full-body download truncated: received=${meta.bytesReceived} expected=${expectedSize}`)
  }
  return meta
}

async function downloadAssetResumable(
  cache: Cache,
  bookId: number,
  assetId: string,
  expectedSizeBytes: number | null | undefined,
  signal: AbortSignal,
  onBytes?: ByteProgressCallback,
  freshness?: DownloadFreshness,
): Promise<number> {
  const url = audiobookAssetCacheKey(bookId, assetId)
  const cached = await isCompleteCachedAsset(cache, url, expectedSizeBytes)
  if (cached.complete) {
    onBytes?.(cached.size, cached.size)
    return cached.size
  }

  let meta = await getPartialMeta(bookId, assetId)
  let offset = meta?.bytesReceived ?? 0
  let rangeRestarts = 0
  onBytes?.(offset, meta?.expectedSize ?? expectedSizeBytes ?? null)

  while (true) {
    if (signal.aborted || freshness?.isStale()) throw new OfflineStorageError('cancelled', 'Download cancelled')

    const knownTotal = meta?.expectedSize ?? expectedSizeBytes ?? null
    if (knownTotal != null && knownTotal > 0 && offset >= knownTotal) {
      break
    }

    await getValidToken()
    const rangeEnd =
      knownTotal != null && knownTotal > 0 ? Math.min(offset + downloadChunkSizeBytes - 1, knownTotal - 1) : offset + downloadChunkSizeBytes - 1
    const headers = new Headers({ Range: `bytes=${offset}-${rangeEnd}` })
    if (meta?.etag) headers.set('If-Range', meta.etag)

    const response = await api(url, { signal, headers })

    if (response.status === 416) {
      if (meta && meta.expectedSize != null && meta.bytesReceived === meta.expectedSize) break
      rangeRestarts += 1
      if (rangeRestarts > MAX_RANGE_RESTARTS) {
        throw new OfflineStorageError('interrupted', 'Too many Range restart attempts after HTTP 416')
      }
      await clearPartialAsset(bookId, assetId)
      meta = undefined
      offset = 0
      continue
    }

    if (response.status === 200) {
      // Full body (no Range honor, or If-Range mismatch). Restart durable chunks from this stream.
      meta = await ingestFullBodyIntoPartials(bookId, assetId, response, signal, onBytes, expectedSizeBytes)
      offset = meta.bytesReceived
      break
    }

    if (response.status !== 206) {
      throw new OfflineStorageError('network', `Failed to download audio part (${response.status})`)
    }

    const contentRange = parseContentRange(response.headers.get('Content-Range'))
    if (!contentRange || contentRange.start !== offset) {
      rangeRestarts += 1
      if (rangeRestarts > MAX_RANGE_RESTARTS) {
        throw new OfflineStorageError('interrupted', 'Too many Range restart attempts after mismatched 206')
      }
      await clearPartialAsset(bookId, assetId)
      meta = undefined
      offset = 0
      continue
    }

    const expectedBodyLength = contentRange.end - contentRange.start + 1
    const blob = await response.blob()
    if (signal.aborted || freshness?.isStale()) throw new OfflineStorageError('cancelled', 'Download cancelled')
    if (blob.size <= 0) {
      throw new OfflineStorageError('network', 'Server returned an empty range for an audio part')
    }
    if (blob.size !== expectedBodyLength) {
      throw new OfflineStorageError('interrupted', `Range body length mismatch: body=${blob.size} contentRange=${expectedBodyLength}`)
    }

    meta = await appendPartialChunk({
      bookId,
      assetId,
      blob,
      expectedOffset: offset,
      expectedSize: contentRange.total ?? expectedSizeBytes ?? meta?.expectedSize ?? null,
      etag: response.headers.get('ETag') ?? meta?.etag ?? null,
      contentType: response.headers.get('Content-Type') ?? meta?.contentType ?? null,
      lastModified: response.headers.get('Last-Modified') ?? meta?.lastModified ?? null,
    })
    offset = meta.bytesReceived
    onBytes?.(offset, meta.expectedSize)

    if (meta.expectedSize != null && offset >= meta.expectedSize) break
    if (contentRange.total != null && contentRange.end >= contentRange.total - 1) break
  }

  if (!meta) {
    meta = await getPartialMeta(bookId, assetId)
  }
  if (!meta) {
    throw new OfflineStorageError('unknown', 'Offline download finished without durable chunks')
  }

  return commitPartialAssetToCache(cache, url, bookId, assetId, meta, expectedSizeBytes, freshness)
}

async function downloadAssetWithRetry(
  cache: Cache,
  bookId: number,
  assetId: string,
  expectedSizeBytes: number | null | undefined,
  signal: AbortSignal,
  onBytes?: ByteProgressCallback,
  freshness?: DownloadFreshness,
): Promise<number> {
  let lastError: unknown
  for (let attempt = 0; attempt <= TRANSIENT_RETRY_DELAYS_MS.length; attempt++) {
    if (signal.aborted || freshness?.isStale()) throw new OfflineStorageError('cancelled', 'Download cancelled')
    try {
      return await downloadAssetResumable(cache, bookId, assetId, expectedSizeBytes, signal, onBytes, freshness)
    } catch (error) {
      lastError = error
      if (signal.aborted || freshness?.isStale() || (error instanceof OfflineStorageError && error.code === 'cancelled')) {
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }
      if (isQuotaError(error)) throw error
      // Protocol/integrity failures are fatal for this asset attempt; do not multiply them via transient retries.
      if (
        error instanceof OfflineStorageError &&
        (/Too many Range restart|truncated|size mismatch|integrity check|Range body length mismatch/i.test(error.message) || error.code === 'quota')
      ) {
        throw error
      }
      const canRetry = attempt < TRANSIENT_RETRY_DELAYS_MS.length && isTransientDownloadError(error)
      if (!canRetry) throw error
      // Keep durable partial chunks. Only drop a corrupt complete Cache entry for this asset.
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
  const readyOrPartial = books.filter((book) => book.status === 'ready' || book.status === 'downloading' || book.status === 'error')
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
  await clearAllPartialsForBook(bookId).catch(() => undefined)
}

async function writeCancelledRecord(existing: OfflineAudiobookRecord): Promise<void> {
  const updated: OfflineAudiobookRecord = {
    ...existing,
    status: 'cancelled',
    downloadPhase: null,
    progress: 0,
    bytesDownloaded: 0,
    partialOffsets: {},
    errorMessage: null,
    updatedAt: nowIso(),
  }
  await putOfflineBook(updated)
  emit({
    bookId: existing.bookId,
    status: 'cancelled',
    downloadPhase: null,
    progress: 0,
    bytesDownloaded: 0,
    bytesTotal: updated.bytesTotal,
  })
}

export async function cancelOfflineDownload(bookId: number): Promise<void> {
  removeQueuedOfflineDownload(bookId)
  const run = getOfflineDownloadRun(bookId)
  if (run) {
    run.externalAction = 'cancel'
    run.controller.abort()
    await run.done
  }

  const existing = await getOfflineBook(bookId)
  if (!existing) return
  if (existing.status === 'ready') return

  await clearAllDownloadArtifacts(bookId, existing)
  await writeCancelledRecord(existing)
  clearAutoResumeBackoff(bookId)
}

export async function removeOfflineAudiobook(bookId: number): Promise<void> {
  removeQueuedOfflineDownload(bookId)
  const run = getOfflineDownloadRun(bookId)
  if (run) {
    run.externalAction = 'remove'
    run.controller.abort()
    await run.done
  }

  const existing = await getOfflineBook(bookId)
  const assetIds = existing?.manifest.assets.map((asset) => asset.assetId) ?? []
  await removeCachedBook(bookId, assetIds)
  await clearAllPartialsForBook(bookId).catch(() => undefined)
  await deleteOfflineBook(bookId)
  clearAutoResumeBackoff(bookId)
  emit({
    bookId,
    status: 'cancelled',
    downloadPhase: null,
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

async function measurePreservedBytes(
  bookId: number,
  manifest: AudiobookManifest,
): Promise<{ bytes: number; partialOffsets: Record<string, number> }> {
  const completed = await measureCompletedCacheBytes(bookId, manifest)
  const partial = await measurePartialBytesForBook(bookId).catch(() => ({ total: 0, byAsset: {} as Record<string, number> }))
  return {
    bytes: completed + partial.total,
    partialOffsets: partial.byAsset,
  }
}

/**
 * Save an audiobook for offline playback on this device.
 * Stores manifest/metadata in IndexedDB, durable mid-file chunks in IndexedDB, and complete
 * audio/cover blobs in Cache Storage. Bounded concurrency keeps a real Queued phase.
 */
export async function saveAudiobookOffline(input: SaveOfflineInput): Promise<OfflineAudiobookRecord> {
  const bookId = input.detail.id
  if (isOfflineDownloadRunActive(bookId)) {
    throw new OfflineStorageError('unknown', 'A download is already in progress for this audiobook')
  }

  clearAutoResumeBackoff(bookId)

  const bytesTotal = input.manifest.assets.reduce((sum, asset) => sum + (asset.sizeBytes ?? 0), 0)
  const existing = await getOfflineBook(bookId)
  const preserved =
    existing && existing.userId === input.userId && existing.status !== 'ready' && existing.status !== 'cancelled'
      ? await measurePreservedBytes(bookId, input.manifest)
      : { bytes: 0, partialOffsets: {} as Record<string, number> }

  const savedAt = existing?.savedAt && existing.userId === input.userId ? existing.savedAt : nowIso()
  const initialProgress = bytesTotal > 0 ? Math.min(99, Math.max(0, Math.round((preserved.bytes / Math.max(bytesTotal, preserved.bytes)) * 100))) : 0

  const seedRecord: OfflineAudiobookRecord = {
    bookId,
    userId: input.userId,
    libraryId: input.detail.libraryId,
    passwordProtected: input.passwordProtected,
    title: input.manifest.book.title || input.detail.title || 'Untitled',
    authors: input.manifest.book.authors.length ? input.manifest.book.authors : input.detail.authors.map((author) => author.name),
    narrators: input.manifest.book.narrators,
    hasCover: Boolean(input.manifest.book.hasCover || input.detail.coverSource),
    coverVersion: input.detail.coverVersion,
    manifest: input.manifest,
    card: cardFromDetail(input.detail, input.manifest),
    status: 'downloading',
    downloadPhase: 'queued',
    progress: initialProgress,
    bytesTotal: Math.max(bytesTotal, preserved.bytes),
    bytesDownloaded: preserved.bytes,
    partialOffsets: preserved.partialOffsets,
    errorMessage: null,
    savedAt,
    updatedAt: nowIso(),
  }
  await putOfflineBook(seedRecord)
  emit({
    bookId,
    status: 'downloading',
    downloadPhase: 'queued',
    progress: seedRecord.progress,
    bytesDownloaded: seedRecord.bytesDownloaded,
    bytesTotal: seedRecord.bytesTotal,
  })

  try {
    return await enqueueOfflineDownload(bookId, () => runSaveAudiobookOffline(input, seedRecord, preserved), {
      onQueued: async () => {
        await putOfflineBook({ ...seedRecord, downloadPhase: 'queued', updatedAt: nowIso() })
        emit({
          bookId,
          status: 'downloading',
          downloadPhase: 'queued',
          progress: seedRecord.progress,
          bytesDownloaded: seedRecord.bytesDownloaded,
          bytesTotal: seedRecord.bytesTotal,
        })
      },
    })
  } catch (error) {
    if ((error as { name?: string })?.name === 'OfflineStorageCancelled') {
      throw new OfflineStorageError('cancelled', 'Download cancelled')
    }
    if ((error as { name?: string })?.name === 'OfflineStorageBusy') {
      throw new OfflineStorageError('unknown', 'A download is already in progress for this audiobook')
    }
    throw error
  }
}

async function runSaveAudiobookOffline(
  input: SaveOfflineInput,
  seedRecord: OfflineAudiobookRecord,
  preserved: { bytes: number; partialOffsets: Record<string, number> },
): Promise<OfflineAudiobookRecord> {
  const { userId, detail, manifest, passwordProtected } = input
  const bookId = detail.id
  const run = beginOfflineDownloadRun(bookId)
  const { generation, controller } = run
  const pendingCheckpoints = new Set<Promise<void>>()
  let wakeLockHeld = false
  /** Once false, in-flight/queued progress checkpoints must not write IndexedDB. */
  let acceptingCheckpoints = true

  function isTerminalOfflineStatus(status: OfflineAudiobookStatus): boolean {
    return status === 'ready' || status === 'cancelled' || status === 'error'
  }

  async function drainPendingCheckpoints(): Promise<void> {
    acceptingCheckpoints = false
    if (pendingCheckpoints.size > 0) {
      await Promise.allSettled(pendingCheckpoints)
    }
  }

  try {
    // Best-effort: do not await. A slow permission prompt or denial must not delay the download.
    kickOffPersistentStorageRequest()
    await acquireOfflineSaveWakeLock()
    wakeLockHeld = true

    const bytesTotal = manifest.assets.reduce((sum, asset) => sum + (asset.sizeBytes ?? 0), 0)
    const existing = await getOfflineBook(bookId)
    if (existing && (existing.status === 'cancelled' || existing.userId !== userId)) {
      await clearAllDownloadArtifacts(bookId, existing).catch(() => undefined)
    }

    let record: OfflineAudiobookRecord = {
      ...seedRecord,
      passwordProtected,
      status: 'downloading',
      downloadPhase: 'downloading',
      updatedAt: nowIso(),
    }

    function isStale(): boolean {
      return !isCurrentOfflineDownloadGeneration(bookId, generation) || Boolean(run.externalAction) || controller.signal.aborted
    }

    async function writeIfCurrent(next: OfflineAudiobookRecord): Promise<boolean> {
      if (isStale()) return false
      await putOfflineBook(next)
      // Cancel/remove may have landed during the put; treat the write as discarded.
      if (isStale()) return false
      return true
    }

    async function writeCheckpointIfCurrent(next: OfflineAudiobookRecord): Promise<boolean> {
      if (!acceptingCheckpoints || isStale()) return false
      const existingRow = await getOfflineBook(bookId)
      if (existingRow && isTerminalOfflineStatus(existingRow.status)) return false
      if (!acceptingCheckpoints || isStale()) return false
      await putOfflineBook(next)
      if (!acceptingCheckpoints || isStale()) return false
      const after = await getOfflineBook(bookId)
      // Another writer may have finalized between put and now; never let a checkpoint stick over terminal.
      if (after && isTerminalOfflineStatus(after.status) && after.status !== next.status) return false
      return true
    }

    // Cancel/remove may have finished while this run was still queued.
    const currentBeforeStart = await getOfflineBook(bookId)
    if (isStale() || currentBeforeStart?.status === 'cancelled') {
      throw new OfflineStorageError('cancelled', 'Download cancelled')
    }

    if (!(await writeIfCurrent(record))) {
      throw new OfflineStorageError('cancelled', 'Download cancelled')
    }
    emit({
      bookId,
      status: 'downloading',
      downloadPhase: 'downloading',
      progress: record.progress,
      bytesDownloaded: record.bytesDownloaded,
      bytesTotal: record.bytesTotal,
    })

    try {
      const cache = await openOfflineCache()
      let bytesDownloaded = preserved.bytes
      let effectiveTotal = Math.max(bytesTotal, preserved.bytes)
      const assets = manifest.assets
      let lastEmitAt = 0
      let lastEmittedProgress = -1
      let lastPersistedProgress = record.progress
      let partialOffsets: Record<string, number> = { ...preserved.partialOffsets }

      function downloadPercent(downloaded: number, total: number): number {
        if (total > 0) return Math.min(99, Math.max(0, Math.round((downloaded / total) * 100)))
        return 0
      }

      function emitLive(force = false, phase: OfflineDownloadPhase = 'downloading') {
        if (isStale()) return
        const progress = downloadPercent(bytesDownloaded, effectiveTotal)
        const now = Date.now()
        if (!force && progress === lastEmittedProgress && now - lastEmitAt < PROGRESS_EMIT_MIN_MS) return
        lastEmitAt = now
        lastEmittedProgress = progress
        emit({
          bookId,
          status: 'downloading',
          downloadPhase: phase,
          progress,
          bytesDownloaded,
          bytesTotal: effectiveTotal,
        })
      }

      async function persistCheckpoint(force = false, phase: OfflineDownloadPhase = 'downloading') {
        // Skip once aborted/cancelled/finalized so a checkpoint cannot revive a terminal row.
        if (!acceptingCheckpoints || isStale()) return
        const progress = downloadPercent(bytesDownloaded, effectiveTotal)
        if (!force && progress < lastPersistedProgress + 1 && bytesDownloaded > 0) return
        lastPersistedProgress = progress
        const snapshot: OfflineAudiobookRecord = {
          ...record,
          status: 'downloading',
          downloadPhase: phase,
          progress,
          bytesDownloaded,
          bytesTotal: Math.max(effectiveTotal, bytesDownloaded),
          partialOffsets: { ...partialOffsets },
          errorMessage: null,
          updatedAt: nowIso(),
        }
        effectiveTotal = snapshot.bytesTotal
        if (!(await writeCheckpointIfCurrent(snapshot))) return
        // Finalization may have started while we wrote; do not promote a discarded checkpoint into local state.
        if (!acceptingCheckpoints || isStale()) return
        record = snapshot
        emitLive(true, phase)
      }

      function enqueueCheckpoint(force = false, phase: OfflineDownloadPhase = 'downloading'): Promise<void> {
        const task = persistCheckpoint(force, phase).finally(() => {
          pendingCheckpoints.delete(task)
        })
        pendingCheckpoints.add(task)
        return task
      }

      const freshness: DownloadFreshness = { isStale }

      for (let index = 0; index < assets.length; index++) {
        if (isStale()) {
          throw new OfflineStorageError('cancelled', 'Download cancelled')
        }
        const asset = assets[index]!
        const assetUrl = audiobookAssetCacheKey(bookId, asset.assetId)
        const cached = await isCompleteCachedAsset(cache, assetUrl, asset.sizeBytes)
        if (cached.complete) {
          delete partialOffsets[asset.assetId]
          const measured = await measurePreservedBytes(bookId, manifest)
          bytesDownloaded = measured.bytes
          partialOffsets = measured.partialOffsets
          effectiveTotal = Math.max(effectiveTotal, bytesDownloaded)
          await enqueueCheckpoint(true)
          continue
        }

        const partialMeta = await getPartialMeta(bookId, asset.assetId)
        const baseCompleted = bytesDownloaded - (partialMeta?.bytesReceived ?? partialOffsets[asset.assetId] ?? 0)

        const partBytes = await downloadAssetWithRetry(
          cache,
          bookId,
          asset.assetId,
          asset.sizeBytes,
          controller.signal,
          (loadedInPart, partTotal) => {
            if (isStale()) return
            bytesDownloaded = baseCompleted + loadedInPart
            partialOffsets[asset.assetId] = loadedInPart
            if (partTotal != null && partTotal > 0) {
              const remainingKnown = assets.slice(index + 1).reduce((sum, entry) => sum + (entry.sizeBytes ?? 0), 0)
              effectiveTotal = Math.max(bytesTotal, baseCompleted + partTotal + remainingKnown)
            } else if (bytesDownloaded > effectiveTotal) {
              effectiveTotal = bytesDownloaded
            }
            emitLive(false)
            if (loadedInPart > 0 && loadedInPart % downloadChunkSizeBytes === 0) {
              void enqueueCheckpoint(false)
            }
          },
          freshness,
        )
        if (isStale()) {
          throw new OfflineStorageError('cancelled', 'Download cancelled')
        }
        delete partialOffsets[asset.assetId]
        bytesDownloaded = baseCompleted + partBytes
        effectiveTotal = Math.max(effectiveTotal, bytesDownloaded)
        await enqueueCheckpoint(true)
      }

      if (record.hasCover) {
        try {
          const coverUrl = audiobookCoverCacheKey(bookId)
          const coverCached = await isCompleteCachedAsset(cache, coverUrl, null)
          if (!coverCached.complete) {
            const baseBytes = bytesDownloaded
            const coverBytes = await downloadCover(cache, bookId, controller.signal, (loadedInPart) => {
              if (isStale()) return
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

      if (isStale()) {
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }

      // Drain before the terminal ready write so a late checkpoint cannot clobber it.
      await drainPendingCheckpoints()
      if (isStale()) {
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }

      record = {
        ...record,
        status: 'ready',
        downloadPhase: null,
        progress: 100,
        bytesDownloaded,
        bytesTotal: Math.max(effectiveTotal, bytesDownloaded),
        partialOffsets: {},
        errorMessage: null,
        updatedAt: nowIso(),
      }
      if (!(await writeIfCurrent(record))) {
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }
      emit({
        bookId,
        status: 'ready',
        downloadPhase: null,
        progress: 100,
        bytesDownloaded: record.bytesDownloaded,
        bytesTotal: record.bytesTotal,
      })
      clearAutoResumeBackoff(bookId)
      return record
    } catch (error) {
      // Cancel/remove owns cleanup and final records for this generation.
      if (run.externalAction === 'remove') {
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }
      if (run.externalAction === 'cancel') {
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }
      if (!isCurrentOfflineDownloadGeneration(bookId, generation)) {
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }

      await drainPendingCheckpoints()

      if (controller.signal.aborted || (error instanceof OfflineStorageError && error.code === 'cancelled')) {
        await clearAllDownloadArtifacts(bookId, record)
        await writeCancelledRecord(record)
        throw new OfflineStorageError('cancelled', 'Download cancelled')
      }

      const preservedOnFail = await measurePreservedBytes(bookId, record.manifest)
      const classified = classifyOfflineDownloadError(error)
      const progress = record.bytesTotal > 0 ? Math.min(99, Math.max(0, Math.round((preservedOnFail.bytes / record.bytesTotal) * 100))) : 0

      const waitingOffline = typeof navigator !== 'undefined' && navigator.onLine === false
      const phase: OfflineDownloadPhase =
        classified.code === 'quota'
          ? 'failed'
          : waitingOffline
            ? 'waiting'
            : classified.code === 'interrupted' || classified.code === 'network'
              ? 'paused'
              : 'failed'
      const status: OfflineAudiobookStatus = phase === 'failed' ? 'error' : 'downloading'

      const failed: OfflineAudiobookRecord = {
        ...record,
        status,
        downloadPhase: phase,
        progress,
        bytesDownloaded: preservedOnFail.bytes,
        partialOffsets: preservedOnFail.partialOffsets,
        errorMessage: classified.message,
        updatedAt: nowIso(),
      }
      if (await writeIfCurrent(failed)) {
        emit({
          bookId,
          status,
          downloadPhase: phase,
          progress,
          bytesDownloaded: preservedOnFail.bytes,
          bytesTotal: failed.bytesTotal,
          errorMessage: classified.message,
        })
      }
      throw new OfflineStorageError(classified.code, classified.message)
    }
  } finally {
    // Ensure any leftover fire-and-forget checkpoints finish before resolving run.done.
    await drainPendingCheckpoints()
    endOfflineDownloadRun(bookId, generation)
    if (wakeLockHeld) releaseOfflineSaveWakeLock()
  }
}

/**
 * Resume incomplete offline saves for this user after the page becomes visible/online again,
 * or after a reload left IndexedDB rows in downloading/paused state with no live controller.
 */
export async function resumeIncompleteOfflineDownloads(userId: number): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return

  const books = await listOfflineBooks(userId)
  for (const book of books) {
    if (isOfflineDownloadRunActive(book.bookId)) continue
    // Never auto-retry terminal error rows (including quota); user must tap Retry.
    if (book.status !== 'downloading') continue
    const phase = book.downloadPhase
    // Orphaned 'downloading' rows (page kill/reload, no live run) are the Android screen-off case.
    const resumable = phase === 'paused' || phase === 'waiting' || phase === 'queued' || phase === 'downloading' || phase == null
    if (!resumable) continue
    if (shouldSkipAutoResumeForBackoff(book.bookId)) continue

    let resumeFrom = book
    if (phase === 'downloading' || phase == null) {
      const paused: OfflineAudiobookRecord = {
        ...book,
        status: 'downloading',
        downloadPhase: 'paused',
        errorMessage: book.errorMessage ?? i18n.global.t('book.offline.downloadInterrupted'),
        updatedAt: nowIso(),
      }
      await putOfflineBook(paused)
      emit({
        bookId: book.bookId,
        status: 'downloading',
        downloadPhase: 'paused',
        progress: paused.progress,
        bytesDownloaded: paused.bytesDownloaded,
        bytesTotal: paused.bytesTotal,
        errorMessage: paused.errorMessage,
      })
      resumeFrom = paused
      // Another tab/caller may have started the run while we wrote paused.
      if (isOfflineDownloadRunActive(book.bookId)) continue
    }

    markAutoResumeAttempt(book.bookId, false)
    void resumeOfflineAudiobookFromRecord(resumeFrom)
      .then(() => {
        clearAutoResumeBackoff(book.bookId)
      })
      .catch(() => {
        markAutoResumeAttempt(book.bookId, true)
      })
  }
}

/** Resume an incomplete offline save using the IndexedDB record (no network manifest fetch). */
export async function resumeOfflineAudiobookFromRecord(record: OfflineAudiobookRecord): Promise<OfflineAudiobookRecord> {
  return saveAudiobookOffline({
    userId: record.userId,
    detail: detailFromOfflineRecord(record),
    manifest: record.manifest,
    passwordProtected: record.passwordProtected,
  })
}

function detailFromOfflineRecord(record: OfflineAudiobookRecord): BookDetail {
  const card = record.card
  return {
    id: record.bookId,
    libraryId: record.libraryId,
    libraryName: '',
    status: card.status,
    folderPath: '',
    addedAt: card.addedAt,
    updatedAt: card.updatedAt,
    title: record.title,
    subtitle: card.subtitle ?? null,
    description: null,
    isbn10: null,
    isbn13: card.isbn13 ?? null,
    publisher: card.publisher ?? null,
    publishedDate: card.publishedDate ?? null,
    publishedYear: card.publishedYear ?? null,
    language: card.language ?? null,
    pageCount: card.pageCount ?? null,
    seriesName: card.seriesName ?? null,
    seriesIndex: card.seriesIndex ?? null,
    rating: card.rating ?? null,
    personalNote: null,
    personalNoteUpdatedAt: null,
    communityRatings: [],
    coverSource: record.hasCover ? 'extracted' : null,
    coverMedia: [],
    covers: { ebook: null, audio: null },
    coverVersion: record.coverVersion,
    hardcoverEditionId: null,
    providerIds: {},
    authors: record.authors.map((name, index) => ({ id: index + 1, name, sortName: null })),
    genres: [...(card.genres ?? [])],
    tags: [...(card.tags ?? [])],
    files: card.files.map((file) => ({
      id: file.id,
      format: file.format,
      role: file.role,
      sizeBytes: file.sizeBytes ?? null,
      absolutePath: '',
      createdAt: card.addedAt,
      filename: `${file.id}`,
      durationSeconds: null,
    })),
    lastWrittenAt: null,
    metadataScore: card.metadataScore ?? null,
    readStatus: card.readStatus ?? null,
    audioMetadata: null,
    readAloudSync: { mode: 'disabled', state: 'unavailable', unavailableReason: 'no_audio_files' },
    formatPriority: [],
    comicMetadata: null,
    customMetadata: [...(card.customMetadata ?? [])],
    lockedFields: [...(card.lockedFields ?? [])],
    collections: [],
    coverAspectRatio: card.coverAspectRatio,
  } as unknown as BookDetail
}

export function bindOfflineDownloadAutoResume(getUserId: () => number | null | undefined): () => void {
  const run = () => {
    const userId = getUserId()
    if (userId == null) return
    void resumeIncompleteOfflineDownloads(userId)
  }

  const onVisibility = () => {
    if (document.visibilityState === 'visible') run()
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', run)
  }
  run()

  return () => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility)
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', run)
    }
  }
}

async function measureCompletedCacheBytes(bookId: number, manifest: AudiobookManifest): Promise<number> {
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
