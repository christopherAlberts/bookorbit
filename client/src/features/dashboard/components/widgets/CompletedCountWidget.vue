<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookCheck, Check } from '@lucide/vue'

import { useCompletedCountWidget } from '../../composables/useCompletedCountWidget'

const emit = defineEmits<{ scrollToShelf: [] }>()

const { data, loading, error } = useCompletedCountWidget()
const { t } = useI18n()

const showHardcoverSplit = computed(() => {
  const summary = data.value
  if (!summary) return false
  return summary.hardcoverState === 'ready' || summary.hardcoverState === 'empty' || summary.hardcoverOnlyCount > 0
})

function handleActivate() {
  emit('scrollToShelf')
}
</script>

<template>
  <button
    type="button"
    data-testid="completed-count-widget"
    class="flex h-full w-full min-h-0 flex-col overflow-hidden p-3 text-left transition-colors hover:bg-emerald-500/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    :aria-label="t('dashboard.widgets.completed.scrollAria', { count: data?.count ?? 0 })"
    @click="handleActivate"
  >
    <div class="mb-1.5 flex min-w-0 items-center gap-2 self-stretch">
      <BookCheck :size="16" class="shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
      <span class="min-w-0 truncate text-[15px] font-semibold text-foreground">{{ t('dashboard.widgets.completed.title') }}</span>
    </div>

    <div v-if="loading" class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2">
      <div class="size-10 animate-pulse rounded-full bg-muted" />
      <div class="h-3 w-20 animate-pulse rounded-xs bg-muted" />
    </div>

    <div v-else-if="error" class="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">
      {{ t('dashboard.common.failedToLoad') }}
    </div>

    <div v-else-if="data" class="flex min-h-0 flex-1 flex-col items-center justify-center gap-1">
      <div class="flex flex-col items-center gap-0.5">
        <div class="flex size-10 items-center justify-center rounded-full border border-emerald-500/35 bg-emerald-500/10">
          <Check :size="18" class="text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        </div>
        <span class="text-2xl font-bold tabular-nums leading-tight text-foreground">{{ data.count }}</span>
        <span class="px-0.5 text-center text-[11px] leading-snug text-muted-foreground">{{
          t('dashboard.widgets.completed.label', { count: data.count })
        }}</span>
      </div>

      <div
        v-if="showHardcoverSplit"
        data-testid="completed-count-breakdown"
        class="flex flex-col items-center gap-0.5 px-0.5 text-center text-[11px] leading-snug text-muted-foreground"
      >
        <p>
          <span>{{ t('dashboard.widgets.completed.localCount', { count: data.localCount }) }}</span>
          <template v-if="data.localListenedCount > 0">
            <span aria-hidden="true"> · </span>
            <span>{{ t('dashboard.widgets.completed.localListened', { count: data.localListenedCount }) }}</span>
          </template>
        </p>
        <p>
          {{ t('dashboard.widgets.completed.hardcoverOnly', { count: data.hardcoverOnlyCount }) }}
        </p>
      </div>
      <p v-else class="px-0.5 text-center text-[11px] leading-snug text-muted-foreground">
        {{ t('dashboard.widgets.completed.hint') }}
      </p>
    </div>
  </button>
</template>
