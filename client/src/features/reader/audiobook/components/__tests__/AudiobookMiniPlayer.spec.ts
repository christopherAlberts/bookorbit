import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import AudiobookMiniPlayer from '../AudiobookMiniPlayer.vue'

const push = vi.fn<(to: unknown) => Promise<void>>()
const togglePlay = vi.fn<() => void>()
const skipBack = vi.fn<() => void>()
const skipForward = vi.fn<() => void>()
const dismiss = vi.fn<() => void>()

const state = {
  isActive: ref(false),
  isPlaying: ref(false),
  fullPlayerOpen: ref(false),
  loading: ref(false),
  error: ref<string | null>(null),
  bookId: ref<number | null>(7),
  fileId: ref<number | null>(71),
  fileFormat: ref<string | null>('m4b'),
  title: ref('The Long Orbit'),
  coverSrc: ref<string | null>(null),
  currentChapterTitle: ref<string | null>('Launch'),
  absolutePositionSeconds: ref(125),
  skipBackSeconds: ref(15),
  skipForwardSeconds: ref(30),
  playbackSource: ref<'offline' | 'streaming'>('streaming'),
  togglePlay,
  skipBack,
  skipForward,
  dismiss,
}

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/features/tts/composables/useTtsMiniPlayerUi', () => ({
  useTtsMiniPlayerUi: () => ({ isReaderFooterVisible: ref(false) }),
}))
vi.mock('../../composables/useAudiobookPlayer', () => ({
  useAudiobookPlayer: () => state,
}))

enableAutoUnmount(afterEach)

describe('AudiobookMiniPlayer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.isActive.value = false
    state.isPlaying.value = false
    state.fullPlayerOpen.value = false
    state.loading.value = false
    state.error.value = null
    state.bookId.value = 7
    state.fileId.value = 71
    state.fileFormat.value = 'm4b'
  })

  it('stays hidden while the full audiobook reader is open', async () => {
    state.isActive.value = true
    state.fullPlayerOpen.value = true
    const wrapper = mount(AudiobookMiniPlayer)
    await flushPromises()
    expect(wrapper.find('.audiobook-mini-player').exists()).toBe(false)
  })

  it('shows while browsing and supports play, skip, dismiss, and navigate-back with format', async () => {
    state.isActive.value = true
    state.fullPlayerOpen.value = false
    state.isPlaying.value = true
    state.fileFormat.value = 'mp3'
    const wrapper = mount(AudiobookMiniPlayer)
    await flushPromises()

    expect(wrapper.find('.audiobook-mini-player').exists()).toBe(true)
    expect(wrapper.text()).toContain('The Long Orbit')
    expect(wrapper.text()).toContain('Launch')
    expect(wrapper.text()).toContain('2:05')

    await wrapper.get('button[aria-label="reader.audiobook.pause"]').trigger('click')
    expect(togglePlay).toHaveBeenCalledOnce()

    await wrapper.get('button[aria-label="reader.audiobook.skipBack"]').trigger('click')
    expect(skipBack).toHaveBeenCalledOnce()

    await wrapper.get('button[aria-label="reader.audiobook.skipForward"]').trigger('click')
    expect(skipForward).toHaveBeenCalledOnce()

    await wrapper.get('button[aria-label="reader.audiobook.dismissPlayer"]').trigger('click')
    expect(dismiss).toHaveBeenCalledOnce()

    await wrapper.get('button[aria-label="reader.audiobook.openFullPlayer"]').trigger('click')
    expect(push).toHaveBeenCalledWith({
      name: 'reader',
      params: { bookId: '7', fileId: '71' },
      query: { format: 'mp3' },
    })
  })

  it('falls back to m4b format when fileFormat is unset', async () => {
    state.isActive.value = true
    state.fileFormat.value = null
    const wrapper = mount(AudiobookMiniPlayer)
    await flushPromises()

    await wrapper.get('button[aria-label="reader.audiobook.openFullPlayer"]').trigger('click')
    expect(push).toHaveBeenCalledWith({
      name: 'reader',
      params: { bookId: '7', fileId: '71' },
      query: { format: 'm4b' },
    })
  })

  it('navigates with audio format so paired ebook+audiobook titles do not open as EPUB', async () => {
    state.isActive.value = true
    // Book id/file id alone are not enough: ReaderView defaults ?format= to epub and shows
    // "Failed to open EPUB" for audiobook files when format is omitted.
    state.fileFormat.value = 'm4b'
    const wrapper = mount(AudiobookMiniPlayer)
    await flushPromises()

    await wrapper.get('button[aria-label="reader.audiobook.openFullPlayer"]').trigger('click')
    expect(push).toHaveBeenCalledWith({
      name: 'reader',
      params: { bookId: '7', fileId: '71' },
      query: { format: 'm4b' },
    })
    expect(push.mock.calls[0]![0]).not.toMatchObject({ query: { format: 'epub' } })
  })

  it('stops click propagation on control buttons so they do not open the full player', async () => {
    state.isActive.value = true
    const wrapper = mount(AudiobookMiniPlayer)
    await flushPromises()

    const skipBtn = wrapper.get('button[aria-label="reader.audiobook.skipBack"]')
    const playBtn = wrapper.get('button[aria-label="reader.audiobook.play"]')
    const dismissBtn = wrapper.get('button[aria-label="reader.audiobook.dismissPlayer"]')

    await skipBtn.trigger('click')
    await playBtn.trigger('click')
    await dismissBtn.trigger('click')

    expect(skipBack).toHaveBeenCalledOnce()
    expect(togglePlay).toHaveBeenCalledOnce()
    expect(dismiss).toHaveBeenCalledOnce()
    expect(push).not.toHaveBeenCalled()
  })
})
