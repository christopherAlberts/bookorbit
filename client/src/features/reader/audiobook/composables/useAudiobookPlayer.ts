import { computed, ref, shallowRef, watch, type WatchStopHandle } from 'vue'
import type { AudiobookManifest, AudiobookManifestAsset, AudiobookManifestChapter, AudiobookPlaybackSource, BookDetail } from '@bookorbit/types'
import { api } from '@/lib/api'
import { registerAudioFocusOwner, requestAudioFocus } from '@/lib/audio-focus'
import { useAuth } from '@/features/auth/composables/useAuth'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { createCoverFillArtworkUrl } from '@/features/book/lib/cover-fill-artwork'
import { useLibraries } from '@/features/library/composables/useLibraries'
import { audiobookCoverCacheKey } from '../offline/byte-range'
import { getOfflineRecord, hasReadyOfflineCopy } from '../offline/offline-storage'
import { useAudioProgress } from './useAudioProgress'
import { useAudioQueue, type AudioFile } from './useAudioQueue'
import { useAudioSettings } from './useAudioSettings'
import { useSeekHistory, type SeekHistoryEntry } from './useSeekHistory'
import { useListeningHistory } from './useListeningHistory'
import { useReadingSession } from '../../shared/composables/useReadingSession'

export interface AudiobookPlayerOpenOptions {
  bookId: number
  fileId: number
  trackingEnabled?: boolean
  /** Absolute start position in milliseconds (e.g. from `?at=`). */
  startAtMs?: number | null
}

type ProgressHandle = ReturnType<typeof useAudioProgress>
type QueueHandle = ReturnType<typeof useAudioQueue>
type SeekHistoryHandle = ReturnType<typeof useSeekHistory>
type ListeningHistoryHandle = ReturnType<typeof useListeningHistory>
type SessionHandle = ReturnType<typeof useReadingSession>
type SettingsHandle = ReturnType<typeof useAudioSettings>

const isActive = ref(false)
const isPlaying = ref(false)
const fullPlayerOpen = ref(false)
const loading = ref(false)
const error = ref<string | null>(null)

const bookId = ref<number | null>(null)
const fileId = ref<number | null>(null)
/** Reader route `?format=` value needed to remount AudiobookReaderView (not epub). */
const fileFormat = ref<string | null>(null)
const libraryId = ref<number | null>(null)
const fromPasswordProtectedLibrary = ref(false)
const trackingEnabled = ref(true)
const playbackSource = ref<AudiobookPlaybackSource>('streaming')

const title = ref('')
const authors = ref<string[]>([])
const narrators = ref<string[]>([])
const coverSrc = ref<string | null>(null)
const detail = shallowRef<BookDetail | null>(null)
const manifest = shallowRef<AudiobookManifest | null>(null)

const currentPosition = ref(0)
const currentFileIndex = ref(0)
const absolutePositionSeconds = ref(0)

let queue: QueueHandle | null = null
let progress: ProgressHandle | null = null
let seekHistory: SeekHistoryHandle | null = null
let listeningHistory: ListeningHistoryHandle | null = null
let session: SessionHandle | null = null
const settings = shallowRef<SettingsHandle | null>(null)

let stopQueuePlayingWatch: WatchStopHandle | null = null
let stopQueueErrorWatch: WatchStopHandle | null = null
let ticker: ReturnType<typeof setInterval> | null = null
let activityTickCount = 0
let openGeneration = 0
let recordingSeek = false
let mediaSessionArtworkUrl: string | null = null
let mediaSessionArtworkRevision = 0
let pagehideBound = false

const sleepTimerRemaining = ref(0)
const sleepAtChapterEnd = ref(false)
let sleepChapterStartMs: number | null = null
let sleepTimerInterval: ReturnType<typeof setInterval> | null = null

const audioFiles = computed<AudiobookManifestAsset[]>(() => manifest.value?.assets ?? [])
const manifestRevision = computed(() => manifest.value?.revision ?? '')

const canUndoSeek = computed(() => seekHistory?.canUndo.value ?? false)
const lastSeekEntry = computed<SeekHistoryEntry | null>(() => seekHistory?.lastEntry.value ?? null)
const listeningHistoryEntries = computed(() => listeningHistory?.entries.value ?? [])
const listeningHistoryLoading = computed(() => listeningHistory?.loading.value ?? false)

const totalBookDuration = computed(() => (manifest.value?.totalDurationMs ?? 0) / 1000)

const progressPct = computed(() => {
  const total = totalBookDuration.value
  if (!total) return 0
  return Math.min((absolutePositionSeconds.value / total) * 100, 100)
})

const currentChapter = computed<AudiobookManifestChapter | null>(() => {
  const chapters = manifest.value?.chapters
  if (!chapters?.length) return null
  const pos = absolutePositionSeconds.value * 1000
  let current: AudiobookManifestChapter | null = null
  for (const ch of chapters) {
    if (ch.startMs <= pos) current = ch
    else break
  }
  return current
})

const currentChapterTitle = computed(() => currentChapter.value?.title ?? null)

const playbackSpeed = computed(() => settings.value?.playbackSpeed.value ?? 1)
const volume = computed(() => settings.value?.volume.value ?? 1)
const skipBackSeconds = computed(() => settings.value?.skipBackSeconds.value ?? 15)
const skipForwardSeconds = computed(() => settings.value?.skipForwardSeconds.value ?? 30)

const sleepTimerActive = computed(() => sleepAtChapterEnd.value || sleepTimerRemaining.value > 0)

const { coverUrl } = useCoverVersions()
const { libraries } = useLibraries()
const { user } = useAuth()
const currentUserId = computed(() => user.value?.id ?? null)

function ensurePagehideListener() {
  if (pagehideBound || typeof window === 'undefined') return
  pagehideBound = true
  window.addEventListener('pagehide', () => {
    progress?.flush()
  })
}

function releaseMediaSessionArtwork() {
  mediaSessionArtworkRevision++
  if (!mediaSessionArtworkUrl) return
  URL.revokeObjectURL(mediaSessionArtworkUrl)
  mediaSessionArtworkUrl = null
}

function clearMediaSessionHandlers() {
  if (!('mediaSession' in navigator)) return
  navigator.mediaSession.setActionHandler('play', null)
  navigator.mediaSession.setActionHandler('pause', null)
  navigator.mediaSession.setActionHandler('seekbackward', null)
  navigator.mediaSession.setActionHandler('seekforward', null)
  navigator.mediaSession.setActionHandler('previoustrack', null)
  navigator.mediaSession.setActionHandler('nexttrack', null)
  navigator.mediaSession.playbackState = 'none'
}

function updateMediaPlaybackState() {
  if (!('mediaSession' in navigator)) return
  if (!isActive.value) {
    navigator.mediaSession.playbackState = 'none'
    return
  }
  navigator.mediaSession.playbackState = isPlaying.value ? 'playing' : 'paused'
}

function updateMediaSessionMetadata(book: BookDetail) {
  if (!('mediaSession' in navigator)) return
  releaseMediaSessionArtwork()
  const revision = mediaSessionArtworkRevision
  const activeBookId = bookId.value
  const src = book.coverSource && activeBookId != null ? coverUrl(activeBookId, 'cover', book.coverVersion, 'audio') : null
  const metadata = (artwork: MediaImage[] = []) =>
    new MediaMetadata({
      title: title.value || book.title || 'Audiobook',
      artist: book.authors.map((author) => author.name).join(', '),
      artwork,
    })

  navigator.mediaSession.metadata = metadata()
  if (!src) return

  void createCoverFillArtworkUrl(src).then((artworkUrl) => {
    if (!artworkUrl) return
    if (revision !== mediaSessionArtworkRevision || bookId.value !== activeBookId) {
      URL.revokeObjectURL(artworkUrl)
      return
    }
    mediaSessionArtworkUrl = artworkUrl
    navigator.mediaSession.metadata = metadata([{ src: artworkUrl, sizes: '512x512', type: 'image/jpeg' }])
  })
}

function registerMediaSessionHandlers() {
  if (!('mediaSession' in navigator)) return
  navigator.mediaSession.setActionHandler('play', togglePlay)
  navigator.mediaSession.setActionHandler('pause', togglePlay)
  // Lock screens and Bluetooth remotes often only expose prev/next track buttons.
  // Bind both seek* and *track actions to second-based skip so they never jump chapters/files.
  navigator.mediaSession.setActionHandler('seekbackward', skipBack)
  navigator.mediaSession.setActionHandler('seekforward', skipForward)
  navigator.mediaSession.setActionHandler('previoustrack', skipBack)
  navigator.mediaSession.setActionHandler('nexttrack', skipForward)
  updateMediaPlaybackState()
}

function recomputeAbsolutePosition() {
  let offset = 0
  for (let i = 0; i < currentFileIndex.value; i++) {
    offset += (audioFiles.value[i]?.durationMs ?? 0) / 1000
  }
  absolutePositionSeconds.value = offset + currentPosition.value
}

function syncFromQueue() {
  if (!queue) return
  isPlaying.value = queue.isPlaying.value
  currentPosition.value = queue.position()
  currentFileIndex.value = queue.currentIndex.value
  recomputeAbsolutePosition()
  if (queue.loadError.value && !error.value) {
    error.value = queue.loadError.value
  }
}

function startTicker() {
  if (ticker) return
  ticker = setInterval(() => {
    if (!queue) return
    const pos = queue.position()
    currentPosition.value = pos
    currentFileIndex.value = queue.currentIndex.value
    recomputeAbsolutePosition()

    if (queue.isPlaying.value) {
      const assetId = audioFiles.value[queue.currentIndex.value]?.assetId
      if (assetId) progress?.update(assetId, pos)

      activityTickCount++
      if (activityTickCount >= 120) {
        activityTickCount = 0
        session?.onActivity()
      }

      if (sleepAtChapterEnd.value && sleepChapterStartMs !== null) {
        const curStartMs = currentChapter.value?.startMs ?? null
        if (curStartMs !== null && curStartMs !== sleepChapterStartMs) {
          pause()
          cancelSleepTimer()
        }
      }

      if (trackingEnabled.value && assetId) {
        listeningHistory?.maybeCheckpoint({
          assetId,
          positionSeconds: pos,
          absoluteSeconds: absolutePositionSeconds.value,
          percentage: progressPct.value,
          chapterTitle: currentChapter.value?.title ?? null,
          chapterStartMs: currentChapter.value?.startMs ?? null,
        })
      }
    }

    if (queue.loadError.value && !error.value) {
      error.value = queue.loadError.value
    }
  }, 500)
}

function stopTicker() {
  if (ticker) {
    clearInterval(ticker)
    ticker = null
  }
  activityTickCount = 0
}

function cancelSleepTimer() {
  if (sleepTimerInterval) {
    clearInterval(sleepTimerInterval)
    sleepTimerInterval = null
  }
  sleepTimerRemaining.value = 0
  sleepAtChapterEnd.value = false
  sleepChapterStartMs = null
}

function teardownQueueWatches() {
  stopQueuePlayingWatch?.()
  stopQueuePlayingWatch = null
  stopQueueErrorWatch?.()
  stopQueueErrorWatch = null
}

function disposeSession() {
  if (!session) return
  session.dispose()
  session = null
}

function destroyEngine({ clearMetadata = true, bumpGeneration = true }: { clearMetadata?: boolean; bumpGeneration?: boolean } = {}) {
  if (bumpGeneration) openGeneration++
  teardownQueueWatches()
  stopTicker()
  cancelSleepTimer()
  progress?.flush()
  progress = null
  disposeSession()
  queue?.destroy()
  queue = null
  seekHistory = null
  listeningHistory = null
  settings.value = null
  releaseMediaSessionArtwork()
  clearMediaSessionHandlers()

  isPlaying.value = false
  isActive.value = false
  loading.value = false
  currentPosition.value = 0
  currentFileIndex.value = 0
  absolutePositionSeconds.value = 0

  if (clearMetadata) {
    bookId.value = null
    fileId.value = null
    fileFormat.value = null
    libraryId.value = null
    fromPasswordProtectedLibrary.value = false
    title.value = ''
    authors.value = []
    narrators.value = []
    coverSrc.value = null
    detail.value = null
    manifest.value = null
    error.value = null
    trackingEnabled.value = true
    playbackSource.value = 'streaming'
  }
}

function onFileEnd(assetId: string) {
  if (!queue) return
  const endedIdx = audioFiles.value.findIndex((f) => f.assetId === assetId)
  const nextIdx = (endedIdx >= 0 ? endedIdx : queue.currentIndex.value) + 1
  if (nextIdx < audioFiles.value.length) {
    queue.activateIndex(nextIdx, 0)
    queue.play()
    isPlaying.value = true
    session?.onActivity()
    syncFromQueue()
  } else {
    isPlaying.value = false
    syncFromQueue()
    progress?.flush()
  }
}

function fileAndOffsetForSeconds(targetSecs: number): { fileIndex: number; posInFile: number } | null {
  if (audioFiles.value.length === 0) return null
  let offset = 0
  for (let i = 0; i < audioFiles.value.length; i++) {
    const fileDur = (audioFiles.value[i]!.durationMs ?? 0) / 1000
    if (i === audioFiles.value.length - 1 || offset + fileDur > targetSecs) {
      return { fileIndex: i, posInFile: Math.max(0, targetSecs - offset) }
    }
    offset += fileDur
  }
  return null
}

function persistSeekProgress(assetId: string | undefined, positionSeconds: number) {
  if (!assetId || !trackingEnabled.value) return
  progress?.update(assetId, positionSeconds)
  progress?.flush()
}

function recordCurrentPositionForUndo(toAbsoluteSeconds: number) {
  const assetId = audioFiles.value[currentFileIndex.value]?.assetId
  if (!assetId || !seekHistory) return
  const recorded = seekHistory.recordBeforeSeek({
    fromAbsoluteSeconds: absolutePositionSeconds.value,
    toAbsoluteSeconds,
    assetId,
    positionInFile: currentPosition.value,
    chapterTitle: currentChapter.value?.title ?? null,
  })
  if (recorded && trackingEnabled.value) {
    listeningHistory?.recordBeforeSeek({
      assetId,
      positionSeconds: currentPosition.value,
      absoluteSeconds: absolutePositionSeconds.value,
      percentage: progressPct.value,
      chapterTitle: currentChapter.value?.title ?? null,
    })
  }
}

async function reloadStaleManifest() {
  const id = bookId.value
  if (id == null) return
  try {
    const res = await api(`/api/v1/audiobooks/${id}/manifest`)
    if (!res.ok || bookId.value !== id) return
    const next = (await res.json()) as AudiobookManifest
    const current = audioFiles.value
    const sameTracks = next.assets.length === current.length && next.assets.every((asset, index) => asset.assetId === current[index]?.assetId)
    if (!sameTracks) return
    manifest.value = next
    progress?.flush()
  } catch {
    // Progress stays on hold until the manifest can be reloaded.
  }
}

function leaveOfflinePlaybackForStreaming() {
  playbackSource.value = 'streaming'
  const currentDetail = detail.value
  if (currentDetail?.coverSource) {
    coverSrc.value = coverUrl(currentDetail.id, 'cover', currentDetail.coverVersion, 'audio')
  }
}

function initQueue(startAssetId: string, startPosition: number, files: AudioFile[], offline = false) {
  teardownQueueWatches()
  queue?.destroy()
  queue = useAudioQueue(bookId.value!, files, onFileEnd, {
    offlinePlayback: offline,
    onLeaveOfflinePlayback: leaveOfflinePlaybackForStreaming,
  })
  queue.goToAsset(startAssetId, startPosition)
  queue.setSpeed(settings.value?.playbackSpeed.value ?? 1)
  queue.setVolume(settings.value?.volume.value ?? 1)

  stopQueuePlayingWatch = watch(
    queue.isPlaying,
    (playing) => {
      if (isPlaying.value !== playing) isPlaying.value = playing
      if (playing) startTicker()
      else {
        stopTicker()
        progress?.flush()
      }
      updateMediaPlaybackState()
    },
    { immediate: true },
  )
  stopQueueErrorWatch = watch(
    queue.loadError,
    (message) => {
      // Clear when the queue recovers so Play remains reachable after a transient failure.
      error.value = message
    },
    { immediate: true },
  )
  syncFromQueue()
  currentPosition.value = startPosition
  currentFileIndex.value = queue.currentIndex.value
  recomputeAbsolutePosition()
}

function resolveLibraryProtection(detailLibraryId: number): boolean {
  const lib = libraries.value.find((entry) => entry.id === detailLibraryId)
  // Libraries may still be loading when a book opens directly; treat unknown as unprotected
  // until the list arrives (see watch below).
  if (!lib) return false
  return Boolean(lib.passwordProtected)
}

function resolveFileFormat(detailRes: BookDetail, nextFileId: number, manifestRes: AudiobookManifest): string {
  const fromDetail = detailRes.files.find((file) => file.id === nextFileId)?.format
  if (fromDetail) return fromDetail
  const fromManifest = manifestRes.assets.find((asset) => asset.fileId === nextFileId)?.format ?? manifestRes.assets[0]?.format
  return fromManifest || 'm4b'
}

function refreshLibraryProtectionFlag() {
  if (!isActive.value || libraryId.value == null) return
  fromPasswordProtectedLibrary.value = resolveLibraryProtection(libraryId.value)
}

function currentHistorySnapshot() {
  const assetId = audioFiles.value[currentFileIndex.value]?.assetId
  if (!assetId) return null
  return {
    assetId,
    positionSeconds: currentPosition.value,
    absoluteSeconds: absolutePositionSeconds.value,
    percentage: progressPct.value,
    chapterTitle: currentChapter.value?.title ?? null,
  }
}

function play() {
  if (!queue) return
  const wasPaused = !queue.isPlaying.value
  // Drop a stale queue load error so the full-player UI is not stuck on "Failed to load".
  if (error.value && queue.loadError.value) error.value = null
  requestAudioFocus('audiobook')
  queue.play()
  isPlaying.value = true
  session?.onActivity()
  updateMediaPlaybackState()
  if (wasPaused && trackingEnabled.value) {
    const snapshot = currentHistorySnapshot()
    if (snapshot) listeningHistory?.recordStarted(snapshot)
  }
}

function pause() {
  if (!queue) return
  queue.pause()
  isPlaying.value = false
  progress?.flush()
  updateMediaPlaybackState()
  if (trackingEnabled.value) {
    const snapshot = currentHistorySnapshot()
    if (snapshot) listeningHistory?.recordPaused(snapshot)
  }
}

function togglePlay() {
  if (!queue) return
  if (queue.isPlaying.value) pause()
  else play()
}

/**
 * Skip relative to the displayed book timeline, not a fresh HTML5 currentTime read.
 * Streamed media often returns 0 while paused or mid-seek; using that as the skip base
 * jumps to the start of the current file (minutes / previous chapter). Absolute seek
 * also crosses multi-file boundaries correctly.
 *
 * Skip does not record undo / listening-history before_seek entries: those are for
 * intentional scrub/chapter/track jumps, not routine +/- N second taps.
 */
function skipBySeconds(deltaSeconds: number) {
  if (!queue || !settings.value) return
  const total = totalBookDuration.value
  const target = absolutePositionSeconds.value + deltaSeconds
  const clamped = Math.max(0, total > 0 ? Math.min(target, total) : target)
  seekToAbsoluteSeconds(clamped, { recordUndo: false })
}

function skipBack() {
  if (!settings.value) return
  skipBySeconds(-settings.value.skipBackSeconds.value)
}

function skipForward() {
  if (!settings.value) return
  skipBySeconds(settings.value.skipForwardSeconds.value)
}

function prevTrack() {
  if (!queue || currentFileIndex.value === 0) return
  const wasPlaying = isPlaying.value
  let priorAbsolute = 0
  for (let i = 0; i < currentFileIndex.value - 1; i++) {
    priorAbsolute += (audioFiles.value[i]!.durationMs ?? 0) / 1000
  }
  recordCurrentPositionForUndo(priorAbsolute)
  progress?.flush()
  queue.prevFile()
  if (wasPlaying) {
    queue.play()
    isPlaying.value = true
  }
  syncFromQueue()
  persistSeekProgress(audioFiles.value[queue.currentIndex.value]?.assetId, queue.position())
  session?.onActivity()
}

function nextTrack() {
  if (!queue || currentFileIndex.value >= audioFiles.value.length - 1) return
  const wasPlaying = isPlaying.value
  let nextAbsolute = 0
  for (let i = 0; i <= currentFileIndex.value; i++) {
    nextAbsolute += (audioFiles.value[i]!.durationMs ?? 0) / 1000
  }
  recordCurrentPositionForUndo(nextAbsolute)
  progress?.flush()
  queue.nextFile()
  if (wasPlaying) {
    queue.play()
    isPlaying.value = true
  }
  syncFromQueue()
  persistSeekProgress(audioFiles.value[queue.currentIndex.value]?.assetId, queue.position())
  session?.onActivity()
}

function seekToAbsoluteSeconds(absoluteSecs: number, options?: { recordUndo?: boolean }) {
  if (!queue || audioFiles.value.length === 0) return
  const result = fileAndOffsetForSeconds(absoluteSecs)
  if (!result) return
  const { fileIndex, posInFile } = result
  const shouldRecordUndo = options?.recordUndo !== false
  if (shouldRecordUndo && !recordingSeek) {
    recordCurrentPositionForUndo(absoluteSecs)
  }
  const wasPlaying = isPlaying.value
  if (fileIndex !== queue.currentIndex.value) {
    queue.activateIndex(fileIndex, posInFile)
    if (wasPlaying) {
      queue.play()
      isPlaying.value = true
    }
  } else {
    queue.seek(posInFile)
  }
  currentPosition.value = posInFile
  currentFileIndex.value = fileIndex
  recomputeAbsolutePosition()
  persistSeekProgress(audioFiles.value[fileIndex]?.assetId, posInFile)
  session?.onActivity()
}

function undoLastSeek() {
  if (!queue || !seekHistory || !canUndoSeek.value) return
  const currentAssetId = audioFiles.value[currentFileIndex.value]?.assetId
  const swapWith = currentAssetId
    ? {
        absoluteSeconds: absolutePositionSeconds.value,
        assetId: currentAssetId,
        positionInFile: currentPosition.value,
        chapterTitle: currentChapter.value?.title ?? null,
      }
    : undefined
  const previous = seekHistory.pop(swapWith)
  if (!previous) return
  recordingSeek = true
  try {
    seekToAbsoluteSeconds(previous.absoluteSeconds)
  } finally {
    recordingSeek = false
  }
}

function setSleepTimer(minutes: number) {
  if (sleepTimerInterval) clearInterval(sleepTimerInterval)
  sleepAtChapterEnd.value = false
  sleepChapterStartMs = null
  sleepTimerRemaining.value = minutes * 60
  sleepTimerInterval = setInterval(() => {
    sleepTimerRemaining.value--
    if (sleepTimerRemaining.value <= 0) {
      clearInterval(sleepTimerInterval!)
      sleepTimerInterval = null
      pause()
    }
  }, 1000)
}

function setEndOfChapterSleep() {
  if (!manifest.value?.chapters.length) {
    setSleepTimer(30)
    return
  }
  if (sleepTimerInterval) {
    clearInterval(sleepTimerInterval)
    sleepTimerInterval = null
  }
  sleepTimerRemaining.value = 0
  sleepAtChapterEnd.value = true
  sleepChapterStartMs = currentChapter.value?.startMs ?? null
}

function extendSleepTimer() {
  sleepTimerRemaining.value += 15 * 60
}

function setPlaybackSpeed(rate: number) {
  settings.value?.setPlaybackSpeed(rate)
}

function setVolume(vol: number) {
  settings.value?.setVolume(vol)
}

function setSkipBackSeconds(secs: number) {
  settings.value?.setSkipBackSeconds(secs)
}

function setSkipForwardSeconds(secs: number) {
  settings.value?.setSkipForwardSeconds(secs)
}

function attachFullPlayer() {
  fullPlayerOpen.value = true
}

function detachFullPlayer() {
  fullPlayerOpen.value = false
}

function isCurrentBook(id: number): boolean {
  return isActive.value && bookId.value === id
}

/**
 * Pause, flush progress, and clear the active player (mini-player dismiss / logout / lock).
 */
function stop() {
  if (queue?.isPlaying.value) pause()
  else progress?.flush()
  destroyEngine({ clearMetadata: true })
}

/**
 * Dismiss the mini-player: pause, save, and clear.
 */
function dismiss() {
  stop()
}

function setTrackingEnabled(enabled: boolean) {
  trackingEnabled.value = enabled
}

function notifyActivity() {
  session?.onActivity()
}

function flushProgress() {
  progress?.flush()
}

async function open(options: AudiobookPlayerOpenOptions): Promise<void> {
  ensurePagehideListener()
  const generation = ++openGeneration
  const nextBookId = options.bookId
  const nextFileId = options.fileId
  const nextTracking = options.trackingEnabled !== false

  // Same book already loaded: reconnect without restarting audio.
  if (isActive.value && bookId.value === nextBookId && queue && manifest.value) {
    fileId.value = nextFileId
    trackingEnabled.value = nextTracking
    if (options.startAtMs != null && Number.isFinite(options.startAtMs)) {
      seekToAbsoluteSeconds(options.startAtMs / 1000)
    }
    registerMediaSessionHandlers()
    return
  }

  // Switching books: flush and tear down the previous engine first.
  // Do not bump openGeneration here: this call already owns the current generation.
  if (isActive.value) {
    if (queue?.isPlaying.value) pause()
    else progress?.flush()
    destroyEngine({ clearMetadata: false, bumpGeneration: false })
  }

  loading.value = true
  error.value = null
  bookId.value = nextBookId
  fileId.value = nextFileId
  trackingEnabled.value = nextTracking
  isActive.value = true

  settings.value = useAudioSettings(
    (rate) => queue?.setSpeed(rate),
    (vol) => queue?.setVolume(vol),
  )

  progress = useAudioProgress(nextBookId, {
    trackingEnabled,
    manifestRevision,
    assets: audioFiles,
    userId: currentUserId,
    onManifestStale: () => {
      void reloadStaleManifest()
    },
    autoFlushOnUnmount: false,
  })

  seekHistory = useSeekHistory(nextBookId)
  listeningHistory = useListeningHistory(nextBookId, { userId: currentUserId })
  listeningHistory.resetSessionMarkers()

  try {
    const offlineReady = await hasReadyOfflineCopy(nextBookId, currentUserId.value)
    let detailRes: BookDetail | null = null
    let manifestRes: AudiobookManifest | null = null
    let usingOffline = false

    try {
      const [detailJson, manifestJson] = await Promise.all([
        api(`/api/v1/books/${nextBookId}`).then((r) => {
          if (!r.ok) throw new Error(`Failed to load book (${r.status})`)
          return r.json() as Promise<BookDetail>
        }),
        api(`/api/v1/audiobooks/${nextBookId}/manifest`).then((r) => {
          if (!r.ok) throw new Error(`Failed to load audiobook manifest (${r.status})`)
          return r.json() as Promise<AudiobookManifest>
        }),
      ])
      detailRes = detailJson
      manifestRes = manifestJson
      usingOffline = offlineReady
    } catch (networkError) {
      if (!offlineReady) throw networkError
      const offline = await getOfflineRecord(nextBookId, currentUserId.value)
      if (!offline || offline.status !== 'ready') throw networkError
      manifestRes = offline.manifest
      detailRes = {
        ...(offline.card as unknown as BookDetail),
        id: offline.bookId,
        libraryId: offline.libraryId,
        title: offline.title,
        authors: offline.authors.map((name) => ({ id: 0, name, sortName: null })),
        folderPath: offline.title,
        coverSource: offline.hasCover ? 'extracted' : null,
        coverVersion: offline.coverVersion ?? '',
        files: offline.manifest.assets.map((asset) => ({
          id: asset.fileId,
          format: asset.format,
          role: 'content',
          sizeBytes: asset.sizeBytes,
        })),
      } as BookDetail
      usingOffline = true
    }

    await Promise.all([progress.load(), settings.value.init(), nextTracking ? listeningHistory.load() : Promise.resolve()])

    if (generation !== openGeneration || bookId.value !== nextBookId || !detailRes || !manifestRes) return

    detail.value = detailRes
    manifest.value = manifestRes
    playbackSource.value = usingOffline ? 'offline' : 'streaming'
    libraryId.value = detailRes.libraryId
    fileFormat.value = resolveFileFormat(detailRes, nextFileId, manifestRes)
    fromPasswordProtectedLibrary.value = resolveLibraryProtection(detailRes.libraryId)
    title.value = manifestRes.book.title || detailRes.title || detailRes.folderPath.split('/').pop() || 'Untitled'
    authors.value = Array.isArray(detailRes.authors) ? detailRes.authors.map((author) => (typeof author === 'string' ? author : author.name)) : []
    narrators.value = manifestRes.book.narrators ?? []
    coverSrc.value = usingOffline
      ? audiobookCoverCacheKey(nextBookId)
      : detailRes.coverSource
        ? coverUrl(nextBookId, 'cover', detailRes.coverVersion, 'audio')
        : null

    if (!manifestRes.assets.length) {
      error.value = 'No audio files found for this book.'
      loading.value = false
      return
    }

    let startAssetId = manifestRes.assets[0]!.assetId
    let startPosition = 0

    if (options.startAtMs != null && Number.isFinite(options.startAtMs)) {
      const located = fileAndOffsetForSeconds(options.startAtMs / 1000)
      if (located) {
        startAssetId = manifestRes.assets[located.fileIndex]!.assetId
        startPosition = located.posInFile
      }
    } else if (progress.loaded.value && progress.resumeAssetId.value !== null) {
      startAssetId = progress.resumeAssetId.value
      startPosition = progress.resumePosition.value
    } else {
      const detailAudioFiles =
        detailRes.files.filter((file) => file.format && ['m4b', 'm4a', 'mp3', 'opus', 'ogg', 'flac'].includes(file.format.toLowerCase())) ?? []
      const detailIndex = detailAudioFiles.findIndex((file) => file.id === nextFileId)
      startAssetId = manifestRes.assets[Math.max(0, detailIndex)]?.assetId ?? startAssetId
    }

    session = useReadingSession(nextFileId, () => ({ percentage: progressPct.value }), {
      trackingEnabled,
      sessionType: 'listen',
      autoDisposeOnUnmount: false,
    })

    initQueue(
      startAssetId,
      startPosition,
      manifestRes.assets.map((f) => ({
        assetId: f.assetId,
        format: f.format,
        durationMs: f.durationMs,
      })),
      usingOffline,
    )

    updateMediaSessionMetadata(detailRes)
    registerMediaSessionHandlers()
    requestAudioFocus('audiobook')
    loading.value = false
  } catch (e) {
    if (generation !== openGeneration || bookId.value !== nextBookId) return
    error.value = e instanceof Error ? e.message : 'Failed to load audiobook'
    loading.value = false
  }
}

/**
 * Stop playback when private libraries are locked and the active book belongs to one.
 */
function stopIfPrivateLibraryLocked() {
  if (!isActive.value || libraryId.value == null) return
  refreshLibraryProtectionFlag()
  if (!fromPasswordProtectedLibrary.value) return
  stop()
}

registerAudioFocusOwner('audiobook', () => {
  if (isPlaying.value) pause()
})

watch(title, (newTitle) => {
  if ('mediaSession' in navigator && navigator.mediaSession.metadata) {
    navigator.mediaSession.metadata.title = newTitle
  }
})

// Book may open before useLibraries() has fetched; re-resolve once the list lands.
watch(
  libraries,
  () => {
    refreshLibraryProtectionFlag()
  },
  { deep: true },
)

export function useAudiobookPlayer() {
  return {
    isActive,
    isPlaying,
    fullPlayerOpen,
    loading,
    error,
    bookId,
    fileId,
    fileFormat,
    libraryId,
    title,
    authors,
    narrators,
    coverSrc,
    detail,
    manifest,
    audioFiles,
    currentPosition,
    currentFileIndex,
    absolutePositionSeconds,
    totalBookDuration,
    progressPct,
    currentChapter,
    currentChapterTitle,
    canUndoSeek,
    lastSeekEntry,
    listeningHistoryEntries,
    listeningHistoryLoading,
    reloadListeningHistory: () => listeningHistory?.load() ?? Promise.resolve(),
    playbackSpeed,
    volume,
    skipBackSeconds,
    skipForwardSeconds,
    sleepTimerRemaining,
    sleepAtChapterEnd,
    sleepTimerActive,
    trackingEnabled,
    playbackSource,
    settings,
    open,
    attachFullPlayer,
    detachFullPlayer,
    isCurrentBook,
    play,
    pause,
    togglePlay,
    skipBack,
    skipForward,
    prevTrack,
    nextTrack,
    seekToAbsoluteSeconds,
    undoLastSeek,
    fileAndOffsetForSeconds,
    setSleepTimer,
    setEndOfChapterSleep,
    extendSleepTimer,
    cancelSleepTimer,
    setPlaybackSpeed,
    setVolume,
    setSkipBackSeconds,
    setSkipForwardSeconds,
    setTrackingEnabled,
    notifyActivity,
    flushProgress,
    syncFromQueue,
    stop,
    dismiss,
    stopIfPrivateLibraryLocked,
    persistSeekProgress,
    recordCurrentPositionForUndo,
  }
}
