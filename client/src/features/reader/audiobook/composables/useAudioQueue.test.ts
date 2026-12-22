import { flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const howls: MockHowl[] = []
  class MockHowl {
    readonly options: Record<string, unknown>
    readonly handlers = new Map<string, () => void>()
    stateValue = 'unloaded'
    position = 0
    loads = 0
    plays = 0
    unloaded = false

    constructor(options: Record<string, unknown>) {
      this.options = options
      howls.push(this)
    }

    state() {
      return this.stateValue
    }
    once(event: string, handler: () => void) {
      this.handlers.set(event, handler)
      return this
    }
    load() {
      this.loads++
      this.stateValue = 'loading'
      return this
    }
    emitLoad() {
      this.stateValue = 'loaded'
      ;(this.options.onload as () => void)()
      this.handlers.get('load')?.()
    }
    emitError() {
      this.stateValue = 'unloaded'
      ;(this.options.onloaderror as (id: number, code: number) => void)(1, 4)
    }
    emitPlayError(message = 'Playback failed') {
      ;(this.options.onplayerror as (id: number, err: unknown) => void)(1, message)
    }
    emitEnd() {
      ;(this.options.onend as () => void)()
    }
    play() {
      this.plays++
      ;(this.options.onplay as () => void)()
      return 1
    }
    pause() {
      ;(this.options.onpause as () => void)()
      return this
    }
    seek(position?: number) {
      if (position !== undefined) this.position = position
      return this.position
    }
    duration() {
      return 600
    }
    rate() {
      return this
    }
    volume() {
      return this
    }
    stop() {
      ;(this.options.onstop as () => void)()
      return this
    }
    unload() {
      this.unloaded = true
      this.stateValue = 'unloaded'
      return this
    }
  }
  return { refresh: vi.fn<() => Promise<string>>(), howls, MockHowl }
})

vi.mock('@/lib/api', () => ({ refreshAccessToken: mocks.refresh }))
vi.mock('howler', () => ({ Howl: mocks.MockHowl }))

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

describe('useAudioQueue media error recovery', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mocks.howls.length = 0
    mocks.refresh.mockReset()
  })

  it('renews the access cookie, resumes at the last known position, and preserves settings', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    const original = mocks.howls[0]!
    original.emitLoad()
    queue.setSpeed(1.5)
    queue.setVolume(0.4)
    queue.play()
    original.seek(143)
    expect(queue.position()).toBe(143)

    original.emitError()
    expect(queue.isPlaying.value).toBe(false)
    expect(queue.position()).toBe(143)
    await flushPromises()

    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(original.unloaded).toBe(true)
    const retry = mocks.howls[1]!
    expect(retry.options).toMatchObject({ src: [contentUrl], rate: 1.5, volume: 0.4 })
    expect(retry.loads).toBe(1)
    retry.emitLoad()
    expect(retry.position).toBe(143)
    expect(retry.plays).toBe(1)
    expect(queue.isPlaying.value).toBe(true)
    expect(queue.loadError.value).toBeNull()
  })

  it('still retries media load after a failed refresh and preserves the resume position', async () => {
    mocks.refresh.mockRejectedValue(new Error('refresh failed'))
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    const original = mocks.howls[0]!
    original.emitLoad()
    queue.play()
    original.seek(120)
    original.emitError()
    await flushPromises()

    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(original.unloaded).toBe(true)
    const retry = mocks.howls[1]!
    expect(retry.loads).toBe(1)
    expect(queue.position()).toBe(120)
    expect(queue.loadError.value).toBeNull()

    retry.emitLoad()
    expect(retry.position).toBe(120)
    expect(retry.plays).toBe(1)
    expect(queue.isPlaying.value).toBe(true)
  })

  it('does not refresh indefinitely when the retried media load also fails', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    mocks.howls[0]!.emitError()
    await flushPromises()
    mocks.howls[1]!.emitError()

    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.howls).toHaveLength(2)
    expect(queue.position()).toBe(120)
    expect(queue.loadError.value).toBe('Failed to load audio file')
  })

  it('can recover a later expiry after playback has successfully reloaded', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    mocks.howls[0]!.emitError()
    await flushPromises()
    mocks.howls[1]!.emitLoad()

    now.mockReturnValue(1_006_000)
    mocks.howls[1]!.emitError()
    await flushPromises()

    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    expect(mocks.howls).toHaveLength(3)
    expect(queue.loadError.value).toBeNull()
  })

  it('does not resume playback if the user pauses while credentials refresh', async () => {
    const pending = deferred()
    mocks.refresh.mockReturnValue(pending.promise)
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    const original = mocks.howls[0]!
    original.emitLoad()
    queue.play()
    original.emitError()
    queue.pause()
    pending.resolve('fresh-token')
    await flushPromises()
    const retry = mocks.howls[1]!
    retry.emitLoad()

    expect(retry.position).toBe(120)
    expect(retry.plays).toBe(0)
    expect(queue.isPlaying.value).toBe(false)
  })

  it('ignores a refresh that completes after the queue is destroyed', async () => {
    const pending = deferred()
    mocks.refresh.mockReturnValue(pending.promise)
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    mocks.howls[0]!.emitError()
    queue.destroy()
    pending.resolve('fresh-token')
    await flushPromises()

    expect(mocks.howls).toHaveLength(1)
    expect(queue.loadError.value).toBeNull()
  })

  it('does not replace a different asset after navigation during refresh', async () => {
    const pending = deferred()
    mocks.refresh.mockReturnValue(pending.promise)
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const queue = useAudioQueue(7, [file, nextFile], vi.fn())
    queue.goToAsset(file.assetId, 120)
    mocks.howls[0]!.emitError()
    queue.nextFile()
    pending.resolve('fresh-token')
    await flushPromises()

    expect(queue.currentIndex.value).toBe(1)
    expect(mocks.howls).toHaveLength(2)
    expect(queue.loadError.value).toBeNull()
  })

  it('does not clamp seeks to 0 when live and file durations are still unknown', () => {
    const unknownDuration = { assetId: 'aud_unknown', format: 'mp3', durationMs: 0 }
    const queue = useAudioQueue(7, [unknownDuration], vi.fn())
    queue.goToAsset(unknownDuration.assetId, 0)
    const howl = mocks.howls[0]!
    howl.stateValue = 'loaded'
    howl.duration = () => 0
    queue.duration.value = 0

    queue.seek(143)

    expect(howl.position).toBe(143)
    expect(queue.position()).toBe(143)
  })

  it('does not clamp seeks to a short live duration when the manifest duration is longer', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 400)
    const howl = mocks.howls[0]!
    howl.emitLoad()
    howl.position = 400
    // Simulate Howler reporting only a short/wrong duration while playback is already past it.
    queue.duration.value = 120

    queue.seek(390)

    expect(howl.position).toBe(390)
    expect(queue.position()).toBe(390)
  })

  it('keeps the last known position while a seek is still pending load', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 120)
    const howl = mocks.howls[0]!
    howl.stateValue = 'loading'
    howl.position = 0

    queue.seek(200)
    expect(queue.position()).toBe(200)

    howl.position = 0
    expect(queue.position()).toBe(200)
  })

  it('keeps the seek target when Howler transiently reports 0 mid-seek', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 180)
    const howl = mocks.howls[0]!
    howl.emitLoad()
    howl.position = 180
    expect(queue.position()).toBe(180)

    queue.seek(170)
    // HTML5 currentTime often reads 0 while Howler's pause-then-seek settles.
    howl.position = 0
    expect(queue.position()).toBe(170)

    howl.position = 170
    expect(queue.position()).toBe(170)
  })

  it('ignores a sudden Howler zero while paused at a substantial position', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 240)
    const howl = mocks.howls[0]!
    howl.emitLoad()
    howl.position = 240
    expect(queue.position()).toBe(240)

    queue.pause()
    howl.position = 0
    expect(queue.position()).toBe(240)
  })

  it('skips backward and forward by seconds within a file after continuous playback', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 0)
    const howl = mocks.howls[0]!
    howl.emitLoad()
    queue.play()

    // Simulate the ticker advancing with live Howler time (no manual seeks yet).
    howl.position = 125
    expect(queue.position()).toBe(125)

    queue.seek(queue.position() - 10)
    expect(howl.position).toBe(115)
    expect(queue.position()).toBe(115)

    howl.position = 115
    queue.seek(queue.position() + 30)
    expect(howl.position).toBe(145)
    expect(queue.position()).toBe(145)
  })

  it('passes Chrome-safe Howler options for m4b assets', () => {
    const m4b = { assetId: 'aud_m4b', format: 'm4b', durationMs: 600_000 }
    const queue = useAudioQueue(7, [m4b], vi.fn())
    queue.goToAsset(m4b.assetId, 0)

    expect(mocks.howls[0]!.options).toMatchObject({
      format: ['mp4'],
      html5: true,
      preload: 'metadata',
    })
  })

  it('plays after load when play is requested while the Howl is still loading', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 0)
    const howl = mocks.howls[0]!
    howl.stateValue = 'loading'

    queue.play()
    expect(howl.plays).toBe(0)

    howl.emitLoad()
    expect(howl.plays).toBe(1)
    expect(queue.isPlaying.value).toBe(true)
  })

  it('surfaces play errors instead of silently staying in a playing UI state', () => {
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 0)
    const howl = mocks.howls[0]!
    howl.emitLoad()
    queue.play()
    expect(queue.isPlaying.value).toBe(true)

    howl.emitPlayError('NotAllowedError')
    expect(queue.isPlaying.value).toBe(false)
    expect(queue.loadError.value).toBe('NotAllowedError')
  })

  it('evicts a preloaded neighbour that fails so advancing creates a fresh Howl', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const nextFile = { assetId: 'aud_next', format: 'mp3', durationMs: 600_000 }
    const queue = useAudioQueue(7, [file, nextFile], vi.fn())
    queue.goToAsset(file.assetId, 0)
    const current = mocks.howls[0]!
    const neighbour = mocks.howls[1]!
    expect(neighbour.options).toMatchObject({ src: ['/api/v1/audiobooks/7/assets/aud_next/content'] })

    neighbour.emitError()
    expect(neighbour.unloaded).toBe(true)
    expect(queue.loadError.value).toBeNull()
    expect(queue.currentIndex.value).toBe(0)

    current.emitLoad()
    queue.play()
    queue.nextFile()
    queue.play()
    await flushPromises()

    expect(queue.currentIndex.value).toBe(1)
    const replacement = mocks.howls.find((howl) => howl !== current && howl !== neighbour && !howl.unloaded)
    expect(replacement).toBeDefined()
    replacement!.emitLoad()
    expect(replacement!.plays).toBe(1)
    expect(queue.isPlaying.value).toBe(true)
    expect(queue.loadError.value).toBeNull()
  })

  it('advances on file end after a neighbour preload failure, refreshing and continuing playback', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const nextFile = { assetId: 'aud_chapter_2', format: 'mp3', durationMs: 600_000 }
    const onFileEnd = vi.fn<(assetId: string) => void>((assetId) => {
      expect(assetId).toBe(file.assetId)
      queue.nextFile()
      queue.play()
    })
    const queue = useAudioQueue(7, [file, nextFile], onFileEnd)
    queue.goToAsset(file.assetId, 0)

    const first = mocks.howls[0]!
    const preloadedNext = mocks.howls[1]!
    first.emitLoad()
    queue.play()
    expect(queue.isPlaying.value).toBe(true)

    // Auth cookie expired while the next chapter was preloading.
    preloadedNext.emitError()
    expect(preloadedNext.unloaded).toBe(true)

    first.emitEnd()
    expect(onFileEnd).toHaveBeenCalledOnce()
    expect(queue.currentIndex.value).toBe(1)

    await flushPromises()
    const activeNext = mocks.howls.find((howl) => howl !== first && howl !== preloadedNext)
    expect(activeNext).toBeDefined()
    activeNext!.emitLoad()

    expect(activeNext!.position).toBe(0)
    expect(activeNext!.plays).toBe(1)
    expect(queue.isPlaying.value).toBe(true)
    expect(queue.loadError.value).toBeNull()
  })

  it('rebuilds a fresh Howl and resumes when play is tapped after loadError', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 180)
    const original = mocks.howls[0]!
    original.emitLoad()
    queue.play()
    original.seek(180)

    original.emitError()
    await flushPromises()
    const autoRetry = mocks.howls[1]!
    autoRetry.emitError()
    expect(queue.loadError.value).toBe('Failed to load audio file')
    expect(queue.isPlaying.value).toBe(false)
    expect(queue.position()).toBe(180)

    mocks.refresh.mockClear()
    queue.play()
    await flushPromises()

    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(queue.loadError.value).toBeNull()
    const manualRetry = mocks.howls[2]!
    expect(manualRetry).toBeDefined()
    expect(manualRetry.loads).toBe(1)
    manualRetry.emitLoad()

    expect(manualRetry.position).toBe(180)
    expect(manualRetry.plays).toBe(1)
    expect(queue.isPlaying.value).toBe(true)
    expect(queue.loadError.value).toBeNull()
  })

  it('still rebuilds and retries play when the explicit refresh fails', async () => {
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 90)
    mocks.howls[0]!.emitError()
    await flushPromises()
    mocks.howls[1]!.emitError()
    expect(queue.loadError.value).toBe('Failed to load audio file')

    mocks.refresh.mockRejectedValue(new Error('refresh failed'))
    queue.play()
    await flushPromises()

    const manualRetry = mocks.howls[2]!
    manualRetry.emitLoad()
    expect(manualRetry.position).toBe(90)
    expect(manualRetry.plays).toBe(1)
    expect(queue.isPlaying.value).toBe(true)
  })

  it('does not infinite-loop automatic recovery while offline, but play always gets another attempt', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(2_000_000)
    mocks.refresh.mockResolvedValue('fresh-token')
    const queue = useAudioQueue(7, [file], vi.fn())
    queue.goToAsset(file.assetId, 50)
    mocks.howls[0]!.emitError()
    await flushPromises()
    mocks.howls[1]!.emitError()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(queue.loadError.value).toBe('Failed to load audio file')
    const howlsAfterExhaustedRecovery = mocks.howls.length

    // Explicit play always gets another attempt.
    mocks.refresh.mockClear()
    queue.play()
    await flushPromises()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    const afterPlay = mocks.howls[howlsAfterExhaustedRecovery]!
    expect(afterPlay).toBeDefined()

    // The rebuilt Howl may auto-recover once; its allowRecovery=false retry must stop.
    afterPlay.emitError()
    await flushPromises()
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    const autoRetry = mocks.howls[howlsAfterExhaustedRecovery + 1]!
    autoRetry.emitError()
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    expect(mocks.howls).toHaveLength(howlsAfterExhaustedRecovery + 2)
    expect(queue.loadError.value).toBe('Failed to load audio file')

    // Another explicit play tap still gets a fresh attempt, even inside the cooldown window.
    now.mockReturnValue(2_001_000)
    mocks.refresh.mockClear()
    queue.play()
    await flushPromises()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    const secondManual = mocks.howls[howlsAfterExhaustedRecovery + 2]!
    secondManual.emitLoad()
    expect(secondManual.plays).toBe(1)
    expect(queue.isPlaying.value).toBe(true)
  })
})
