<script setup lang="ts">
import { HardDrive, Headphones } from '@lucide/vue'
import { useI18n } from 'vue-i18n'

import { formatBytes } from '@/lib/formatting'
import { useDownloadedAudiobooksWidget } from '../../composables/useDownloadedAudiobooksWidget'

const emit = defineEmits<{ scrollToShelf: [] }>()

const { data, loading, error } = useDownloadedAudiobooksWidget()
const { t } = useI18n()

function handleActivate() {
  emit('scrollToShelf')
}
</script>

<template>
  <button
    type="button"
    data-testid="downloaded-audiobooks-widget"
    class="flex h-full w-full min-h-0 flex-col overflow-hidden p-3 text-left transition-colors hover:bg-sky-500/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    :aria-label="t('dashboard.widgets.downloadedAudiobooks.scrollAria', { count: data.count })"
    @click="handleActivate"
  >
    <div class="mb-1.5 flex min-w-0 items-center gap-2 self-stretch">
      <Headphones :size="16" class="shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
      <span class="min-w-0 truncate text-[15px] font-semibold text-foreground">{{ t('dashboard.widgets.downloadedAudiobooks.title') }}</span>
    </div>

    <div v-if="loading" class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2">
      <div class="size-10 animate-pulse rounded-full bg-muted" />
      <div class="h-3 w-20 animate-pulse rounded-xs bg-muted" />
    </div>

    <div v-else-if="error" class="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">
      {{ t('dashboard.common.failedToLoad') }}
    </div>

    <div v-else class="flex min-h-0 flex-1 flex-col items-center justify-center gap-1">
      <div class="flex flex-col items-center gap-0.5">
        <div class="flex size-10 items-center justify-center rounded-full border border-sky-500/35 bg-sky-500/10">
          <HardDrive :size="18" class="text-sky-600 dark:text-sky-400" aria-hidden="true" />
        </div>
        <span class="text-2xl font-bold tabular-nums leading-tight text-foreground">{{ data.count }}</span>
        <span class="px-0.5 text-center text-[11px] leading-snug text-muted-foreground">{{
          t('dashboard.widgets.downloadedAudiobooks.label', { count: data.count })
        }}</span>
      </div>
      <div class="flex flex-col items-center gap-0.5 px-0.5">
        <p class="text-center text-[11px] leading-snug text-muted-foreground">
          {{ t('dashboard.widgets.downloadedAudiobooks.storageUsed', { size: formatBytes(data.bytesUsed) }) }}
        </p>
        <p class="text-center text-[11px] leading-snug text-muted-foreground">
          {{ t('dashboard.widgets.downloadedAudiobooks.hint') }}
        </p>
      </div>
    </div>
  </button>
</template>
