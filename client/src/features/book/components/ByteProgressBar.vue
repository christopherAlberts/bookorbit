<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  loaded: number
  total: number | null
  /** Optional accessible name for the progressbar. */
  label?: string
}>()

const percent = computed(() => {
  if (props.total == null || props.total <= 0) return null
  return Math.max(0, Math.min(100, Math.round((props.loaded / props.total) * 100)))
})

const determinate = computed(() => percent.value != null)
</script>

<template>
  <div
    class="h-1.5 w-full overflow-hidden rounded-full bg-muted"
    role="progressbar"
    :aria-valuenow="percent ?? undefined"
    aria-valuemin="0"
    :aria-valuemax="determinate ? 100 : undefined"
    :aria-label="label"
    data-testid="byte-progress-bar"
  >
    <div
      v-if="determinate"
      class="h-full rounded-full bg-primary transition-[width] duration-200 motion-reduce:transition-none"
      :style="{ width: `${percent}%` }"
      data-testid="byte-progress-fill"
    />
    <div
      v-else
      class="h-full w-1/3 rounded-full bg-primary/70 animate-[byte-progress-indeterminate_1.4s_ease-in-out_infinite] motion-reduce:animate-pulse motion-reduce:w-full"
      data-testid="byte-progress-indeterminate"
    />
  </div>
</template>

<style scoped>
@keyframes byte-progress-indeterminate {
  0% {
    transform: translateX(-120%);
  }
  100% {
    transform: translateX(320%);
  }
}
</style>
