import { flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Listener = EventListenerOrEventListenerObject

const mocks = vi.hoisted(() => {
  const elements: MockAudio[] = []

  class MockAudio {
    static instances = elements
    #src = ''
    currentTime = 0
    duration = Number.NaN
    paused = true
    ended = false
    seeking = false
    defaultPlaybackRate = 1
    playbackRate = 1
    volume = 1
    preload = 'metadata'
    readyState = 0
    error: MediaError | null = null
    loads = 0
    plays = 0
    playImpl: (() => Promise<void>) | null = null
    readonly listeners = new Map<string, Set<Listener>>()

    constructor() {
      elements.push(this)
    }

    get src() {
      return this.#src
    }

    set src(value: string) {
      this.#src = value
      // Chromium/Safari reset playbackRate to defaultPlaybackRate on src assignment.
      this.playbackRate = this.defaultPlaybackRate
    }

    addEventListener(type: string, listener: Listener) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set())
      this.listeners.get(type)!.add(listener)
    }

    removeEventListener(type: string, listener: Listener) {
      this.listeners.get(type)?.delete(listener)
    }

    emit(type: string) {
      const event = new Event(type)
      for (const listener of this.listeners.get(type) ?? []) {
        if (typeof listener === 'function') listener(event)
        else listener.handleEvent(event)
      }
    }

    load() {
      this.loads++
      this.readyState = 1
      this.ended = false
      this.error = null
      this.playbackRate = this.defaultPlaybackRate
    }

    play() {
      this.plays++
      if (this.playImpl) return this.playImpl()
      this.paused = false
      this.ended = false
      this.emit('play')
      return Promise.resolve()
    }

    pause() {
      this.paused = true
      this.emit('pause')
    }

    removeAttribute(name: string) {
      if (name === 'src') this.#src = ''
    }

    emitLoaded(durationSeconds = 600) {
      this.duration = durationSeconds
      this.readyState = 4
      this.emit('loadedmetadata')
      this.emit('canplay')
    }

    emitError() {
      this.error = { code: 4, message: 'MEDIA_ERR_SRC_NOT_SUPPORTED' } as MediaError
      this.readyState = 0
      this.emit('error')
    }

    emitEnded() {
      this.ended = true
      this.paused = true
      this.currentTime = Number.isFinite(this.duration) ? this.duration : this.currentTime
      this.emit('ended')
      this.emit('pause')
    }
  }

  return { refresh: vi.fn<() => Promise<string>>(), elements, MockAudio }
})

vi.mock('@/lib/api', () => ({ refreshAccessToken: mocks.refresh }))
vi.stubGlobal('Audio', mocks.MockAudio)

import { howlerFormat, useAudioQueue } from './useAudioQueue'

const file = { assetId: 'aud_example', format: 'mp3', durationMs: 600_000 }
const contentUrl = '/api/v1/audiobooks/7/assets/aud_example/content'

describe('howlerFormat', () => {
  it('maps m4b to mp4 so Chrome canPlayType accepts the stream', () => {
    expect(howlerFormat('m4b')).toBe('mp4')
    expect(howlerFormat('M4B')).toBe('mp4')
    expect(howlerFormat('m4a')).toBe('m4a')
    expect(howlerFormat('mp3')).toBe('mp3')
  })
})

function deferred() {
  let resolve!: (value: string) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<string>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function primary(): InstanceType<typeof mocks.MockAudio> {
  // First constructed element is the playback node; second is the preload warmer.
  return mocks.elements[0]!
}

function preload(): InstanceType<typeof mocks.MockAudio> | undefined {
  return mocks.elements[1]
}

describe('useAudioQueue media error recovery', () => {
  beforeEach(() => {
    mocks.elements.length = 0
    mocks.refresh.mockReset()
    mocks.refresh.mockResolvedValue('fresh-token')
    vi.stubGlobal('Audio', mocks.MockAudio)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.stubGlobal('Audio', mocks.MockAudio)
  })

  it('renews the access cookie, resumes at the last known position, and preserves settings', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    const audio = primary()
    expect(audio.src).toBe(contentUrl)
    audio.emitLoaded()
    queue.setSpeed(1.5)
    queue.setVolume(0.4)
    queue.play()
    audio.currentTime = 143
    expect(queue.position()).toBe(143)

    audio.emitError()
    expect(queue.isPlaying.value).toBe(false)
    expect(queue.position()).toBe(143)
    await flushPromises()

    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(audio.src).toContain('recovery=')
    expect(audio.playbackRate).toBe(1.5)
    expect(audio.volume).toBe(0.4)
    expect(audio.loads).toBeGreaterThanOrEqual(2)
    audio.emitLoaded()
    await flushPromises()
    expect(audio.currentTime).toBe(143)
    expect(audio.plays).toBeGreaterThanOrEqual(1)
    expect(queue.isPlaying.value).toBe(true)
    expect(queue.loadError.value).toBeNull()
  })

  it('still retries media load after a failed refresh and preserves the resume position', async () => {
    mocks.refresh.mockRejectedValue(new Error('refresh failed'))
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    const audio = primary()
    audio.emitLoaded()
    queue.play()
    audio.currentTime = 120
    audio.emitError()
    await flushPromises()

    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(audio.src).toContain('recovery=')
    expect(queue.position()).toBe(120)
    expect(queue.loadError.value).toBeNull()

    audio.emitLoaded()
    await flushPromises()
    expect(audio.currentTime).toBe(120)
    expect(queue.isPlaying.value).toBe(true)
  })

  it('does not refresh indefinitely when the retried media load also fails', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    primary().emitError()
    await flushPromises()
    primary().emitError()

    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(queue.position()).toBe(120)
    expect(queue.loadError.value).toBe('Failed to load audio file')
  })

  it('can recover a later expiry after playback has successfully reloaded', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    primary().emitError()
    await flushPromises()
    primary().emitLoaded()
    await flushPromises()

    now.mockReturnValue(1_006_000)
    primary().emitError()
    await flushPromises()

    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    expect(queue.loadError.value).toBeNull()
  })

  it('does not resume playback if the user pauses while credentials refresh', async () => {
    const pending = deferred()
    mocks.refresh.mockReturnValue(pending.promise)
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    const audio = primary()
    audio.emitLoaded()
    queue.play()
    audio.emitError()
    queue.pause()
    pending.resolve('fresh-token')
    await flushPromises()
    audio.emitLoaded()
    await flushPromises()

    expect(queue.isPlaying.value).toBe(false)
  })

  it('ignores a refresh that completes after the queue is destroyed', async () => {
    const pending = deferred()
    mocks.refresh.mockReturnValue(pending.promise)
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    const audio = primary()
    const srcBeforeDestroy = audio.src
    audio.emitError()
    queue.destroy()
    pending.resolve('fresh-token')
    await flushPromises()

    // destroy() clears src via load(); a late refresh must not point it at the asset again.
    expect(audio.src).not.toContain(file.assetId)
    expect(audio.src).not.toBe(srcBeforeDestroy)
    expect(queue.loadError.value).toBeNull()
  })

  it('does not replace a different asset after navigation during refresh', async () => {
    const pending = deferred()
    mocks.refresh.mockReturnValue(pending.promise)
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const queue = useAudioQueue(7, [file, nextFile], vi.fn())
    queue.goToAsset(file.assetId, 120)
    primary().emitError()
    queue.nextFile()
    pending.resolve('fresh-token')
    await flushPromises()

    expect(queue.currentIndex.value).toBe(1)
    expect(primary().src).toContain('aud_next')
    expect(queue.loadError.value).toBeNull()
  })

  it('does not clamp seeks to 0 when live and file durations are still unknown', () => {
    const unknownDuration = { assetId: 'aud_unknown', format: 'mp3', durationMs: 0 }
    const queue = useAudioQueue(7, [unknownDuration], vi.fn())
    queue.goToAsset(unknownDuration.assetId, 0)
    const audio = primary()
    audio.readyState = 4
    audio.duration = 0
    queue.duration.value = 0

    queue.seek(143)

    expect(queue.position()).toBe(143)
  })

  it('does not clamp seeks to a short live duration when the manifest duration is longer', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 400)
    const audio = primary()
    audio.emitLoaded()
    audio.currentTime = 400
    queue.duration.value = 120

    queue.seek(390)

    expect(audio.currentTime).toBe(390)
    expect(queue.position()).toBe(390)
  })

  it('keeps the last known position while a seek is still pending load', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    const audio = primary()
    audio.readyState = 0
    audio.currentTime = 0

    queue.seek(200)
    expect(queue.position()).toBe(200)

    audio.currentTime = 0
    expect(queue.position()).toBe(200)
  })

  it('keeps the seek target when HTML5 transiently reports 0 mid-seek', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 180)
    const audio = primary()
    audio.emitLoaded()
    audio.currentTime = 180
    expect(queue.position()).toBe(180)

    queue.seek(170)
    audio.currentTime = 0
    expect(queue.position()).toBe(170)

    audio.currentTime = 170
    expect(queue.position()).toBe(170)
  })

  it('ignores a sudden zero while paused at a substantial position', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 240)
    const audio = primary()
    audio.emitLoaded()
    audio.currentTime = 240
    expect(queue.position()).toBe(240)

    queue.pause()
    audio.currentTime = 0
    expect(queue.position()).toBe(240)
  })

  it('skips backward and forward by seconds within a file after continuous playback', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    audio.emitLoaded()
    queue.play()

    audio.currentTime = 125
    expect(queue.position()).toBe(125)

    queue.seek(queue.position() - 10)
    expect(audio.currentTime).toBe(115)
    expect(queue.position()).toBe(115)

    audio.currentTime = 115
    queue.seek(queue.position() + 30)
    expect(audio.currentTime).toBe(145)
    expect(queue.position()).toBe(145)
  })

  it('loads m4b content URLs on the single playback element', () => {
    const m4b = { assetId: 'aud_m4b', format: 'm4b', durationMs: 600_000 }
    const queue = useAudioQueue(7, [m4b], vi.fn())
    queue.goToAsset(m4b.assetId, 0)

    expect(primary().src).toBe('/api/v1/audiobooks/7/assets/aud_m4b/content')
    expect(primary().preload).toBe('metadata')
  })

  it('plays after metadata when play is requested while still loading', async () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    audio.readyState = 1

    queue.play()
    expect(audio.plays).toBe(1)

    audio.emitLoaded()
    await flushPromises()
    expect(queue.isPlaying.value).toBe(true)
  })

  it('surfaces play errors instead of silently staying in a playing UI state', async () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    audio.emitLoaded()
    audio.play = () => {
      audio.plays++
      return Promise.reject(new Error('NotAllowedError: play blocked'))
    }
    queue.play()
    await flushPromises()

    expect(queue.isPlaying.value).toBe(false)
    expect(queue.loadError.value).toBe('NotAllowedError')
  })

  it('warms the next file and still advances when the preload warmer fails', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const queue = useAudioQueue(7, [file, nextFile], vi.fn())
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    const warmer = preload()
    expect(warmer?.src).toBe('/api/v1/audiobooks/7/assets/aud_next/content')

    warmer?.emitError()
    expect(queue.loadError.value).toBeNull()
    expect(queue.currentIndex.value).toBe(0)

    audio.emitLoaded()
    queue.play()
    queue.nextFile()
    queue.play()
    await flushPromises()

    expect(queue.currentIndex.value).toBe(1)
    expect(audio.src).toContain('aud_next')
    audio.emitLoaded()
    await flushPromises()
    expect(queue.isPlaying.value).toBe(true)
    expect(queue.loadError.value).toBeNull()
  })

  it('advances on native ended and continues playback on the same element', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const nextFile = { assetId: 'aud_chapter_2', format: 'mp3', durationMs: 600_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>((assetId) => {
      expect(assetId).toBe(file.assetId)
      queue.nextFile()
      queue.play()
    })
    const queue = useAudioQueue(7, [file, nextFile], onFileEnd)
    queue.goToAsset(file.assetId, 0)

    const audio = primary()
    audio.emitLoaded()
    queue.play()
    expect(queue.isPlaying.value).toBe(true)

    audio.emitEnded()
    expect(onFileEnd).toHaveBeenCalledOnce()
    expect(queue.currentIndex.value).toBe(1)
    expect(audio.src).toContain('aud_chapter_2')

    await flushPromises()
    audio.emitLoaded(300)
    await flushPromises()

    expect(audio.currentTime).toBe(0)
    expect(queue.isPlaying.value).toBe(true)
    expect(queue.loadError.value).toBeNull()
  })

  it('advances via EOF fallback when native ended never fires', () => {
    const nextFile = { assetId: 'aud_chapter_2', format: 'mp3', durationMs: 600_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>((assetId) => {
      expect(assetId).toBe(file.assetId)
      queue.activateIndex(1, 0)
      queue.play()
    })
    const queue = useAudioQueue(7, [file, nextFile], onFileEnd)
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    audio.emitLoaded(600)
    queue.play()

    // Stuck ~0.8s before duration without `ended` (production Part01 pattern).
    audio.currentTime = 599.2
    audio.paused = false
    audio.ended = false
    expect(queue.position()).toBe(599.2)
    expect(onFileEnd).not.toHaveBeenCalled()
    expect(queue.position()).toBe(599.2)
    expect(onFileEnd).not.toHaveBeenCalled()

    queue.position()
    expect(onFileEnd).toHaveBeenCalledOnce()
    expect(queue.currentIndex.value).toBe(1)
  })

  it('advances when Play is pressed while parked at EOF of a non-final file', () => {
    const nextFile = { assetId: 'aud_chapter_2', format: 'mp3', durationMs: 2_853_000 }
    const part = { assetId: 'aud_part04', format: 'mp3', durationMs: 2_853_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>((assetId) => {
      expect(assetId).toBe(part.assetId)
      queue.activateIndex(1, 0)
      queue.play()
    })
    const queue = useAudioQueue(7, [part, nextFile], onFileEnd)
    queue.goToAsset(part.assetId, 2853)
    const audio = primary()
    audio.emitLoaded(2853.355)
    audio.currentTime = 2853
    audio.paused = true
    expect(queue.position()).toBe(2853)

    queue.play()

    expect(onFileEnd).toHaveBeenCalledOnce()
    expect(queue.currentIndex.value).toBe(1)
    expect(audio.src).toContain('aud_chapter_2')
  })

  it('advances immediately when the element pauses at EOF while play was still requested', () => {
    const nextFile = { assetId: 'aud_chapter_2', format: 'mp3', durationMs: 3_158_000 }
    const part = { assetId: 'aud_part02', format: 'mp3', durationMs: 3_158_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>((assetId) => {
      expect(assetId).toBe(part.assetId)
      queue.activateIndex(1, 0)
      queue.play()
    })
    const queue = useAudioQueue(7, [part, nextFile], onFileEnd)
    queue.goToAsset(part.assetId, 0)
    const audio = primary()
    audio.emitLoaded(3158)
    queue.play()

    audio.currentTime = 3157.78
    audio.paused = true
    audio.ended = false
    queue.position()

    expect(onFileEnd).toHaveBeenCalledOnce()
    expect(queue.currentIndex.value).toBe(1)
  })

  it('proactively refreshes the access token near the end of a file', () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const longFile = { assetId: 'aud_long', format: 'mp3', durationMs: 600_000 }
    const queue = useAudioQueue(7, [longFile], vi.fn())
    queue.goToAsset(longFile.assetId, 0)
    const audio = primary()
    audio.emitLoaded(600)
    queue.play()

    audio.currentTime = 560
    queue.position()

    expect(mocks.refresh).toHaveBeenCalledOnce()

    audio.currentTime = 570
    queue.position()
    expect(mocks.refresh).toHaveBeenCalledOnce()
  })

  it('refreshes before activating the next file and still advances if refresh fails', async () => {
    mocks.refresh.mockRejectedValue(new Error('offline'))
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const queue = useAudioQueue(7, [file, nextFile], vi.fn())
    queue.goToAsset(file.assetId, 0)
    primary().emitLoaded()
    queue.play()

    mocks.refresh.mockClear()
    queue.nextFile()
    await flushPromises()

    expect(mocks.refresh).toHaveBeenCalled()
    expect(queue.currentIndex.value).toBe(1)
    expect(primary().src).toContain('aud_next')
  })

  it('rebuilds a fresh media load and resumes when play is tapped after loadError', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 180)
    const audio = primary()
    audio.emitLoaded()
    queue.play()
    audio.currentTime = 180

    audio.emitError()
    await flushPromises()
    audio.emitError()
    expect(queue.loadError.value).toBe('Failed to load audio file')
    expect(queue.isPlaying.value).toBe(false)
    expect(queue.position()).toBe(180)

    mocks.refresh.mockClear()
    queue.play()
    await flushPromises()

    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(queue.loadError.value).toBeNull()
    expect(audio.src).toContain('recovery=')
    audio.emitLoaded()
    await flushPromises()

    expect(audio.currentTime).toBe(180)
    expect(queue.isPlaying.value).toBe(true)
    expect(queue.loadError.value).toBeNull()
  })

  it('still rebuilds and retries play when the explicit refresh fails', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 90)
    primary().emitError()
    await flushPromises()
    primary().emitError()
    expect(queue.loadError.value).toBe('Failed to load audio file')

    mocks.refresh.mockRejectedValue(new Error('refresh failed'))
    queue.play()
    await flushPromises()

    const audio = primary()
    audio.emitLoaded()
    await flushPromises()
    expect(audio.currentTime).toBe(90)
    expect(queue.isPlaying.value).toBe(true)
  })

  it('falls back from offlinePlayback to streaming when Cache Storage is missing and the device is online', async () => {
    const onLeave = vi.fn<() => void>()
    vi.stubGlobal('navigator', { onLine: true })
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn<() => void>(), {
      offlinePlayback: true,
      onLeaveOfflinePlayback: onLeave,
    })
    queue.goToAsset(file.assetId, 40)
    const audio = primary()
    audio.emitLoaded()
    queue.play()
    audio.currentTime = 40

    mocks.refresh.mockClear()
    audio.emitError()
    await flushPromises()

    expect(onLeave).toHaveBeenCalledOnce()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(audio.src).toContain('recovery=')
    expect(queue.loadError.value).toBeNull()
    audio.emitLoaded()
    await flushPromises()
    expect(audio.currentTime).toBe(40)
  })

  it('surfaces a missing-copy message when offlinePlayback fails while the device is offline', async () => {
    const onLeave = vi.fn<() => void>()
    vi.stubGlobal('navigator', { onLine: false })
    const queue = useAudioQueue(7, [file], vi.fn<() => void>(), {
      offlinePlayback: true,
      onLeaveOfflinePlayback: onLeave,
    })
    queue.goToAsset(file.assetId, 20)
    primary().emitLoaded()
    queue.play()

    primary().emitError()
    await flushPromises()

    expect(onLeave).not.toHaveBeenCalled()
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(queue.loadError.value).toMatch(/missing from this device/i)
  })

  it('does not infinite-loop automatic recovery while offline, but play always gets another attempt', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_000_000)
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 50)
    const audio = primary()
    audio.emitError()
    await flushPromises()
    audio.emitError()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(queue.loadError.value).toBe('Failed to load audio file')
    const loadsAfterExhausted = audio.loads

    mocks.refresh.mockClear()
    queue.play()
    await flushPromises()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(audio.loads).toBeGreaterThan(loadsAfterExhausted)

    audio.emitError()
    await flushPromises()
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    audio.emitError()
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    expect(queue.loadError.value).toBe('Failed to load audio file')

    now.mockReturnValue(2_001_000)
    mocks.refresh.mockClear()
    queue.play()
    await flushPromises()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    audio.emitLoaded()
    await flushPromises()
    expect(queue.isPlaying.value).toBe(true)
  })

  it('reuses one playback element across file boundaries (gesture-blessed)', async () => {
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>(() => {
      queue.activateIndex(1, 0)
      queue.play()
    })
    const queue = useAudioQueue(7, [file, nextFile], onFileEnd)
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    const elementCountAfterInit = mocks.elements.length
    audio.emitLoaded()
    queue.play()
    audio.emitEnded()
    await flushPromises()
    audio.emitLoaded()
    await flushPromises()

    expect(mocks.elements.length).toBe(elementCountAfterInit)
    expect(queue.currentIndex.value).toBe(1)
    expect(queue.isPlaying.value).toBe(true)
  })

  it('preserves playbackRate and volume across src switches and loadedmetadata', async () => {
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>(() => {
      queue.activateIndex(1, 0)
      queue.play()
    })
    const queue = useAudioQueue(7, [file, nextFile], onFileEnd)
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    audio.emitLoaded()
    queue.setSpeed(1.5)
    queue.setVolume(0.4)
    expect(audio.defaultPlaybackRate).toBe(1.5)
    expect(audio.playbackRate).toBe(1.5)
    expect(audio.volume).toBe(0.4)
    queue.play()

    audio.emitEnded()
    expect(audio.src).toContain('aud_next')
    // src assignment in the mock resets playbackRate to defaultPlaybackRate; loadMedia must re-apply.
    expect(audio.defaultPlaybackRate).toBe(1.5)
    expect(audio.playbackRate).toBe(1.5)
    expect(audio.volume).toBe(0.4)

    // Simulate a browser that also resets rate on load before metadata arrives.
    audio.playbackRate = 1
    audio.emitLoaded(300)
    await flushPromises()
    expect(audio.playbackRate).toBe(1.5)
    expect(audio.volume).toBe(0.4)
  })

  it('ignores AbortError and stale tryPlay rejections after advancing', async () => {
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    let rejectPlay!: (reason: unknown) => void
    const onFileEnd = vi.fn<(assetId: string) => void>(() => {
      queue.activateIndex(1, 0)
      queue.play()
    })
    const queue = useAudioQueue(7, [file, nextFile], onFileEnd)
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    audio.emitLoaded()

    audio.playImpl = () =>
      new Promise<void>((_resolve, reject) => {
        rejectPlay = reject
      })
    queue.play()
    expect(audio.plays).toBe(1)

    // Advance while the first play() promise is still pending.
    audio.playImpl = null
    audio.emitEnded()
    expect(queue.currentIndex.value).toBe(1)
    audio.emitLoaded(300)
    await flushPromises()
    expect(queue.isPlaying.value).toBe(true)
    expect(queue.loadError.value).toBeNull()

    rejectPlay(new DOMException('The play() request was interrupted', 'AbortError'))
    await flushPromises()
    expect(queue.loadError.value).toBeNull()
    expect(queue.isPlaying.value).toBe(true)
  })

  it('does not swallow a real user pause after a chapter transition', async () => {
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>(() => {
      queue.activateIndex(1, 0)
      queue.play()
    })
    const queue = useAudioQueue(7, [file, nextFile], onFileEnd)
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    audio.emitLoaded()
    queue.play()
    audio.emitEnded()
    await flushPromises()
    audio.emitLoaded(300)
    await flushPromises()
    expect(queue.isPlaying.value).toBe(true)

    // Explicit Pause after the transition must always win.
    queue.pause()
    expect(queue.isPlaying.value).toBe(false)

    audio.emit('canplay')
    await flushPromises()
    expect(queue.isPlaying.value).toBe(false)
    expect(audio.paused).toBe(true)
  })

  it('treats lock-screen / Bluetooth pause as genuine: no canplay resume and no EOF advance', async () => {
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>(() => {
      queue.activateIndex(1, 0)
      queue.play()
    })
    const queue = useAudioQueue(7, [file, nextFile], onFileEnd)
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    audio.emitLoaded(600)
    queue.play()
    expect(queue.isPlaying.value).toBe(true)

    // External pause near EOF (headset / lock screen / OS focus).
    audio.currentTime = 599.2
    audio.pause()
    expect(queue.isPlaying.value).toBe(false)

    audio.emit('canplay')
    await flushPromises()
    expect(queue.isPlaying.value).toBe(false)
    expect(onFileEnd).not.toHaveBeenCalled()

    // Watchdog must not advance while the user is paused.
    queue.position()
    queue.position()
    queue.position()
    expect(onFileEnd).not.toHaveBeenCalled()
    expect(queue.currentIndex.value).toBe(0)
  })

  it('does not EOF-advance while buffering near the end (readyState < HAVE_CURRENT_DATA)', () => {
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>(() => {
      queue.activateIndex(1, 0)
      queue.play()
    })
    const queue = useAudioQueue(7, [file, nextFile], onFileEnd)
    queue.goToAsset(file.assetId, 0)
    const audio = primary()
    audio.emitLoaded(600)
    queue.play()

    // Network stall ~2s before EOF: HAVE_METADATA only, still "playing".
    audio.currentTime = 598
    audio.paused = false
    audio.ended = false
    audio.seeking = false
    audio.readyState = 1

    expect(queue.position()).toBe(598)
    expect(queue.position()).toBe(598)
    expect(queue.position()).toBe(598)
    expect(onFileEnd).not.toHaveBeenCalled()
    expect(queue.currentIndex.value).toBe(0)

    // Once data is available again and the playhead is still stuck near EOF, advance.
    audio.readyState = 4
    queue.position()
    queue.position()
    queue.position()
    expect(onFileEnd).toHaveBeenCalledOnce()
    expect(queue.currentIndex.value).toBe(1)
  })
})
