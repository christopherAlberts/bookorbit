import { ref } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AudiobookManifest, BookDetail } from '@bookorbit/types'

import AudiobookReaderView from '../AudiobookReaderView.vue'
import BookCoverPlaceholder from '@/features/book/components/BookCoverPlaceholder.vue'
import CoverFill from '@/features/book/components/CoverFill.vue'

const BOOK_ID = 7
const FILE_ID = 71
const COVER_VERSION = 'ebook:2026-09-20T10:00:00.000Z:2026-09-21T12:30:00.000Z'

const mocks = vi.hoisted(() => ({
  open: vi.fn<(opts: unknown) => Promise<void>>().mockResolvedValue(undefined),
  attachFullPlayer: vi.fn<() => void>(),
  detachFullPlayer: vi.fn<() => void>(),
  play: vi.fn<() => void>(),
  togglePlay: vi.fn<() => void>(),
  setTrackingEnabled: vi.fn<(enabled: boolean) => void>(),
  notifyActivity: vi.fn<() => void>(),
}))

const isPlaying = ref(false)
const loading = ref(false)
const error = ref<string | null>(null)
const detail = ref<BookDetail | null>(null)
const manifest = ref<AudiobookManifest | null>(null)
const audioFiles = ref([])
const currentPosition = ref(0)
const currentFileIndex = ref(0)
const absolutePositionSeconds = ref(0)
const totalBookDuration = ref(3600)
const progressPct = ref(0)
const currentChapter = ref(null)
const canUndoSeek = ref(false)
const lastSeekEntry = ref(null)
const listeningHistoryEntries = ref([])
const listeningHistoryLoading = ref(false)
const sleepTimerRemaining = ref(0)
const sleepAtChapterEnd = ref(false)
const sleepTimerActive = ref(false)
const coverSrc = ref<string | null>(null)
const title = ref('The Long Orbit')
const settings = ref({
  playbackSpeed: ref(1),
  volume: ref(1),
  skipBackSeconds: ref(15),
  skipForwardSeconds: ref(30),
  setSkipBackSeconds: vi.fn<(secs: number) => void>(),
  setSkipForwardSeconds: vi.fn<(secs: number) => void>(),
})

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { bookId: '7', fileId: '71' }, query: {} }),
  useRouter: () => ({
    back: vi.fn<() => void>(),
    replace: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    push: vi.fn<(to: unknown) => Promise<void>>(),
  }),
}))

vi.mock('../composables/useAudiobookPlayer', () => ({
  useAudiobookPlayer: () => ({
    isPlaying,
    loading,
    error,
    detail,
    manifest,
    audioFiles,
    currentPosition,
    currentFileIndex,
    absolutePositionSeconds,
    totalBookDuration,
    progressPct,
    currentChapter,
    canUndoSeek,
    lastSeekEntry,
    listeningHistoryEntries,
    listeningHistoryLoading,
    reloadListeningHistory: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    sleepTimerRemaining,
    sleepAtChapterEnd,
    sleepTimerActive,
    settings,
    playbackSource: ref<'offline' | 'streaming'>('streaming'),
    coverSrc,
    title,
    attachFullPlayer: mocks.attachFullPlayer,
    detachFullPlayer: mocks.detachFullPlayer,
    open: mocks.open,
    play: mocks.play,
    togglePlay: mocks.togglePlay,
    skipBack: vi.fn<() => void>(),
    skipForward: vi.fn<() => void>(),
    prevTrack: vi.fn<() => void>(),
    nextTrack: vi.fn<() => void>(),
    seekToAbsoluteSeconds: vi.fn<(secs: number) => void>(),
    undoLastSeek: vi.fn<() => void>(),
    setSleepTimer: vi.fn<(minutes: number) => void>(),
    setEndOfChapterSleep: vi.fn<() => void>(),
    extendSleepTimer: vi.fn<() => void>(),
    cancelSleepTimer: vi.fn<() => void>(),
    setPlaybackSpeed: vi.fn<(rate: number) => void>(),
    setVolume: vi.fn<(vol: number) => void>(),
    setSkipBackSeconds: vi.fn<(secs: number) => void>(),
    setSkipForwardSeconds: vi.fn<(secs: number) => void>(),
    setTrackingEnabled: mocks.setTrackingEnabled,
    notifyActivity: mocks.notifyActivity,
  }),
}))

vi.mock('../composables/useAudioBookmarks', () => ({
  useAudioBookmarks: () => ({
    bookmarks: ref([]),
    load: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    add: vi.fn<(positionSeconds: number, title: string, chapterId?: string) => Promise<null>>().mockResolvedValue(null),
    remove: vi.fn<(bookmarkId: string) => Promise<void>>().mockResolvedValue(undefined),
  }),
}))

vi.mock('../../shared/composables/useFullscreen', () => ({
  useFullscreen: () => ({ isFullscreen: ref(false), toggleFullscreen: vi.fn<() => void>() }),
}))

function bookDetail(overrides: Partial<BookDetail> = {}): BookDetail {
  return {
    id: BOOK_ID,
    libraryId: 1,
    libraryName: 'Library',
    status: 'present',
    folderPath: '/path/to/library/The Long Orbit',
    addedAt: '2026-09-01T00:00:00.000Z',
    updatedAt: null,
    title: 'The Long Orbit',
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
    coverSource: 'extracted',
    coverMedia: ['ebook', 'audio'],
    covers: {
      ebook: { source: 'extracted', updatedAt: '2026-09-20T10:00:00.000Z', width: 600, height: 900 },
      audio: { source: 'custom', updatedAt: '2026-09-21T12:30:00.000Z', width: 1000, height: 1000 },
    },
    coverVersion: COVER_VERSION,
    hardcoverEditionId: null,
    providerIds: {},
    authors: [{ id: 1, name: 'Ada Vance', sortName: 'Vance, Ada' }],
    genres: [],
    tags: [],
    files: [
      {
        id: FILE_ID,
        role: 'content',
        format: 'm4b',
        filename: 'the-long-orbit.m4b',
        sizeBytes: 4096,
        absolutePath: '/path/to/library/The Long Orbit/the-long-orbit.m4b',
        createdAt: '2026-09-01T00:00:00.000Z',
        durationSeconds: 3600,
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
    ...overrides,
  }
}

function audiobookManifest(): AudiobookManifest {
  return {
    schema: 'bookorbit.audiobook-manifest',
    schemaVersion: 2,
    revision: 'manifest-rev-1',
    book: { id: BOOK_ID, title: 'The Long Orbit', authors: ['Ada Vance'], narrators: ['Sam Reed'], hasCover: true },
    assets: [{ assetId: 'asset-1', fileId: FILE_ID, sequence: 0, format: 'm4b', durationMs: 3_600_000, sizeBytes: 4096, etag: 'etag-1' }],
    chapters: [{ id: 'chapter-1', title: 'Launch', assetId: 'asset-1', sequence: 0, startMs: 0, endMs: 3_600_000, assetOffsetMs: 0 }],
    totalDurationMs: 3_600_000,
  }
}

function coverRequest(url: string) {
  const parsed = new URL(url, 'http://localhost')
  return { path: parsed.pathname, medium: parsed.searchParams.get('medium'), version: parsed.searchParams.get('t') }
}

function backgroundImageUrls(wrapper: VueWrapper): string[] {
  return wrapper
    .findAll('div')
    .map((div) => /^url\("?(.*?)"?\)$/.exec((div.element as HTMLElement).style.backgroundImage)?.[1])
    .filter((url): url is string => url !== undefined)
}

let wrapper: VueWrapper | null = null

async function mountView() {
  wrapper = mount(AudiobookReaderView, {
    props: { bookId: BOOK_ID, fileId: FILE_ID },
    global: { stubs: { BookCoverPlaceholder: true } },
  })
  await flushPromises()
  return wrapper
}

describe('AudiobookReaderView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    detail.value = bookDetail()
    manifest.value = audiobookManifest()
    loading.value = false
    error.value = null
    coverSrc.value = `/api/v1/books/${BOOK_ID}/cover?medium=audio&t=${encodeURIComponent(COVER_VERSION)}`
    title.value = 'The Long Orbit'
  })

  afterEach(() => {
    wrapper?.unmount()
    wrapper = null
  })

  it('attaches to the persistent player on mount and detaches without stopping on unmount', async () => {
    await mountView()
    expect(mocks.attachFullPlayer).toHaveBeenCalledOnce()
    expect(mocks.open).toHaveBeenCalledWith({
      bookId: BOOK_ID,
      fileId: FILE_ID,
      trackingEnabled: true,
      startAtMs: null,
    })

    wrapper!.unmount()
    wrapper = null
    expect(mocks.detachFullPlayer).toHaveBeenCalledOnce()
  })

  it('re-attaches to an already-playing session by calling open again without errors', async () => {
    mocks.open.mockResolvedValue(undefined)
    const first = await mountView()
    first.unmount()
    wrapper = null
    expect(mocks.detachFullPlayer).toHaveBeenCalledOnce()

    vi.clearAllMocks()
    mocks.open.mockResolvedValue(undefined)
    const second = await mountView()
    expect(mocks.attachFullPlayer).toHaveBeenCalledOnce()
    expect(mocks.open).toHaveBeenCalledWith({
      bookId: BOOK_ID,
      fileId: FILE_ID,
      trackingEnabled: true,
      startAtMs: null,
    })
    expect(second.text()).toContain('The Long Orbit')
  })

  it('draws the cover and backdrop from the audio slot, versioned by coverVersion', async () => {
    const view = await mountView()

    const coverFill = view.findComponent(CoverFill)
    expect(coverFill.exists()).toBe(true)
    const src = coverFill.props('src')
    expect(coverRequest(src)).toEqual({ path: `/api/v1/books/${BOOK_ID}/cover`, medium: 'audio', version: COVER_VERSION })
    expect(coverFill.props()).toMatchObject({ alt: 'The Long Orbit', loading: 'eager' })

    const backdrops = backgroundImageUrls(view)
    expect(backdrops.length).toBeGreaterThan(0)
    expect(new Set(backdrops)).toEqual(new Set([src]))
    expect(view.findComponent(BookCoverPlaceholder).exists()).toBe(false)
  })

  it('shows the placeholder when the book has no cover', async () => {
    detail.value = bookDetail({
      coverSource: null,
      coverMedia: [],
      covers: { ebook: null, audio: null },
      coverVersion: 'legacy:2026-09-01T00:00:00.000Z',
    })
    coverSrc.value = null
    const view = await mountView()

    expect(view.findComponent(CoverFill).exists()).toBe(false)
    expect(view.find('img').exists()).toBe(false)
    expect(backgroundImageUrls(view)).toEqual([])

    const placeholder = view.findComponent(BookCoverPlaceholder)
    expect(placeholder.exists()).toBe(true)
    expect(placeholder.props()).toMatchObject({ title: 'The Long Orbit', authorLine: 'Ada Vance', isAudio: true })
  })

  it('shows a queue failure even when playback is idle', async () => {
    error.value = 'Failed to load audio file'
    const view = await mountView()

    expect(view.text()).toContain('Failed to load audio file')
    expect(view.text()).toContain('reader.audiobook.loadError')
    expect(view.text()).toContain('common.retry')
  })
})
