<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Download } from '@lucide/vue'
import { useSidebar } from '@/components/ui/sidebar'
import { useOfflineAudiobooks } from './useOfflineAudiobooks'
import { useOfflineDownloadsUi } from './useOfflineDownloadsUi'

/**
 * Compact floating indicator for phones on pages that hide MobileShellBar (title-row routes).
 * Desktop and pages with the shell bar already expose OfflineDownloadsTrigger.
 */
const { t } = useI18n()
const { isMobile } = useSidebar()
const { openDownloads } = useOfflineDownloadsUi()
const { activeDownloadCount } = useOfflineAudiobooks()

const visible = computed(() => isMobile.value && activeDownloadCount.value > 0)

function handleOpen() {
  openDownloads()
}
</script>

<template>
  <button
    v-if="visible"
    type="button"
    class="fixed z-40 bottom-[max(1rem,var(--audiobook-mini-player-clearance,0px),var(--tts-mini-player-clearance,0px))] right-3 flex h-10 items-center gap-2 rounded-md border border-(--shell-border) bg-(--shell-surface) px-3 text-sm text-foreground shadow-(--shell-shadow) shell-backdrop"
    :aria-label="t('book.offline.downloads.title')"
    data-testid="offline-downloads-mobile-indicator"
    @click="handleOpen"
  >
    <Download :size="16" aria-hidden="true" />
    <span class="tabular-nums">{{ activeDownloadCount > 99 ? '99+' : activeDownloadCount }}</span>
  </button>
</template>
