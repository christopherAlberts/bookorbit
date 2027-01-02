<script setup lang="ts">
import { Download } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useOfflineAudiobooks } from './useOfflineAudiobooks'
import { useOfflineDownloadsUi } from './useOfflineDownloadsUi'

withDefaults(
  defineProps<{
    iconRadiusClass?: string
    /** Compact control for the mobile shell bar. */
    compact?: boolean
  }>(),
  {
    iconRadiusClass: 'rounded-full',
    compact: false,
  },
)

const { t } = useI18n()
const { openDownloads } = useOfflineDownloadsUi()
const { activeDownloadCount } = useOfflineAudiobooks()

function handleOpen() {
  openDownloads()
}
</script>

<template>
  <Tooltip>
    <TooltipTrigger as-child>
      <Button
        variant="ghost"
        size="icon"
        :class="
          compact
            ? 'relative grid size-9 place-items-center rounded-md text-foreground transition-colors hover:bg-(--shell-accent-wash)'
            : [
                'relative size-(--dock-control,2rem) border border-(--shell-accent-line) text-foreground transition-colors duration-150 hover:bg-(--shell-accent-wash)',
                iconRadiusClass,
              ]
        "
        :aria-label="t('book.offline.downloads.title')"
        data-testid="offline-downloads-trigger"
        @click="handleOpen"
      >
        <Download :size="compact ? 17 : 15" aria-hidden="true" />
        <span
          v-if="activeDownloadCount > 0"
          class="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground tabular-nums leading-none"
        >
          {{ activeDownloadCount > 99 ? '99+' : activeDownloadCount }}
        </span>
      </Button>
    </TooltipTrigger>
    <TooltipContent>{{ t('book.offline.downloads.title') }}</TooltipContent>
  </Tooltip>
</template>
