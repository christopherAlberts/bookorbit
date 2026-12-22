import { ref } from 'vue'
import { Howl } from 'howler'
import { refreshAccessToken } from '@/lib/api'

export interface AudioFile {
  assetId: string
  format: string
  durationMs: number | null
}

const RECOVERY_COOLDOWN_MS = 5_000
/** How long to prefer an intentional seek target over flaky HTML5 currentTime reads. */
const PENDING_SEEK_TRUST_MS = 2_000

function serveUrl(bookId: number, assetId: string): string {
  return `/api/v1/audiobooks/${bookId}/assets/${assetId}/content`
}

/**
 * Map on-disk audiobook formats to a codec string Howler/Chrome recognize.
 * Chrome's canPlayType returns "" for audio/m4b and audio/x-m4b even though the
 * same bitstream is audio/mp4; Howler gates HTML5 load on that result.
 */
export function howlerFormat(bookFormat: string): string {
  const fmt = bookFormat.toLowerCase()
  if (fmt === 'm4b') return 'mp4'
  return fmt
}

export function useAudioQueue(bookId: number, files: AudioFile[], onFileEnd: (assetId: string) => void) {
  const currentIndex = ref(0)
  const isPlaying = ref(false)
  const currentPosition = ref(0)
  const duration = ref(0)
  const loadError = ref<string | null>(null)

  // Only the active Howl and its immediate neighbours are kept alive.
  const howls = new Map<string, Howl>()

  // Pending seek to apply when the current Howl finishes loading, and to trust after a
  // loaded seek while HTML5 currentTime catches up. One variable avoids stacked load handlers.
  let pendingSeek: number | null = null
  let pendingSeekSetAt = 0
  let positionBeforePendingSeek = 0
  let playRequested = false
  let recoveryPending = false
  let destroyed = false
  let activationEpoch = 0
  let playbackRate = 1
  let playbackVolume = 1
  let lastRecoveryAt: number | null = null

  function setPendingSeek(seconds: number) {
    positionBeforePendingSeek = currentPosition.value
    pendingSeek = seconds
    pendingSeekSetAt = Date.now()
  }

  function clearPendingSeek() {
    pendingSeek = null
    pendingSeekSetAt = 0
  }

  function unloadAsset(assetId: string) {
    const existing = howls.get(assetId)
    if (!existing) return
    existing.stop()
    existing.unload()
    howls.delete(assetId)
  }

  function buildHowl(index: number, allowRecovery = true): Howl {
    const file = files[index]!
    const fmt = howlerFormat(file.format ?? 'm4b')
    let recovering = false
    const howl = new Howl({
      src: [serveUrl(bookId, file.assetId)],
      format: [fmt],
      html5: true,
      // metadata (not false) keeps Chrome HTML5 readyState progressing for large m4b streams
      preload: 'metadata',
      rate: playbackRate,
      volume: playbackVolume,
      onend() {
        if (recoveryPending || destroyed || howls.get(file.assetId) !== howl) return
        playRequested = false
        onFileEnd(file.assetId)
      },
      onplay() {
        if (recoveryPending || destroyed || howls.get(file.assetId) !== howl) return
        playRequested = true
        isPlaying.value = true
      },
      onpause() {
        isPlaying.value = false
      },
      onstop() {
        isPlaying.value = false
      },
      onload() {
        allowRecovery = true
        if (index === currentIndex.value) {
          duration.value = howl.duration()
        }
      },
      onplayerror(_id: number, err: unknown) {
        if (index !== currentIndex.value || howls.get(file.assetId) !== howl || destroyed) return
        isPlaying.value = false
        playRequested = false
        loadError.value = typeof err === 'string' ? err : 'Playback failed'
      },
      onloaderror(_id: number, err: unknown) {
        if (howls.get(file.assetId) !== howl || destroyed || recovering) return

        // Preloaded neighbours that fail must be evicted. Leaving a dead Howl in the map
        // makes activateIndex reuse it and permanently wedge chapter transitions.
        if (index !== currentIndex.value) {
          howl.unload()
          howls.delete(file.assetId)
          return
        }

        isPlaying.value = false
        const message = typeof err === 'string' ? err : 'Failed to load audio file'
        if (!allowRecovery || (lastRecoveryAt !== null && Date.now() - lastRecoveryAt < RECOVERY_COOLDOWN_MS)) {
          recoveryPending = false
          playRequested = false
          loadError.value = message
          return
        }
        allowRecovery = false
        lastRecoveryAt = Date.now()
        recovering = true
        recoveryPending = true
        const epoch = activationEpoch
        const resumePosition = currentPosition.value
        // Refresh is best-effort: a 401/network blip must not skip the media reload retry.
        void refreshAccessToken()
          .catch(() => undefined)
          .then(() => {
            if (destroyed || epoch !== activationEpoch || index !== currentIndex.value || howls.get(file.assetId) !== howl) {
              if (!destroyed && epoch === activationEpoch) recoveryPending = false
              recovering = false
              return
            }
            unloadAsset(file.assetId)
            const retry = buildHowl(index, false)
            howls.set(file.assetId, retry)
            retry.once('load', () => {
              if (destroyed || index !== currentIndex.value || howls.get(file.assetId) !== retry) return
              retry.seek(resumePosition)
              setPendingSeek(resumePosition)
              currentPosition.value = resumePosition
              recoveryPending = false
              if (playRequested) retry.play()
            })
            retry.load()
            recovering = false
          })
      },
    })
    return howl
  }

  function getOrCreate(index: number): Howl {
    const file = files[index]!
    if (!howls.has(file.assetId)) {
      howls.set(file.assetId, buildHowl(index))
    }
    return howls.get(file.assetId)!
  }

  function evictDistant(activeIndex: number) {
    for (const [assetId, howl] of howls) {
      const idx = files.findIndex((f) => f.assetId === assetId)
      if (Math.abs(idx - activeIndex) > 1) {
        howl.stop()
        howl.unload()
        howls.delete(assetId)
      }
    }
  }

  function prepareHowlForActivation(index: number, positionSeconds: number): Howl {
    const howl = getOrCreate(index)
    if (howl.state() === 'loaded') {
      duration.value = howl.duration()
      howl.seek(positionSeconds)
      currentPosition.value = positionSeconds
      return howl
    }
    howl.once('load', () => {
      if (destroyed || index !== currentIndex.value || howls.get(files[index]!.assetId) !== howl) return
      duration.value = howl.duration()
      const seekTo = pendingSeek ?? positionSeconds
      setPendingSeek(seekTo)
      howl.seek(seekTo)
      currentPosition.value = seekTo
    })
    howl.load()
    return howl
  }

  function activateIndex(index: number, positionSeconds = 0) {
    const clamped = Math.max(0, Math.min(index, files.length - 1))
    if (clamped !== currentIndex.value) {
      const prev = howls.get(files[currentIndex.value]!.assetId)
      prev?.stop()
      currentIndex.value = clamped
      clearPendingSeek()
      activationEpoch++
      recoveryPending = false
      // Each file boundary gets its own automatic recovery budget.
      lastRecoveryAt = null
    }

    loadError.value = null
    duration.value = (files[clamped]!.durationMs ?? 0) / 1000
    currentPosition.value = positionSeconds
    // Keep pendingSeek until position() sees Howler reflect the target (HTML5 seek is async).
    setPendingSeek(positionSeconds)

    prepareHowlForActivation(clamped, positionSeconds)
    if (clamped + 1 < files.length) getOrCreate(clamped + 1)
    if (clamped - 1 >= 0) getOrCreate(clamped - 1)
    evictDistant(clamped)
  }

  function currentHowl(): Howl | undefined {
    const assetId = files[currentIndex.value]?.assetId
    return assetId !== undefined ? howls.get(assetId) : undefined
  }

  /**
   * User-initiated play after a load/playback failure: always rebuild a fresh Howl with a
   * full recovery budget. Automatic onloaderror recovery stays cooldown-gated so persistent
   * offline errors cannot loop; an explicit Play tap always gets another attempt.
   */
  function rebuildAndPlayFromError() {
    const index = currentIndex.value
    const file = files[index]
    if (!file) return

    lastRecoveryAt = null
    recoveryPending = true
    isPlaying.value = false
    const epoch = activationEpoch
    const resumePosition = currentPosition.value

    void refreshAccessToken()
      .catch(() => undefined)
      .then(() => {
        if (destroyed || epoch !== activationEpoch || !playRequested || index !== currentIndex.value) {
          if (!destroyed && epoch === activationEpoch) recoveryPending = false
          return
        }

        unloadAsset(file.assetId)
        const howl = buildHowl(index, true)
        howls.set(file.assetId, howl)
        if (index + 1 < files.length) getOrCreate(index + 1)
        if (index - 1 >= 0) getOrCreate(index - 1)
        evictDistant(index)

        howl.once('load', () => {
          if (destroyed || epoch !== activationEpoch || index !== currentIndex.value || howls.get(file.assetId) !== howl) return
          howl.seek(resumePosition)
          setPendingSeek(resumePosition)
          currentPosition.value = resumePosition
          duration.value = howl.duration()
          recoveryPending = false
          if (playRequested) howl.play()
        })
        howl.load()
      })
  }

  function play() {
    playRequested = true
    const hadLoadError = loadError.value != null
    loadError.value = null

    if (hadLoadError) {
      rebuildAndPlayFromError()
      return
    }

    if (recoveryPending) return
    const h = currentHowl()
    if (!h) return

    const state = h.state()
    if (state === 'unloaded' || state === 'loading') {
      h.once('load', () => {
        if (destroyed || recoveryPending || !playRequested || currentHowl() !== h) return
        h.play()
      })
      if (state === 'unloaded') h.load()
      return
    }
    h.play()
  }

  function pause() {
    playRequested = false
    currentHowl()?.pause()
  }

  function seek(seconds: number) {
    const h = currentHowl()
    if (!h) return
    const fileDurationMs = files[currentIndex.value]?.durationMs
    const fileDur = fileDurationMs === null || fileDurationMs === undefined ? null : fileDurationMs / 1000
    // Treat 0 as unknown so a not-yet-ready Howl duration cannot clamp every seek to 0:00.
    // Prefer the larger of live vs manifest duration so a short/wrong Howler duration cannot
    // clamp an in-progress playhead (and skip) back by minutes.
    const liveDuration = duration.value > 0 ? duration.value : null
    const knownFileDuration = fileDur != null && fileDur > 0 ? fileDur : null
    const knownDurations = [liveDuration, knownFileDuration].filter((d): d is number => d != null)
    const upper = knownDurations.length > 0 ? Math.max(...knownDurations) : Infinity
    const s = Math.max(0, Math.min(seconds, upper))
    // Always keep pendingSeek until Howler reports a matching currentTime. Howler's HTML5
    // seek pauses then resumes asynchronously, and seek() often returns 0 during that window.
    setPendingSeek(s)
    if (h.state() === 'loaded') {
      h.seek(s)
    }
    currentPosition.value = s
  }

  function position(): number {
    if (loadError.value || recoveryPending) return currentPosition.value

    const h = currentHowl()
    if (!h || h.state() !== 'loaded') return currentPosition.value

    const p = h.seek()
    if (typeof p !== 'number' || !Number.isFinite(p)) return currentPosition.value

    if (pendingSeek !== null) {
      const withinTrustWindow = Date.now() - pendingSeekSetAt <= PENDING_SEEK_TRUST_MS
      // Howler caught up to the intentional seek target.
      if (Math.abs(p - pendingSeek) <= 1.25) {
        clearPendingSeek()
        currentPosition.value = p
        return currentPosition.value
      }
      // Mid-seek HTML5 glitches: currentTime briefly reports 0, or still the pre-seek time.
      const looksLikeSeekGlitch =
        p < 0.5 || (Math.abs(p - positionBeforePendingSeek) <= 1.25 && Math.abs(pendingSeek - positionBeforePendingSeek) > 1.25)
      if (looksLikeSeekGlitch && withinTrustWindow) {
        return currentPosition.value
      }
      // Playback advanced past the target, or the trust window ended: follow Howler.
      clearPendingSeek()
    }

    // Ignore sudden near-zero Howler reads while we have a substantial known position
    // (common while paused or mid-seek on streamed m4b/mp3).
    if (p < 0.5 && currentPosition.value > 1) {
      return currentPosition.value
    }

    currentPosition.value = p
    return currentPosition.value
  }

  function setSpeed(rate: number) {
    playbackRate = rate
    for (const h of howls.values()) h.rate(rate)
  }

  function setVolume(vol: number) {
    playbackVolume = vol
    for (const h of howls.values()) h.volume(vol)
  }

  function goToAsset(assetId: string, positionSeconds = 0) {
    const idx = files.findIndex((f) => f.assetId === assetId)
    if (idx === -1) return
    activateIndex(idx, positionSeconds)
  }

  function nextFile() {
    if (currentIndex.value < files.length - 1) activateIndex(currentIndex.value + 1, 0)
  }

  function prevFile() {
    if (currentIndex.value > 0) activateIndex(currentIndex.value - 1, 0)
  }

  function destroy() {
    destroyed = true
    playRequested = false
    recoveryPending = false
    for (const h of howls.values()) {
      h.stop()
      h.unload()
    }
    howls.clear()
  }

  return {
    currentIndex,
    isPlaying,
    currentPosition,
    duration,
    loadError,
    files,
    activateIndex,
    play,
    pause,
    seek,
    position,
    setSpeed,
    setVolume,
    goToAsset,
    nextFile,
    prevFile,
    destroy,
  }
}
