import { describe, expect, it, vi } from 'vitest'
import {
  audiobookAssetCacheKey,
  audiobookCoverCacheKey,
  contentRangeHeader,
  isAudiobookAssetContentUrl,
  isOfflineCoverUrl,
  parseByteRange,
  responseFromCachedBody,
} from '../byte-range'

describe('parseByteRange', () => {
  it('parses inclusive start-end ranges', () => {
    expect(parseByteRange('bytes=0-99', 1000)).toEqual({ kind: 'ok', range: { start: 0, end: 99 } })
  })

  it('parses open-ended ranges', () => {
    expect(parseByteRange('bytes=500-', 1000)).toEqual({ kind: 'ok', range: { start: 500, end: 999 } })
  })

  it('parses suffix ranges', () => {
    expect(parseByteRange('bytes=-100', 1000)).toEqual({ kind: 'ok', range: { start: 900, end: 999 } })
  })

  it('clamps the end to the last byte', () => {
    expect(parseByteRange('bytes=0-9999', 1000)).toEqual({ kind: 'ok', range: { start: 0, end: 999 } })
  })

  it('marks ranges past the end as unsatisfiable', () => {
    expect(parseByteRange('bytes=1000-', 1000)).toEqual({ kind: 'unsatisfiable' })
  })

  it('rejects multi-range and malformed headers', () => {
    expect(parseByteRange('bytes=0-1,2-3', 1000).kind).toBe('invalid')
    expect(parseByteRange('items=0-1', 1000).kind).toBe('invalid')
    expect(parseByteRange(null, 1000).kind).toBe('invalid')
  })
})

describe('responseFromCachedBody', () => {
  it('returns 200 for a full request using Blob without arrayBuffer', async () => {
    const body = new Uint8Array([1, 2, 3, 4, 5])
    const cached = new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '5' },
    })
    const arrayBufferSpy = vi.spyOn(cached, 'arrayBuffer')
    const response = await responseFromCachedBody(new Request('https://example.test/audio'), cached)
    expect(arrayBufferSpy).not.toHaveBeenCalled()
    expect(response.status).toBe(200)
    expect(response.headers.get('Accept-Ranges')).toBe('bytes')
    expect(response.headers.get('Content-Length')).toBe('5')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5]))
  })

  it('returns 206 Partial Content via blob.slice for a valid Range', async () => {
    const body = new Uint8Array([10, 20, 30, 40, 50])
    const cached = new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '5' },
    })
    const arrayBufferSpy = vi.spyOn(cached, 'arrayBuffer')
    const request = new Request('https://example.test/audio', { headers: { Range: 'bytes=1-3' } })
    const response = await responseFromCachedBody(request, cached)

    expect(arrayBufferSpy).not.toHaveBeenCalled()
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe(contentRangeHeader(1, 3, 5))
    expect(response.headers.get('Content-Length')).toBe('3')
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([20, 30, 40]))
    arrayBufferSpy.mockRestore()
  })

  it('uses blob.size when Content-Length is missing', async () => {
    const body = new Uint8Array([1, 2, 3, 4])
    const cached = new Response(body, {
      status: 200,
      headers: { 'Content-Type': 'audio/mpeg' },
    })
    const request = new Request('https://example.test/audio', { headers: { Range: 'bytes=1-2' } })
    const response = await responseFromCachedBody(request, cached)
    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe(contentRangeHeader(1, 2, 4))
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([2, 3]))
  })

  it('returns 416 when the range is unsatisfiable', async () => {
    const cached = new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'Content-Length': '3' },
    })
    const request = new Request('https://example.test/audio', { headers: { Range: 'bytes=10-' } })
    const response = await responseFromCachedBody(request, cached)
    expect(response.status).toBe(416)
    expect(response.headers.get('Content-Range')).toBe('bytes */3')
  })
})

describe('audiobook asset and cover URL helpers', () => {
  it('matches content URLs and builds stable cache keys', () => {
    expect(isAudiobookAssetContentUrl('/api/v1/audiobooks/42/assets/abc/content')).toBe(true)
    expect(isAudiobookAssetContentUrl('/api/v1/audiobooks/42/assets/abc/content?recovery=1')).toBe(true)
    expect(isAudiobookAssetContentUrl('/api/v1/books/42/cover')).toBe(false)
    expect(audiobookAssetCacheKey(42, 'abc')).toBe('/api/v1/audiobooks/42/assets/abc/content')
  })

  it('matches offline cover URLs with ?offline=1 intact', () => {
    expect(isOfflineCoverUrl('/api/v1/books/42/cover?offline=1')).toBe(true)
    expect(isOfflineCoverUrl('/api/v1/books/42/cover?offline=1&t=v1')).toBe(true)
    expect(isOfflineCoverUrl('/api/v1/books/42/cover')).toBe(false)
    expect(isOfflineCoverUrl('/api/v1/books/42/cover?medium=audio')).toBe(false)
    expect(audiobookCoverCacheKey(42)).toBe('/api/v1/books/42/cover?offline=1')
  })
})
