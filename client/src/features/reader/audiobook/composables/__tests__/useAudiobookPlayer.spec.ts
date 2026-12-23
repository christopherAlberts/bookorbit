import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { ref } from 'vue'
import type { AudiobookManifest, BookDetail } from '@bookorbit/types'

type Listener = EventListenerOrEventListenerObject

const mocks = vi.hoisted(() => {
  const elements: Array<{
    src: string
    currentTime: number
    duration: number
    paused: boolean
    ended: boolean
    playbackRate: number
    volume: number
    preload: string
    readyState: number
    error: MediaError | null
    emit: (type: string) => void
    emitLoad: (durationSeconds?: number) => void
    play: () => Promise<void>
    pause: () => void
  }> = []

  class MockAudio {
    src = ''
    currentTime = 0
    duration = Number.NaN
    paused = true
    ended = false
    playbackRate = 1
    volume = 1
    preload = 'metadata'
    readyState = 0
    error: MediaError | null = null
    readonly listeners = new Map<string, Set<Listener>>()

    constructor() {
      elements.push(this)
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
      this.readyState = 1
      this.ended = false
      this.error = null
    }

    play() {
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
      if (name === 'src') this.src = ''
    }

    emitLoad(durationSeconds = 600) {
      this.duration = durationSeconds
      this.readyState = 4
      this.emit('loadedmetadata')
      this.emit('canplay')
    }
  }

  return {
    elements,
    MockAudio,
    libraries: null as unknown as import('vue').Ref<Array<{ id: number; name: string; passwordProtected: boolean }>>,
    api: vi.fn<(input: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>>(),
    requestAudioFocus: vi.fn<(owner: string) => void>(),
    registerAudioFocusOwner: vi.fn<(owner: string, pause: () => void) => void>(),
    coverUrl: vi.fn<(...args: unknown[]) => string>().mockReturnValue('/cover.jpg'),
    createCoverFillArtworkUrl: vi.fn<(...args: unknown[]) => Promise<string | null>>().mockResolvedValue(null),
  }
})

vi.stubGlobal('Audio', mocks.MockAudio)
vi.mock('@/lib/api', () => ({ api: mocks.api, refreshAccessToken: vi.fn<() => Promise<string>>() }))
vi.mock('@/lib/audio-focus', () => ({
  registerAudioFocusOwner: mocks.registerAudioFocusOwner,
  requestAudioFocus: mocks.requestAudioFocus,
}))
vi.mock('@/features/book/composables/useCoverVersions', () => ({
  useCoverVersions: () => ({ coverUrl: mocks.coverUrl }),
}))
vi.mock('@/features/book/lib/cover-fill-artwork', () => ({
  createCoverFillArtworkUrl: mocks.createCoverFillArtworkUrl,
}))
vi.mock('@/features/library/composables/useLibraries', async () => {
  const { ref } = await import('vue')
  mocks.libraries = ref([{ id: 1, name: 'Lib', passwordProtected: true }])
  return {
    useLibraries: () => ({ libraries: mocks.libraries }),
  }
})
vi.mock('@/features/auth/composables/useAuth', async () => {
  const { ref } = await import('vue')
  return {
    useAuth: () => ({ user: ref({ id: 1 }) }),
  }
})
vi.mock('../../offline/offline-storage', () => ({
  hasReadyOfflineCopy: vi.fn<(bookId: number, userId?: number | null) => Promise<boolean>>().mockResolvedValue(false),
  getOfflineRecord: vi.fn<(bookId: number, userId?: number | null) => Promise<undefined>>().mockResolvedValue(undefined),
}))
vi.mock('../useAudioSettings', () => ({
  useAudioSettings: () => ({
    playbackSpeed: ref(1),
    volume: ref(1),
    skipBackSeconds: ref(15),
    skipForwardSeconds: ref(30),
    init: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    setPlaybackSpeed: vi.fn<(rate: number) => void>(),
    setVolume: vi.fn<(vol: number) => void>(),
    setSkipBackSeconds: vi.fn<(secs: number) => void>(),
    setSkipForwardSeconds: vi.fn<(secs: number) => void>(),
  }),
}))
vi.mock('../useAudioProgress', () => ({
  useAudioProgress: () => ({
    resumeAssetId: ref<string | null>(null),
    resumePosition: ref(0),
    revision: ref(0),
    loaded: ref(true),
    load: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    update: vi.fn<(assetId: string, positionSeconds: number) => void>(),
    flush: vi.fn<() => void>(),
  }),
}))
vi.mock('../../../shared/composables/useReadingSession', () => ({
  useReadingSession: () => ({
    onActivity: vi.fn<() => void>(),
    endSession: vi.fn<() => void>(),
    dispose: vi.fn<() => void>(),
    elapsedMinutes: ref(0),
  }),
}))
vi.mock('@/services/storage', () => ({
  storage: {
    get: vi.fn<(key: string, fallback?: unknown) => unknown>().mockReturnValue([]),
    set: vi.fn<(key: string, value: unknown) => void>(),
    remove: vi.fn<(key: string) => void>(),
  },
}))

import { useAudiobookPlayer } from '../useAudiobookPlayer'

const BOOK_ID = 42
const FILE_ID = 99

const mediaSessionHandlers = new Map<string, (() => void) | null>()
const setActionHandler = vi.fn<(action: string, handler: (() => void) | null) => void>((action, handler) => {
  mediaSessionHandlers.set(action, handler)
})

function installMediaSessionMock() {
  mediaSessionHandlers.clear()
  setActionHandler.mockClear()
  class FakeMediaMetadata {
    constructor(public readonly data: unknown) {}
  }
  vi.stubGlobal('MediaMetadata', FakeMediaMetadata)
  Object.defineProperty(navigator, 'mediaSession', {
    configurable: true,
    value: {
      setActionHandler,
      playbackState: 'none',
      metadata: null as FakeMediaMetadata | null,
    },
  })
}

function bookDetail(): BookDetail {
  return {
    id: BOOK_ID,
    libraryId: 1,
    libraryName: 'Lib',
    status: 'present',
    folderPath: '/books/Orbit',
    addedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: null,
    title: 'Orbit',
    subtitle: null,
    description: null,
    isbn10: null,
    isbn13: null,
    publisher: null,
    publishedDate: null,
    publishedYear: null,
    language: null,
    pageCount: null,
    seriesName: null,
    seriesIndex: null,
    rating: null,
    personalNote: null,
    personalNoteUpdatedAt: null,
    communityRatings: [],
    coverSource: null,
    coverMedia: [],
    covers: { ebook: null, audio: null },
    coverVersion: 'v1',
    hardcoverEditionId: null,
    providerIds: {},
    authors: [{ id: 1, name: 'Ada', sortName: 'Ada' }],
    genres: [],
    tags: [],
    files: [
      {
        id: FILE_ID,
        role: 'content',
        format: 'm4b',
        filename: 'orbit.m4b',
        sizeBytes: 100,
        absolutePath: '/books/Orbit/orbit.m4b',
        createdAt: '2026-01-01T00:00:00.000Z',
        durationSeconds: 600,
      },
    ],
    lastWrittenAt: null,
    metadataScore: null,
    readStatus: null,
    audioMetadata: null,
    readAloudSync: {
      mode: 'auto',
      state: 'unavailable',
      unavailableReason: 'no_media_overlay_epub',
      overlayFileId: null,
      audioDurationSeconds: null,
      overlayDurationSeconds: null,
      durationDifferenceSeconds: null,
      durationDifferenceRatio: null,
      koreaderDownloadAvailable: false,
    },
    formatPriority: [],
    comicMetadata: null,
    customMetadata: [],
    lockedFields: [],
    collections: [],
  }
}

function manifest(bookId = BOOK_ID): AudiobookManifest {
  return {
    schema: 'bookorbit.audiobook-manifest',
    schemaVersion: 2,
    revision: 'rev-1',
    book: { id: bookId, title: 'Orbit', authors: ['Ada'], narrators: [], hasCover: false },
    assets: [{ assetId: 'a1', fileId: FILE_ID, sequence: 0, format: 'm4b', durationMs: 600_000, sizeBytes: 100, etag: 'e1' }],
    chapters: [{ id: 'c1', title: 'One', assetId: 'a1', sequence: 0, startMs: 0, endMs: 600_000, assetOffsetMs: 0 }],
    totalDurationMs: 600_000,
  }
}

function stubApis(detail = bookDetail(), man = manifest()) {
  mocks.api.mockImplementation(async (input: string) => {
    if (input === `/api/v1/books/${detail.id}`) return { ok: true, status: 200, json: async () => detail }
    if (input === `/api/v1/audiobooks/${detail.id}/manifest`) return { ok: true, status: 200, json: async () => man }
    return { ok: true, status: 200, json: async () => ({}) }
  })
}

function primaryAudio() {
  // Each queue constructs playback then preload; the latest playback node is at length-2.
  return mocks.elements.at(-2) ?? mocks.elements[0]!
}

describe('useAudiobookPlayer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.elements.length = 0
    vi.stubGlobal('Audio', mocks.MockAudio)
    mocks.libraries.value = [{ id: 1, name: 'Lib', passwordProtected: true }]
    installMediaSessionMock()
    useAudiobookPlayer().stop()
    stubApis()
  })

  it('keeps playback active across full-player detach/attach without recreating the queue', async () => {
    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    expect(mocks.elements.length).toBeGreaterThanOrEqual(2)
    primaryAudio().emitLoad()

    player.play()
    expect(player.isPlaying.value).toBe(true)
    const elementCountAfterPlay = mocks.elements.length

    player.attachFullPlayer()
    expect(player.fullPlayerOpen.value).toBe(true)
    player.detachFullPlayer()
    expect(player.fullPlayerOpen.value).toBe(false)
    expect(player.isActive.value).toBe(true)
    expect(player.isPlaying.value).toBe(true)

    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    expect(mocks.elements.length).toBe(elementCountAfterPlay)
    expect(player.isPlaying.value).toBe(true)
    expect(player.fileFormat.value).toBe('m4b')
  })

  it('stores the audio file format for mini-player navigation back to the reader', async () => {
    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    expect(player.fileFormat.value).toBe('m4b')
  })

  it('skips back and forward by configured seconds after continuous playback', async () => {
    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    const audio = primaryAudio()
    audio.emitLoad()
    player.play()

    // Continuous playback advances currentTime; UI tracks absolute time.
    audio.currentTime = 180
    player.syncFromQueue()
    expect(player.absolutePositionSeconds.value).toBe(180)

    player.skipBack()
    expect(player.absolutePositionSeconds.value).toBe(165)
    expect(audio.currentTime).toBe(165)

    player.skipForward()
    expect(player.absolutePositionSeconds.value).toBe(195)
    expect(audio.currentTime).toBe(195)
  })

  it('does not jump to the start when HTML5 reports 0 during skip-back', async () => {
    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    const audio = primaryAudio()
    audio.emitLoad()
    player.play()

    audio.currentTime = 240
    player.syncFromQueue()
    expect(player.absolutePositionSeconds.value).toBe(240)

    // Simulate the HTML5 mid-seek / paused glitch: currentTime returns 0 while the UI still
    // shows the last good absolute time. Skip must use that displayed time, not the 0.
    audio.currentTime = 0
    player.skipBack()

    expect(player.absolutePositionSeconds.value).toBe(225)
    expect(audio.currentTime).toBe(225)
    expect(player.currentFileIndex.value).toBe(0)
  })

  it('does not write listening-history before_seek entries for skip taps', async () => {
    mocks.api.mockImplementation(async (input: string, init?: RequestInit) => {
      if (input === `/api/v1/books/${BOOK_ID}`) return { ok: true, status: 200, json: async () => bookDetail() }
      if (input === `/api/v1/audiobooks/${BOOK_ID}/manifest`) return { ok: true, status: 200, json: async () => manifest() }
      if (input.includes('/listening-history') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          eventType: string
          absolutePositionMs: number
          positionMs: number
          percentage: number
        }
        return {
          ok: true,
          status: 201,
          json: async () => ({
            id: 1,
            eventType: body.eventType,
            absolutePositionMs: body.absolutePositionMs,
            positionMs: body.positionMs,
            percentage: body.percentage,
            chapterTitle: null,
            createdAt: '2026-01-01T00:00:00.000Z',
          }),
        }
      }
      if (input.includes('/listening-history')) return { ok: true, status: 200, json: async () => [] }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    const audio = primaryAudio()
    audio.emitLoad()
    audio.currentTime = 300
    player.syncFromQueue()

    mocks.api.mockClear()
    player.skipBack()
    player.skipForward()
    await flushPromises()

    const skipHistoryPosts = mocks.api.mock.calls.filter(
      ([url, init]) => typeof url === 'string' && url.includes('/listening-history') && init?.method === 'POST',
    )
    expect(skipHistoryPosts).toHaveLength(0)

    player.seekToAbsoluteSeconds(30)
    await flushPromises()

    const scrubHistoryPosts = mocks.api.mock.calls.filter(
      ([url, init]) => typeof url === 'string' && url.includes('/listening-history') && init?.method === 'POST',
    )
    expect(scrubHistoryPosts.length).toBeGreaterThan(0)
    const body = JSON.parse(String(scrubHistoryPosts[0]![1]?.body)) as { eventType: string }
    expect(body.eventType).toBe('before_seek')
  })

  it('advances to the next file and keeps playing when the current part ends', async () => {
    const audioFileIdB = 100
    const multi = bookDetail()
    multi.files = [
      ...multi.files,
      {
        id: audioFileIdB,
        role: 'content',
        format: 'mp3',
        filename: 'orbit-2.mp3',
        sizeBytes: 100,
        absolutePath: '/books/Orbit/orbit-2.mp3',
        createdAt: '2026-01-01T00:00:00.000Z',
        durationSeconds: 300,
      },
    ]
    const man = manifest()
    man.assets = [
      { assetId: 'a1', fileId: FILE_ID, sequence: 0, format: 'mp3', durationMs: 300_000, sizeBytes: 100, etag: 'e1' },
      { assetId: 'a2', fileId: audioFileIdB, sequence: 1, format: 'mp3', durationMs: 300_000, sizeBytes: 100, etag: 'e2' },
    ]
    man.chapters = [
      { id: 'c1', title: 'Part01', assetId: 'a1', sequence: 0, startMs: 0, endMs: 300_000, assetOffsetMs: 0 },
      { id: 'c2', title: 'Part02', assetId: 'a2', sequence: 1, startMs: 300_000, endMs: 600_000, assetOffsetMs: 0 },
    ]
    man.totalDurationMs = 600_000
    stubApis(multi, man)

    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    const audio = primaryAudio()
    audio.emitLoad(300)
    player.play()
    expect(player.isPlaying.value).toBe(true)

    audio.ended = true
    audio.paused = true
    audio.currentTime = 300
    audio.emit('ended')
    audio.emit('pause')
    await flushPromises()
    primaryAudio().emitLoad(300)
    await flushPromises()

    expect(player.currentFileIndex.value).toBe(1)
    expect(player.isPlaying.value).toBe(true)
    expect(primaryAudio().src).toContain('a2')
  })

  it('skips across multi-file boundaries on the absolute book timeline', async () => {
    const audioFileIdB = 100
    const multi = bookDetail()
    multi.files = [
      ...multi.files,
      {
        id: audioFileIdB,
        role: 'content',
        format: 'mp3',
        filename: 'orbit-2.mp3',
        sizeBytes: 100,
        absolutePath: '/books/Orbit/orbit-2.mp3',
        createdAt: '2026-01-01T00:00:00.000Z',
        durationSeconds: 300,
      },
    ]
    const man = manifest()
    man.assets = [
      { assetId: 'a1', fileId: FILE_ID, sequence: 0, format: 'mp3', durationMs: 300_000, sizeBytes: 100, etag: 'e1' },
      { assetId: 'a2', fileId: audioFileIdB, sequence: 1, format: 'mp3', durationMs: 300_000, sizeBytes: 100, etag: 'e2' },
    ]
    man.totalDurationMs = 600_000
    stubApis(multi, man)

    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    primaryAudio().emitLoad(300)

    // 5s into file 2 (absolute 305). Skip back 15s should land 10s before the end of file 1.
    player.seekToAbsoluteSeconds(305)
    primaryAudio().emitLoad(300)
    expect(player.currentFileIndex.value).toBe(1)
    expect(player.absolutePositionSeconds.value).toBe(305)

    player.skipBack()
    expect(player.currentFileIndex.value).toBe(0)
    expect(player.absolutePositionSeconds.value).toBe(290)

    player.skipForward()
    expect(player.currentFileIndex.value).toBe(1)
    expect(player.absolutePositionSeconds.value).toBe(320)
  })

  it('binds lock-screen prev/next track actions to second-based skip, not track changes', async () => {
    const audioFileIdB = 100
    const multi = bookDetail()
    multi.files = [
      ...multi.files,
      {
        id: audioFileIdB,
        role: 'content',
        format: 'm4b',
        filename: 'orbit-2.m4b',
        sizeBytes: 100,
        absolutePath: '/books/Orbit/orbit-2.m4b',
        createdAt: '2026-01-01T00:00:00.000Z',
        durationSeconds: 600,
      },
    ]
    const man = manifest()
    man.assets = [
      { assetId: 'a1', fileId: FILE_ID, sequence: 0, format: 'm4b', durationMs: 600_000, sizeBytes: 100, etag: 'e1' },
      { assetId: 'a2', fileId: audioFileIdB, sequence: 1, format: 'm4b', durationMs: 600_000, sizeBytes: 100, etag: 'e2' },
    ]
    man.totalDurationMs = 1_200_000
    stubApis(multi, man)

    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    primaryAudio().emitLoad()
    setActionHandler.mockClear()
    mediaSessionHandlers.clear()

    // Re-attach registers media session handlers without restarting audio.
    player.attachFullPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    player.seekToAbsoluteSeconds(120)
    expect(player.currentFileIndex.value).toBe(0)
    expect(player.absolutePositionSeconds.value).toBe(120)

    expect(setActionHandler).toHaveBeenCalledWith('previoustrack', expect.any(Function))
    expect(setActionHandler).toHaveBeenCalledWith('nexttrack', expect.any(Function))
    expect(setActionHandler).toHaveBeenCalledWith('seekbackward', expect.any(Function))
    expect(setActionHandler).toHaveBeenCalledWith('seekforward', expect.any(Function))

    const previousTrack = mediaSessionHandlers.get('previoustrack')
    const nextTrackHandler = mediaSessionHandlers.get('nexttrack')
    const seekBackward = mediaSessionHandlers.get('seekbackward')
    const seekForward = mediaSessionHandlers.get('seekforward')
    expect(previousTrack).toBe(seekBackward)
    expect(nextTrackHandler).toBe(seekForward)

    previousTrack?.()
    expect(player.currentFileIndex.value).toBe(0)
    expect(player.absolutePositionSeconds.value).toBe(105)

    nextTrackHandler?.()
    expect(player.currentFileIndex.value).toBe(0)
    expect(player.absolutePositionSeconds.value).toBe(135)
  })

  it('keeps the audio format when the book also has an EPUB (paired ebook+audiobook)', async () => {
    const audioFileId = 71
    const paired = bookDetail()
    paired.files = [
      {
        id: 10,
        role: 'primary',
        format: 'epub',
        filename: 'orbit.epub',
        sizeBytes: 200,
        absolutePath: '/books/Orbit/orbit.epub',
        createdAt: '2026-01-01T00:00:00.000Z',
        durationSeconds: null,
      },
      {
        id: audioFileId,
        role: 'content',
        format: 'm4b',
        filename: 'orbit.m4b',
        sizeBytes: 100,
        absolutePath: '/books/Orbit/orbit.m4b',
        createdAt: '2026-01-01T00:00:00.000Z',
        durationSeconds: 600,
      },
    ]
    const man = manifest()
    man.assets[0]!.fileId = audioFileId
    stubApis(paired, man)

    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: audioFileId })
    await flushPromises()

    // Must resolve the audiobook file's format, not the primary EPUB, or mini-player
    // navigate-back mounts the EPUB reader ("Failed to open EPUB").
    expect(player.fileId.value).toBe(audioFileId)
    expect(player.fileFormat.value).toBe('m4b')
    expect(player.fileFormat.value).not.toBe('epub')
  })

  it('switches books by destroying the previous queue before loading the next', async () => {
    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    primaryAudio().emitLoad()
    player.play()

    const otherDetail = { ...bookDetail(), id: 43, title: 'Other' }
    const otherManifest = manifest(43)
    otherManifest.book.title = 'Other'
    otherManifest.assets[0]!.assetId = 'a2'
    stubApis(otherDetail, otherManifest)

    await player.open({ bookId: 43, fileId: FILE_ID })
    await flushPromises()

    expect(player.bookId.value).toBe(43)
    expect(player.title.value).toBe('Other')
    expect(player.isActive.value).toBe(true)
  })

  it('dismiss stops playback and clears the active book', async () => {
    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    primaryAudio().emitLoad()
    player.play()

    player.dismiss()
    expect(player.isActive.value).toBe(false)
    expect(player.isPlaying.value).toBe(false)
    expect(player.bookId.value).toBeNull()
  })

  it('stopIfPrivateLibraryLocked stops when the active book is from a protected library', async () => {
    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    expect(player.isActive.value).toBe(true)

    player.stopIfPrivateLibraryLocked()
    expect(player.isActive.value).toBe(false)
  })

  it('re-resolves password protection after libraries load for a book opened early', async () => {
    mocks.libraries.value = []
    const player = useAudiobookPlayer()
    await player.open({ bookId: BOOK_ID, fileId: FILE_ID })
    await flushPromises()
    expect(player.isActive.value).toBe(true)

    // Libraries were empty at open time, so lock should not stop yet.
    player.stopIfPrivateLibraryLocked()
    expect(player.isActive.value).toBe(true)

    mocks.libraries.value = [{ id: 1, name: 'Lib', passwordProtected: true }]
    await flushPromises()

    player.stopIfPrivateLibraryLocked()
    expect(player.isActive.value).toBe(false)
  })
})
