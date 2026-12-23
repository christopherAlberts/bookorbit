/**
 * Parse and serve HTTP byte-range responses from a full cached body.
 * Used by the service worker (and unit tests) so HTMLAudioElement can seek offline.
 *
 * Prefer Blob.slice over ArrayBuffer so large .m4b files are not copied into the JS
 * heap on every Range seek (mobile Service Worker OOM risk).
 */

export interface ParsedByteRange {
  start: number
  end: number
}

export type ByteRangeParseResult = { kind: 'unsatisfiable' } | { kind: 'invalid' } | { kind: 'ok'; range: ParsedByteRange }

/**
 * Parse a single `bytes=start-end` Range header against `size` bytes.
 * Multi-range requests are treated as invalid (audio elements send one range).
 */
export function parseByteRange(rangeHeader: string | null | undefined, size: number): ByteRangeParseResult {
  if (size <= 0) return { kind: 'unsatisfiable' }
  if (rangeHeader == null || rangeHeader.trim() === '') return { kind: 'invalid' }

  const trimmed = rangeHeader.trim()
  if (!trimmed.toLowerCase().startsWith('bytes=')) return { kind: 'invalid' }

  const spec = trimmed.slice('bytes='.length).trim()
  if (spec.includes(',')) return { kind: 'invalid' }

  const dash = spec.indexOf('-')
  if (dash < 0) return { kind: 'invalid' }

  const startRaw = spec.slice(0, dash)
  const endRaw = spec.slice(dash + 1)

  // Suffix form: bytes=-N (last N bytes)
  if (startRaw === '') {
    const suffix = Number(endRaw)
    if (!Number.isInteger(suffix) || suffix <= 0) return { kind: 'invalid' }
    const start = Math.max(0, size - suffix)
    return { kind: 'ok', range: { start, end: size - 1 } }
  }

  const start = Number(startRaw)
  if (!Number.isInteger(start) || start < 0) return { kind: 'invalid' }
  if (start >= size) return { kind: 'unsatisfiable' }

  if (endRaw === '') {
    return { kind: 'ok', range: { start, end: size - 1 } }
  }

  const end = Number(endRaw)
  if (!Number.isInteger(end) || end < start) return { kind: 'invalid' }

  return { kind: 'ok', range: { start, end: Math.min(end, size - 1) } }
}

export function contentRangeHeader(start: number, end: number, size: number): string {
  return `bytes ${start}-${end}/${size}`
}

/**
 * Build a Response for a cached full body, honoring Range when present.
 * Returns 206 Partial Content for valid ranges, 416 when unsatisfiable, or 200 for full body.
 * Uses Blob.slice so large audiobooks are not loaded into an ArrayBuffer on every seek.
 */
export async function responseFromCachedBody(request: Request, cached: Response): Promise<Response> {
  const blob = await cached.blob()
  const sizeHeader = cached.headers.get('Content-Length')
  const size = sizeHeader != null && Number.isFinite(Number(sizeHeader)) ? Number(sizeHeader) : blob.size

  const headers = new Headers()
  const contentType = cached.headers.get('Content-Type')
  if (contentType) headers.set('Content-Type', contentType)
  headers.set('Accept-Ranges', 'bytes')
  headers.set('Cache-Control', cached.headers.get('Cache-Control') ?? 'private, max-age=31536000, immutable')

  const etag = cached.headers.get('ETag')
  if (etag) headers.set('ETag', etag)
  const lastModified = cached.headers.get('Last-Modified')
  if (lastModified) headers.set('Last-Modified', lastModified)

  const rangeHeader = request.headers.get('Range')
  if (!rangeHeader) {
    headers.set('Content-Length', String(size))
    return new Response(blob, { status: 200, headers })
  }

  const parsed = parseByteRange(rangeHeader, size)
  if (parsed.kind === 'invalid') {
    headers.set('Content-Length', String(size))
    return new Response(blob, { status: 200, headers })
  }
  if (parsed.kind === 'unsatisfiable') {
    headers.set('Content-Range', `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }

  const { start, end } = parsed.range
  const slice = blob.slice(start, end + 1)
  headers.set('Content-Range', contentRangeHeader(start, end, size))
  headers.set('Content-Length', String(end - start + 1))
  return new Response(slice, { status: 206, headers })
}

/** Match audiobook asset content URLs the offline SW should intercept. */
export function isAudiobookAssetContentUrl(url: string | URL): boolean {
  try {
    const pathname = typeof url === 'string' ? new URL(url, 'http://local.invalid').pathname : url.pathname
    return /\/api\/v1\/audiobooks\/\d+\/assets\/[^/]+\/content\/?$/.test(pathname)
  } catch {
    return false
  }
}

/** Match offline cover URLs stored with the `?offline=1` cache key. */
export function isOfflineCoverUrl(url: string | URL): boolean {
  try {
    const parsed = typeof url === 'string' ? new URL(url, 'http://local.invalid') : url
    if (!/\/api\/v1\/books\/\d+\/cover\/?$/.test(parsed.pathname)) return false
    return parsed.searchParams.get('offline') === '1'
  } catch {
    return false
  }
}

/** Stable Cache Storage key for an asset (pathname only; recovery query is stripped by the SW). */
export function audiobookAssetCacheKey(bookId: number, assetId: string): string {
  return `/api/v1/audiobooks/${bookId}/assets/${assetId}/content`
}

/** Stable Cache Storage key for a cover; keep `?offline=1` so the SW can match it. */
export function audiobookCoverCacheKey(bookId: number): string {
  return `/api/v1/books/${bookId}/cover?offline=1`
}

export const OFFLINE_AUDIOBOOK_CACHE_NAME = 'bookorbit-audiobook-offline-v1'

/** Clear message when Cache Storage was evicted but IndexedDB still says ready. */
export const OFFLINE_COPY_MISSING_MESSAGE =
  'Offline copy is missing from this device. Re-download the audiobook or stream online when you reconnect.'
