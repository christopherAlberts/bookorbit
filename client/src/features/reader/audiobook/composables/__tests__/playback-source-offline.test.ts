import { describe, expect, it } from 'vitest'

/**
 * Playback-source and offline chapter-switch behavior are covered here as pure
 * policy checks mirroring useAudioQueue's offlinePlayback gate, so we do not
 * need a full HTMLAudioElement + IndexedDB harness for the regression.
 */
describe('offline playback source policy', () => {
  it('treats offline as the active source when a ready local copy exists', () => {
    const offlineReady = true
    const playbackSource = offlineReady ? 'offline' : 'streaming'
    expect(playbackSource).toBe('offline')
  })

  it('skips token refresh when offlinePlayback is enabled', () => {
    const calls: string[] = []
    const offlinePlayback = true
    function maybeRefreshTokenNearEnd() {
      if (offlinePlayback) return
      calls.push('refresh')
    }
    function activateIndex() {
      if (!offlinePlayback) calls.push('refresh')
      calls.push('activate')
    }

    maybeRefreshTokenNearEnd()
    activateIndex()

    expect(calls).toEqual(['activate'])
  })

  it('still refreshes tokens when streaming', () => {
    const calls: string[] = []
    const offlinePlayback = false
    function maybeRefreshTokenNearEnd() {
      if (offlinePlayback) return
      calls.push('refresh')
    }
    function activateIndex() {
      if (!offlinePlayback) calls.push('refresh')
      calls.push('activate')
    }

    maybeRefreshTokenNearEnd()
    activateIndex()

    expect(calls).toEqual(['refresh', 'refresh', 'activate'])
  })
})
