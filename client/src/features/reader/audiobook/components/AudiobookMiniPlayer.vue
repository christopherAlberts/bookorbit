<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { Headphones, Pause, Play, SkipBack, SkipForward, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import CoverFill from '@/features/book/components/CoverFill.vue'
import { useTtsMiniPlayerUi } from '@/features/tts/composables/useTtsMiniPlayerUi'
import { useAudiobookPlayer } from '../composables/useAudiobookPlayer'

const { t } = useI18n()
const router = useRouter()
const {
  isActive,
  isPlaying,
  fullPlayerOpen,
  loading,
  error,
  bookId,
  fileId,
  fileFormat,
  title,
  coverSrc,
  currentChapterTitle,
  absolutePositionSeconds,
  skipBackSeconds,
  skipForwardSeconds,
  playbackSource,
  togglePlay,
  skipBack,
  skipForward,
  dismiss,
} = useAudiobookPlayer()
const { isReaderFooterVisible } = useTtsMiniPlayerUi()

const miniPlayerRootRef = ref<HTMLElement | null>(null)
const TOAST_CLEARANCE_CSS_VAR = '--audiobook-mini-player-clearance'
const MIN_TOAST_BOTTOM_GAP_PX = 12
let resizeObserver: ResizeObserver | null = null

const isVisible = computed(
  () => isActive.value && !fullPlayerOpen.value && !loading.value && !error.value && bookId.value != null && fileId.value != null,
)

const containerPositionClass = computed(() =>
  isReaderFooterVisible.value ? 'bottom-[calc(1rem+2.5rem)] sm:bottom-[calc(1rem+2.75rem)]' : 'bottom-4',
)

const sourceLabel = computed(() =>
  playbackSource.value === 'offline' ? t('reader.audiobook.playbackSource.offlineShort') : t('reader.audiobook.playbackSource.streamingShort'),
)

const metaLine = computed(() => {
  const time = formatTime(absolutePositionSeconds.value)
  const source = sourceLabel.value
  if (currentChapterTitle.value) return `${currentChapterTitle.value} · ${time} · ${source}`
  return `${time} · ${source}`
})

const skipBackLabel = computed(() => t('reader.audiobook.skipBack'))
const skipForwardLabel = computed(() => t('reader.audiobook.skipForward'))
const skipBackTitle = computed(() => `${skipBackSeconds.value}s`)
const skipForwardTitle = computed(() => `${skipForwardSeconds.value}s`)

function formatTime(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

function openFullPlayer() {
  if (bookId.value == null || fileId.value == null) return
  // ReaderView routes specialized readers via ?format=; without it the epub reader mounts and errors.
  const format = fileFormat.value || 'm4b'
  void router.push({
    name: 'reader',
    params: { bookId: String(bookId.value), fileId: String(fileId.value) },
    query: { format },
  })
}

function handleTogglePlay() {
  togglePlay()
}

function handleSkipBack() {
  skipBack()
}

function handleSkipForward() {
  skipForward()
}

function handleDismiss() {
  dismiss()
}

function setToasterClearance(px: number) {
  if (typeof document === 'undefined') return
  const clamped = Number.isFinite(px) ? Math.max(0, Math.ceil(px)) : 0
  document.documentElement.style.setProperty(TOAST_CLEARANCE_CSS_VAR, `${clamped}px`)
}

function updateToasterClearance() {
  if (typeof window === 'undefined') return
  const root = miniPlayerRootRef.value
  if (!root || !isVisible.value) {
    setToasterClearance(0)
    return
  }
  const rect = root.getBoundingClientRect()
  if (rect.height <= 0 || rect.width <= 0) {
    setToasterClearance(0)
    return
  }
  setToasterClearance(window.innerHeight - rect.top + MIN_TOAST_BOTTOM_GAP_PX)
}

function attachResizeObserver() {
  if (typeof window === 'undefined' || typeof ResizeObserver === 'undefined') return
  resizeObserver?.disconnect()
  resizeObserver = null
  if (!miniPlayerRootRef.value) return
  resizeObserver = new ResizeObserver(() => {
    updateToasterClearance()
  })
  resizeObserver.observe(miniPlayerRootRef.value)
}

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('resize', updateToasterClearance)
  }
  watch(
    () => miniPlayerRootRef.value,
    () => {
      attachResizeObserver()
      void nextTick(() => {
        updateToasterClearance()
      })
    },
    { immediate: true },
  )
  watch(
    () => [isVisible.value, isReaderFooterVisible.value] as const,
    () => {
      void nextTick(() => {
        updateToasterClearance()
      })
    },
    { immediate: true },
  )
})

onUnmounted(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', updateToasterClearance)
  }
  setToasterClearance(0)
})
</script>

<template>
  <Transition name="slide-up">
    <div
      v-if="isVisible"
      ref="miniPlayerRootRef"
      class="audiobook-mini-player fixed z-50 left-1/2 -translate-x-1/2 w-[min(480px,calc(100vw-16px))] transition-[bottom] duration-300 pb-[env(safe-area-inset-bottom,0px)]"
      :class="containerPositionClass"
    >
      <div class="bg-card border border-border rounded-xl shadow-2xl overflow-hidden">
        <div class="flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-2.5">
          <button
            type="button"
            class="flex-shrink-0 w-8 h-10 rounded-xs bg-muted overflow-hidden flex items-center justify-center"
            :aria-label="t('reader.audiobook.openFullPlayer')"
            @click="openFullPlayer"
          >
            <CoverFill v-if="coverSrc" :src="coverSrc" />
            <Headphones v-else class="w-4 h-4 text-muted-foreground" />
          </button>

          <button type="button" class="flex-1 min-w-0 text-left" :aria-label="t('reader.audiobook.openFullPlayer')" @click="openFullPlayer">
            <div class="text-sm font-medium truncate text-foreground">{{ title || t('reader.audiobook.untitled') }}</div>
            <div class="text-xs text-muted-foreground truncate tabular-nums">{{ metaLine }}</div>
          </button>

          <div class="flex items-center gap-0.5 sm:gap-1 flex-shrink-0">
            <button
              type="button"
              class="p-1.5 rounded-md hover:bg-accent text-muted-foreground"
              :aria-label="skipBackLabel"
              :title="skipBackTitle"
              @click.stop="handleSkipBack"
            >
              <SkipBack class="w-4 h-4" />
            </button>
            <button
              type="button"
              class="p-2 rounded-full bg-primary text-primary-foreground hover:bg-primary/90"
              :aria-label="isPlaying ? t('reader.audiobook.pause') : t('reader.audiobook.play')"
              @click.stop="handleTogglePlay"
            >
              <Pause v-if="isPlaying" class="w-4 h-4" />
              <Play v-else class="w-4 h-4" />
            </button>
            <button
              type="button"
              class="p-1.5 rounded-md hover:bg-accent text-muted-foreground"
              :aria-label="skipForwardLabel"
              :title="skipForwardTitle"
              @click.stop="handleSkipForward"
            >
              <SkipForward class="w-4 h-4" />
            </button>
            <button
              type="button"
              class="p-1.5 rounded-md hover:bg-accent text-muted-foreground"
              :aria-label="t('reader.audiobook.dismissPlayer')"
              @click.stop="handleDismiss"
            >
              <X class="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.slide-up-enter-active,
.slide-up-leave-active {
  transition:
    opacity 0.3s ease,
    translate 0.3s ease;
}
.slide-up-enter-from,
.slide-up-leave-to {
  translate: 0 100%;
  opacity: 0;
}
</style>
