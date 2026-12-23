<script setup lang="ts">
import { HardDriveDownload, Loader2, TriangleAlert } from '@lucide/vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { OfflineAudiobookStatus } from '@bookorbit/types'

const props = withDefaults(
  defineProps<{
    status: OfflineAudiobookStatus
    /** Absolute corner classes when the default would clash with other chrome. */
    positionClass?: string
  }>(),
  { positionClass: 'top-1.5 right-1.5' },
)

const { t } = useI18n()

const label = computed(() => {
  if (props.status === 'ready') return t('book.card.offlineReady')
  if (props.status === 'downloading' || props.status === 'pending') return t('book.card.offlineDownloading')
  if (props.status === 'error') return t('book.card.offlineError')
  return t('book.card.offlineCancelled')
})
</script>

<template>
  <Tooltip>
    <TooltipTrigger as-child>
      <span
        data-testid="offline-audiobook-badge"
        role="img"
        :aria-label="label"
        class="pointer-events-auto absolute z-10 inline-flex items-center justify-center rounded-full bg-black/60 p-1"
        :class="positionClass"
      >
        <Loader2 v-if="status === 'downloading' || status === 'pending'" :size="12" class="animate-spin text-sky-300" aria-hidden="true" />
        <TriangleAlert v-else-if="status === 'error'" :size="12" class="text-amber-300" aria-hidden="true" />
        <HardDriveDownload v-else-if="status === 'ready'" :size="12" class="text-sky-300" aria-hidden="true" />
      </span>
    </TooltipTrigger>
    <TooltipContent side="top">{{ label }}</TooltipContent>
  </Tooltip>
</template>
