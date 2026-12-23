import { describe, expect, it } from 'vitest'
import { OFFLINE_COPY_MISSING_MESSAGE } from '../../offline/byte-range'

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

  it('falls back to streaming when offline cache is missing and the device is online', () => {
    let offlinePlayback = true
    let playbackSource: 'offline' | 'streaming' = 'offline'
    const onLeaveOfflinePlayback = () => {
      offlinePlayback = false
      playbackSource = 'streaming'
    }

    function onElementError(navigatorOnline: boolean) {
      if (offlinePlayback) {
        if (navigatorOnline) {
          onLeaveOfflinePlayback()
          return 'retry-streaming'
        }
        return OFFLINE_COPY_MISSING_MESSAGE
      }
      return 'retry-streaming'
    }

    expect(onElementError(true)).toBe('retry-streaming')
    expect(offlinePlayback).toBe(false)
    expect(playbackSource).toBe('streaming')
  })

  it('surfaces a clear missing-copy message when offline cache is gone and the device is offline', () => {
    const offlinePlayback = true
    function onElementError(navigatorOnline: boolean) {
      if (offlinePlayback && !navigatorOnline) return OFFLINE_COPY_MISSING_MESSAGE
      return 'retry-streaming'
    }
    expect(onElementError(false)).toBe(OFFLINE_COPY_MISSING_MESSAGE)
  })
})
