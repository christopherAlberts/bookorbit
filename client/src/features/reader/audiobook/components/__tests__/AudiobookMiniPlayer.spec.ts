import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { ref } from 'vue'
import AudiobookMiniPlayer from '../AudiobookMiniPlayer.vue'

const push = vi.fn<(to: unknown) => Promise<void>>()
const togglePlay = vi.fn<() => void>()
const dismiss = vi.fn<() => void>()

const state = {
  isActive: ref(false),
  isPlaying: ref(false),
  fullPlayerOpen: ref(false),
  loading: ref(false),
  error: ref<string | null>(null),
  bookId: ref<number | null>(7),
  fileId: ref<number | null>(71),
  title: ref('The Long Orbit'),
  coverSrc: ref<string | null>(null),
  currentChapterTitle: ref<string | null>('Launch'),
  absolutePositionSeconds: ref(125),
  togglePlay,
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
  })

  it('stays hidden while the full audiobook reader is open', async () => {
    state.isActive.value = true
    state.fullPlayerOpen.value = true
    const wrapper = mount(AudiobookMiniPlayer)
    await flushPromises()
    expect(wrapper.find('.audiobook-mini-player').exists()).toBe(false)
  })

  it('shows while browsing and supports play, dismiss, and navigate-back', async () => {
    state.isActive.value = true
    state.fullPlayerOpen.value = false
    state.isPlaying.value = true
    const wrapper = mount(AudiobookMiniPlayer)
    await flushPromises()

    expect(wrapper.find('.audiobook-mini-player').exists()).toBe(true)
    expect(wrapper.text()).toContain('The Long Orbit')
    expect(wrapper.text()).toContain('Launch')
    expect(wrapper.text()).toContain('2:05')

    await wrapper.get('button[aria-label="reader.audiobook.pause"]').trigger('click')
    expect(togglePlay).toHaveBeenCalledOnce()

    await wrapper.get('button[aria-label="reader.audiobook.dismissPlayer"]').trigger('click')
    expect(dismiss).toHaveBeenCalledOnce()

    await wrapper.get('button[aria-label="reader.audiobook.openFullPlayer"]').trigger('click')
    expect(push).toHaveBeenCalledWith({ name: 'reader', params: { bookId: '7', fileId: '71' } })
  })
})
