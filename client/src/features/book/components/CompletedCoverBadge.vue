<script setup lang="ts">
import { Check } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

withDefaults(
  defineProps<{
    /** Absolute corner classes when the default top-left would clash with other chrome. */
    positionClass?: string
  }>(),
  { positionClass: 'top-1.5 left-1.5' },
)

const { t } = useI18n()
</script>

<template>
  <Tooltip>
    <TooltipTrigger as-child>
      <span
        data-testid="completed-cover-badge"
        role="img"
        :aria-label="t('book.card.completed')"
        class="pointer-events-auto absolute z-10 inline-flex items-center justify-center rounded-full bg-black/60 p-1"
        :class="positionClass"
      >
        <Check :size="12" class="text-emerald-400" aria-hidden="true" />
      </span>
    </TooltipTrigger>
    <TooltipContent side="top">{{ t('book.card.completed') }}</TooltipContent>
  </Tooltip>
</template>
