/* global self, caches, Response, Headers */
/**
 * Service worker helper for offline audiobook Range (206) serving and offline covers.
 * Imported by Workbox generateSW via workbox.importScripts.
 *
 * When a downloaded asset exists in Cache Storage, serve it (with byte ranges via Blob.slice)
 * so HTMLAudioElement seeking works offline on Android Chrome and iOS Safari PWAs without
 * copying the full audiobook into the JS heap on every seek.
 * Offline covers stored at `/api/v1/books/:id/cover?offline=1` are served from the same cache.
 * Non-downloaded / online streaming requests are left for the network (and Workbox).
 */
;(() => {
  const CACHE_NAME = 'bookorbit-audiobook-offline-v1'
  const ASSET_PATH = /\/api\/v1\/audiobooks\/\d+\/assets\/[^/]+\/content\/?$/
  const COVER_PATH = /\/api\/v1\/books\/\d+\/cover\/?$/

  function parseByteRange(rangeHeader, size) {
    if (size <= 0) return { kind: 'unsatisfiable' }
    if (rangeHeader == null || String(rangeHeader).trim() === '') return { kind: 'invalid' }

    const trimmed = String(rangeHeader).trim()
    if (!trimmed.toLowerCase().startsWith('bytes=')) return { kind: 'invalid' }

    const spec = trimmed.slice('bytes='.length).trim()
    if (spec.includes(',')) return { kind: 'invalid' }

    const dash = spec.indexOf('-')
    if (dash < 0) return { kind: 'invalid' }

    const startRaw = spec.slice(0, dash)
    const endRaw = spec.slice(dash + 1)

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

  async function responseFromCachedBody(request, cached) {
    const blob = await cached.blob()
    const sizeHeader = cached.headers.get('Content-Length')
    const size = sizeHeader != null && Number.isFinite(Number(sizeHeader)) ? Number(sizeHeader) : blob.size

    const headers = new Headers()
    const contentType = cached.headers.get('Content-Type')
    if (contentType) headers.set('Content-Type', contentType)
    headers.set('Accept-Ranges', 'bytes')
    headers.set('Cache-Control', cached.headers.get('Cache-Control') || 'private, max-age=31536000, immutable')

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
      headers.set('Content-Range', 'bytes */' + size)
      return new Response(null, { status: 416, headers })
    }

    const start = parsed.range.start
    const end = parsed.range.end
    const slice = blob.slice(start, end + 1)
    headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
    headers.set('Content-Length', String(end - start + 1))
    return new Response(slice, { status: 206, headers })
  }

  function normalizeAssetCacheUrl(url) {
    // Strip recovery/query cache-busting so the offline key still matches.
    const parsed = new URL(url)
    parsed.search = ''
    parsed.hash = ''
    return parsed.pathname
  }

  function offlineCoverCacheKey(url) {
    // Keep ?offline=1 intact; drop unrelated query params.
    const parsed = new URL(url)
    const bookMatch = parsed.pathname.match(/^(\/api\/v1\/books\/\d+\/cover)\/?$/)
    if (!bookMatch) return null
    if (parsed.searchParams.get('offline') !== '1') return null
    return bookMatch[1] + '?offline=1'
  }

  function isOfflineCoverRequest(url) {
    try {
      const parsed = new URL(url)
      return COVER_PATH.test(parsed.pathname) && parsed.searchParams.get('offline') === '1'
    } catch {
      return false
    }
  }

  self.addEventListener('fetch', (event) => {
    const request = event.request
    if (request.method !== 'GET') return

    let pathname
    try {
      pathname = new URL(request.url).pathname
    } catch {
      return
    }

    if (ASSET_PATH.test(pathname)) {
      event.respondWith(
        (async () => {
          try {
            const cache = await caches.open(CACHE_NAME)
            const key = normalizeAssetCacheUrl(request.url)
            const cached = (await cache.match(key)) || (await cache.match(request.url))
            if (cached) return responseFromCachedBody(request, cached)
          } catch {
            // Fall through to network
          }
          return fetch(request)
        })(),
      )
      return
    }

    if (isOfflineCoverRequest(request.url)) {
      event.respondWith(
        (async () => {
          try {
            const cache = await caches.open(CACHE_NAME)
            const key = offlineCoverCacheKey(request.url)
            if (!key) return fetch(request)
            const cached = (await cache.match(key)) || (await cache.match(request.url))
            if (cached) return cached
          } catch {
            // Fall through to network
          }
          return fetch(request)
        })(),
      )
    }
  })
})()
