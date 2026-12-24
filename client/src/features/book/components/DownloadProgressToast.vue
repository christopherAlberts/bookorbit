<script setup lang="ts">
import ByteProgressBar from '@/features/book/components/ByteProgressBar.vue'

defineProps<{
  message: string
  loaded: number
  total: number | null
}>()
</script>

<template>
  <div class="flex w-[min(20rem,calc(100vw-2.5rem))] flex-col gap-2 p-1" data-testid="download-progress-toast">
    <p class="text-sm text-foreground">{{ message }}</p>
    <ByteProgressBar :loaded="loaded" :total="total" :label="message" />
  </div>
</template>
