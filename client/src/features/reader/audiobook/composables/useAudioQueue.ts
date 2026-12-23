import { ref } from 'vue'
import { refreshAccessToken } from '@/lib/api'

export interface AudioFile {
  assetId: string
  format: string
  durationMs: number | null
}

const RECOVERY_COOLDOWN_MS = 5_000
/** How long to prefer an intentional seek target over flaky HTML5 currentTime reads. */
const PENDING_SEEK_TRUST_MS = 2_000
/** Treat playhead this close to (or past) any known duration as end-of-file. */
const EOF_EPSILON_SECONDS = 1.25
/**
 * Watchdog window: browsers often stall 0.2–1s before HTML5 `ended` on long MP3s
 * (embedded cover streams, duration drift). Stall samples inside this window advance.
 */
const EOF_NEAR_END_SECONDS = 2.5
/** Best-effort access-token refresh this far before the current file ends. */
const TOKEN_REFRESH_LEAD_SECONDS = 45
/** Consecutive near-EOF position samples before advancing without a native `ended` event. */
const EOF_STALL_SAMPLES = 3

function serveUrl(bookId: number, assetId: string, cacheBust?: number): string {
  const base = `/api/v1/audiobooks/${bookId}/assets/${assetId}/content`
  return cacheBust != null ? `${base}?recovery=${cacheBust}` : base
}

/**
 * Map on-disk audiobook formats to a codec string browsers recognize.
 * Chrome's canPlayType returns "" for audio/m4b and audio/x-m4b even though the
 * same bitstream is audio/mp4; keep the helper for callers and tests.
 */
export function howlerFormat(bookFormat: string): string {
  const fmt = bookFormat.toLowerCase()
  if (fmt === 'm4b') return 'mp4'
  return fmt
}

function assetIdFromSrc(src: string): string | null {
  const match = /\/assets\/([^/?#]+)\/content/.exec(src)
  return match?.[1] ?? null
}

/**
 * Multi-file audiobook queue backed by a single gesture-blessed HTMLAudioElement.
 *
 * Howler's multi-Howl `html5: true` path misses `onend` for long MP3 parts (especially after
 * seek/rate and with embedded cover streams) and cannot autoplay the next `<audio>` without a
 * fresh user gesture on mobile. One element + native `ended` + an EOF position fallback fixes both.
 */
export function useAudioQueue(bookId: number, files: AudioFile[], onFileEnd: (assetId: string) => void) {
  const currentIndex = ref(0)
  const isPlaying = ref(false)
  const currentPosition = ref(0)
  const duration = ref(0)
  const loadError = ref<string | null>(null)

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
  let allowRecovery = true
  let activeAssetId: string | null = null
  let endHandledForAsset: string | null = null
  let nearEndRefreshStartedForAsset: string | null = null
  let eofStallSamples = 0
  let eofStallLastPos = -1
  /** Count of stale `pause` events to ignore after `ended` (browser fires pause after ended). */
  let ignorePauseEvents = 0

  const audio = new Audio()
  audio.preload = 'metadata'
  audio.playbackRate = playbackRate
  audio.volume = playbackVolume

  // Warm the next part into HTTP cache without owning playback (keeps one playable element).
  const preloadAudio = new Audio()
  preloadAudio.preload = 'metadata'

  function setPendingSeek(seconds: number) {
    positionBeforePendingSeek = currentPosition.value
    pendingSeek = seconds
    pendingSeekSetAt = Date.now()
  }

  function clearPendingSeek() {
    pendingSeek = null
    pendingSeekSetAt = 0
  }

  function durationCandidates(index = currentIndex.value): number[] {
    const fileDur = files[index]?.durationMs
    const fromManifest = fileDur != null && fileDur > 0 ? fileDur / 1000 : null
    const live = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null
    const queued = duration.value > 0 ? duration.value : null
    return [live, fromManifest, queued].filter((d): d is number => d != null && d > 0)
  }

  function knownDurationSeconds(index = currentIndex.value): number | null {
    const known = durationCandidates(index)
    return known.length > 0 ? Math.max(...known) : null
  }

  function isAtEof(positionSeconds: number, index = currentIndex.value): boolean {
    const known = durationCandidates(index)
    if (known.length === 0) return false
    // Match against every candidate: integer DB durations and live HTML5 duration often differ.
    return known.some((dur) => positionSeconds >= dur - EOF_EPSILON_SECONDS)
  }

  function isNearEof(positionSeconds: number, index = currentIndex.value): boolean {
    const known = durationCandidates(index)
    if (known.length === 0) return false
    return known.some((dur) => positionSeconds >= dur - EOF_NEAR_END_SECONDS)
  }

  function finishCurrentFile() {
    if (destroyed) return
    const assetId = files[currentIndex.value]?.assetId
    if (!assetId || endHandledForAsset === assetId) return
    endHandledForAsset = assetId
    eofStallSamples = 0
    // Real browsers emit `pause` after `ended`, and activateIndex also pauses the element before
    // swapping src. Both must not clear isPlaying after onFileEnd has already called play().
    ignorePauseEvents += 2
    playRequested = false
    isPlaying.value = false
    onFileEnd(assetId)
  }

  function maybeRefreshTokenNearEnd(positionSeconds: number) {
    const assetId = files[currentIndex.value]?.assetId
    if (!assetId || nearEndRefreshStartedForAsset === assetId) return
    const dur = knownDurationSeconds()
    if (dur == null || dur <= TOKEN_REFRESH_LEAD_SECONDS) return
    if (positionSeconds < dur - TOKEN_REFRESH_LEAD_SECONDS) return
    nearEndRefreshStartedForAsset = assetId
    void Promise.resolve(refreshAccessToken()).catch(() => undefined)
  }

  function maybeAdvanceFromEofWatchdog(positionSeconds: number) {
    if (!playRequested || recoveryPending || destroyed) return
    if (currentIndex.value >= files.length - 1) return

    if (audio.ended || (isAtEof(positionSeconds) && audio.paused)) {
      finishCurrentFile()
      return
    }

    if (!isNearEof(positionSeconds)) {
      eofStallSamples = 0
      eofStallLastPos = -1
      return
    }

    // Native `ended` often never fires for long MP3s (cover art / duration drift). Advance once
    // the playhead stalls near EOF across a few position samples while playback was requested.
    if (Math.abs(positionSeconds - eofStallLastPos) <= 0.2) {
      eofStallSamples++
    } else {
      eofStallSamples = 1
      eofStallLastPos = positionSeconds
    }
    if (eofStallSamples >= EOF_STALL_SAMPLES) {
      finishCurrentFile()
    }
  }

  function applySeekToElement(seconds: number) {
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) return
    const clamped = Math.max(0, Math.min(seconds, audio.duration))
    try {
      audio.currentTime = clamped
    } catch {
      // Ignoring seek until metadata is ready; pendingSeek still drives position().
    }
  }

  function clearPreload() {
    try {
      preloadAudio.removeAttribute('src')
      preloadAudio.load()
    } catch {
      // ignore
    }
  }

  function warmNextFile(activeIndex: number) {
    const next = files[activeIndex + 1]
    if (!next) {
      clearPreload()
      return
    }
    const url = serveUrl(bookId, next.assetId)
    if (assetIdFromSrc(preloadAudio.src) === next.assetId) return
    preloadAudio.src = url
    try {
      preloadAudio.load()
    } catch {
      // ignore preload failures; activateIndex builds a fresh primary load
    }
  }

  function onNativeEnded() {
    if (destroyed || recoveryPending) return
    if (files[currentIndex.value]?.assetId !== activeAssetId) return
    finishCurrentFile()
  }

  function onPlay() {
    if (destroyed || recoveryPending) return
    if (files[currentIndex.value]?.assetId !== activeAssetId) return
    playRequested = true
    isPlaying.value = true
    loadError.value = null
  }

  function onPause() {
    if (ignorePauseEvents > 0) {
      ignorePauseEvents--
      return
    }
    if (audio.ended) return
    isPlaying.value = false
  }

  function onLoadedMetadata() {
    if (destroyed || files[currentIndex.value]?.assetId !== activeAssetId) return
    // A successful metadata load re-arms automatic recovery for a later cookie expiry.
    allowRecovery = true
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      duration.value = audio.duration
    }
    const seekTo = pendingSeek ?? currentPosition.value
    applySeekToElement(seekTo)
    currentPosition.value = seekTo
  }

  function onCanPlay() {
    if (destroyed || recoveryPending || !playRequested) return
    if (files[currentIndex.value]?.assetId !== activeAssetId) return
    if (audio.paused) void tryPlay()
  }

  function reportPlayError(message: string) {
    isPlaying.value = false
    playRequested = false
    loadError.value = message
  }

  async function tryPlay(): Promise<void> {
    if (destroyed || !playRequested || recoveryPending) return
    try {
      await audio.play()
    } catch (err) {
      if (destroyed || !playRequested) return
      const message = err instanceof Error ? err.message : 'Playback failed'
      // Autoplay / NotAllowed on a mid-queue advance: surface so the user can tap Play.
      reportPlayError(message.includes('NotAllowed') ? 'NotAllowedError' : message)
    }
  }

  function onElementError() {
    if (destroyed || recoveryPending) return
    if (files[currentIndex.value]?.assetId !== activeAssetId) return

    isPlaying.value = false
    const message = 'Failed to load audio file'
    if (!allowRecovery || (lastRecoveryAt !== null && Date.now() - lastRecoveryAt < RECOVERY_COOLDOWN_MS)) {
      recoveryPending = false
      playRequested = false
      loadError.value = message
      return
    }

    allowRecovery = false
    lastRecoveryAt = Date.now()
    recoveryPending = true
    const epoch = activationEpoch
    const resumePosition = currentPosition.value
    const index = currentIndex.value
    const file = files[index]
    if (!file) {
      recoveryPending = false
      playRequested = false
      loadError.value = message
      return
    }

    void Promise.resolve(refreshAccessToken())
      .catch(() => undefined)
      .then(() => {
        if (destroyed || epoch !== activationEpoch || index !== currentIndex.value) {
          if (!destroyed && epoch === activationEpoch) recoveryPending = false
          return
        }
        loadMedia(index, resumePosition, { cacheBust: Date.now(), allowAutoRecovery: false })
        recoveryPending = false
        if (playRequested) void tryPlay()
      })
  }

  audio.addEventListener('ended', onNativeEnded)
  audio.addEventListener('play', onPlay)
  audio.addEventListener('pause', onPause)
  audio.addEventListener('loadedmetadata', onLoadedMetadata)
  audio.addEventListener('canplay', onCanPlay)
  audio.addEventListener('error', onElementError)

  function loadMedia(index: number, positionSeconds: number, options?: { cacheBust?: number; allowAutoRecovery?: boolean }) {
    const file = files[index]
    if (!file) return

    if (options?.allowAutoRecovery !== false) allowRecovery = true

    const url = serveUrl(bookId, file.assetId, options?.cacheBust)
    const sameAsset = activeAssetId === file.assetId && assetIdFromSrc(audio.src) === file.assetId && options?.cacheBust == null

    activeAssetId = file.assetId
    endHandledForAsset = null
    nearEndRefreshStartedForAsset = null
    eofStallSamples = 0
    eofStallLastPos = -1

    duration.value = (file.durationMs ?? 0) / 1000
    currentPosition.value = positionSeconds
    setPendingSeek(positionSeconds)

    if (sameAsset && !audio.error) {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        duration.value = audio.duration
        applySeekToElement(positionSeconds)
      }
      return
    }

    audio.src = url
    try {
      audio.load()
    } catch {
      // error event handles load failures
    }
  }

  function activateIndex(index: number, positionSeconds = 0) {
    const clamped = Math.max(0, Math.min(index, files.length - 1))
    if (clamped !== currentIndex.value) {
      audio.pause()
      currentIndex.value = clamped
      clearPendingSeek()
      activationEpoch++
      recoveryPending = false
      lastRecoveryAt = null
      allowRecovery = true
      // Best-effort: long chapters can outlive the access cookie; never block the src switch.
      void Promise.resolve(refreshAccessToken()).catch(() => undefined)
    }

    loadError.value = null
    loadMedia(clamped, positionSeconds)
    warmNextFile(clamped)
  }

  function rebuildAndPlayFromError() {
    const index = currentIndex.value
    const file = files[index]
    if (!file) return

    lastRecoveryAt = null
    allowRecovery = true
    recoveryPending = true
    isPlaying.value = false
    const epoch = activationEpoch
    const resumePosition = currentPosition.value

    void Promise.resolve(refreshAccessToken())
      .catch(() => undefined)
      .then(() => {
        if (destroyed || epoch !== activationEpoch || !playRequested || index !== currentIndex.value) {
          if (!destroyed && epoch === activationEpoch) recoveryPending = false
          return
        }

        loadMedia(index, resumePosition, { cacheBust: Date.now(), allowAutoRecovery: true })
        warmNextFile(index)
        recoveryPending = false
        void tryPlay()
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

    // Parked at EOF of a non-final part (e.g. resume at 2853/2853): advance instead of stalling.
    if (currentIndex.value < files.length - 1 && isAtEof(currentPosition.value)) {
      finishCurrentFile()
      return
    }

    endHandledForAsset = null
    void tryPlay()
  }

  function pause() {
    playRequested = false
    audio.pause()
    isPlaying.value = false
  }

  function seek(seconds: number) {
    const fileDurationMs = files[currentIndex.value]?.durationMs
    const fileDur = fileDurationMs === null || fileDurationMs === undefined ? null : fileDurationMs / 1000
    const liveDuration = duration.value > 0 ? duration.value : null
    const knownFileDuration = fileDur != null && fileDur > 0 ? fileDur : null
    const knownDurations = [liveDuration, knownFileDuration].filter((d): d is number => d != null)
    const upper = knownDurations.length > 0 ? Math.max(...knownDurations) : Infinity
    const s = Math.max(0, Math.min(seconds, upper))
    setPendingSeek(s)
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      applySeekToElement(s)
    }
    currentPosition.value = s
    endHandledForAsset = null
    eofStallSamples = 0
  }

  function position(): number {
    if (loadError.value || recoveryPending) return currentPosition.value

    if (!activeAssetId || files[currentIndex.value]?.assetId !== activeAssetId) {
      return currentPosition.value
    }

    // readyState 0 = HAVE_NOTHING
    if (audio.readyState < 1) return currentPosition.value

    const p = audio.currentTime
    if (typeof p !== 'number' || !Number.isFinite(p)) return currentPosition.value

    if (pendingSeek !== null) {
      const withinTrustWindow = Date.now() - pendingSeekSetAt <= PENDING_SEEK_TRUST_MS
      if (Math.abs(p - pendingSeek) <= 1.25) {
        clearPendingSeek()
        currentPosition.value = p
        maybeRefreshTokenNearEnd(currentPosition.value)
        maybeAdvanceFromEofWatchdog(currentPosition.value)
        return currentPosition.value
      }
      const looksLikeSeekGlitch =
        p < 0.5 || (Math.abs(p - positionBeforePendingSeek) <= 1.25 && Math.abs(pendingSeek - positionBeforePendingSeek) > 1.25)
      if (looksLikeSeekGlitch && withinTrustWindow) {
        return currentPosition.value
      }
      clearPendingSeek()
    }

    if (p < 0.5 && currentPosition.value > 1) {
      return currentPosition.value
    }

    currentPosition.value = p
    maybeRefreshTokenNearEnd(currentPosition.value)
    maybeAdvanceFromEofWatchdog(currentPosition.value)
    return currentPosition.value
  }

  function setSpeed(rate: number) {
    playbackRate = rate
    audio.playbackRate = rate
  }

  function setVolume(vol: number) {
    playbackVolume = vol
    audio.volume = vol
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
    audio.removeEventListener('ended', onNativeEnded)
    audio.removeEventListener('play', onPlay)
    audio.removeEventListener('pause', onPause)
    audio.removeEventListener('loadedmetadata', onLoadedMetadata)
    audio.removeEventListener('canplay', onCanPlay)
    audio.removeEventListener('error', onElementError)
    audio.pause()
    try {
      audio.removeAttribute('src')
      audio.load()
    } catch {
      // ignore
    }
    clearPreload()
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
