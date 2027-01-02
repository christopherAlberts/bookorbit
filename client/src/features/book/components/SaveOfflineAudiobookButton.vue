<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { HardDriveDownload, Loader2, Trash2, X } from '@lucide/vue'
import { useI18n } from 'vue-i18n'
import type { AudiobookManifest, BookDetail } from '@bookorbit/types'
import { isAudioFormat } from '@bookorbit/types'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import ByteProgressBar from '@/features/book/components/ByteProgressBar.vue'
import { formatBytes } from '@/lib/formatting'
import { toast } from 'vue-sonner'
import { api } from '@/lib/api'
import { OfflineStorageError } from '@/features/reader/audiobook/offline/offline-storage'
import { useOfflineAudiobooks } from '@/features/reader/audiobook/offline/useOfflineAudiobooks'

const props = defineProps<{
  book: BookDetail
}>()

const { t } = useI18n()
const { statusFor, summary, save, cancel, remove, refresh } = useOfflineAudiobooks()

const busy = ref(false)
const record = computed(() => statusFor(props.book.id))
const isAudioBook = computed(() => props.book.files.some((file) => file.format && isAudioFormat(file.format)))

watch(
  () => props.book.id,
  () => {
    void refresh()
  },
  { immediate: true },
)

const progressPercent = computed(() => Math.max(0, Math.min(100, record.value?.progress ?? 0)))
const bytesDownloaded = computed(() => Math.max(0, record.value?.bytesDownloaded ?? 0))
const bytesTotal = computed(() => {
  const total = record.value?.bytesTotal ?? 0
  return total > 0 ? total : null
})
const sizeLabel = computed(() => {
  const bytes = record.value?.bytesDownloaded ?? record.value?.bytesTotal
  if (bytes == null || bytes <= 0) return null
  return formatBytes(bytes)
})
const downloadPhase = computed(() => record.value?.downloadPhase ?? null)
const isPausedOrWaiting = computed(() => downloadPhase.value === 'paused' || downloadPhase.value === 'waiting')
const isActivelySaving = computed(() => {
  const status = record.value?.status
  if (status !== 'downloading' && status !== 'pending') return false
  return !isPausedOrWaiting.value
})
const savingLabel = computed(() => {
  if (downloadPhase.value === 'paused') return t('book.offline.downloads.phasePaused')
  if (downloadPhase.value === 'waiting') return t('book.offline.downloads.phaseWaiting')
  if (downloadPhase.value === 'queued') return t('book.offline.downloads.phaseQueued')
  const percent = progressPercent.value
  const downloaded = bytesDownloaded.value
  const total = bytesTotal.value
  if (total != null && total > 0 && downloaded > 0) {
    return t('book.offline.savingBytes', {
      percent,
      transferred: formatBytes(downloaded),
      total: formatBytes(total),
    })
  }
  if (downloaded > 0 && total == null) {
    return t('book.offline.savingBytesIndeterminate', { transferred: formatBytes(downloaded) })
  }
  return t('book.offline.savingPercent', { percent })
})

async function handleSave() {
  if (busy.value) return
  busy.value = true
  try {
    const res = await api(`/api/v1/audiobooks/${props.book.id}/manifest`)
    if (!res.ok) throw new Error(`Failed to load audiobook manifest (${res.status})`)
    const manifest = (await res.json()) as AudiobookManifest
    await save(props.book, manifest)
    toast.success(t('book.offline.saved'))
  } catch (error) {
    if (error instanceof OfflineStorageError && error.code === 'cancelled') {
      toast.message(t('book.offline.cancelled'))
    } else if (error instanceof OfflineStorageError && error.code === 'quota') {
      toast.error(t('book.offline.quotaError'))
    } else if (error instanceof OfflineStorageError && (error.code === 'interrupted' || error.code === 'network')) {
      toast.error(t('book.offline.downloadInterrupted'))
    } else {
      toast.error(error instanceof Error ? error.message : t('book.offline.saveFailed'))
    }
  } finally {
    busy.value = false
  }
}

async function handleCancel() {
  if (busy.value) return
  busy.value = true
  try {
    await cancel(props.book.id)
    toast.message(t('book.offline.cancelled'))
  } finally {
    busy.value = false
  }
}

async function handleRemove() {
  if (busy.value) return
  busy.value = true
  try {
    await remove(props.book.id)
    toast.success(t('book.offline.removed'))
  } catch {
    toast.error(t('book.offline.removeFailed'))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div v-if="isAudioBook" class="flex w-full flex-col gap-1.5" data-testid="save-offline-audiobook">
    <div v-if="record?.status === 'ready'" class="flex gap-2">
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            type="button"
            class="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md border border-sky-500/40 bg-sky-500/10 text-sm text-sky-700 transition-colors hover:bg-sky-500/15 dark:text-sky-300"
            :aria-label="t('book.offline.savedOnDevice')"
            disabled
          >
            <HardDriveDownload class="size-3.5" aria-hidden="true" />
            <span class="truncate">{{ t('book.offline.savedOnDevice') }}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent>{{ sizeLabel ? t('book.offline.sizeOnDevice', { size: sizeLabel }) : t('book.offline.savedOnDevice') }}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            type="button"
            class="flex h-9 w-10 shrink-0 items-center justify-center rounded-md border border-input bg-background text-sm hover:bg-muted disabled:opacity-50"
            :disabled="busy"
            :aria-label="t('book.offline.remove')"
            @click="handleRemove"
          >
            <Loader2 v-if="busy" class="size-3.5 animate-spin" aria-hidden="true" />
            <Trash2 v-else class="size-3.5" aria-hidden="true" />
          </button>
        </TooltipTrigger>
        <TooltipContent>{{ t('book.offline.remove') }}</TooltipContent>
      </Tooltip>
    </div>

    <div v-else-if="record?.status === 'downloading' || record?.status === 'pending'" class="flex flex-col gap-1.5">
      <div class="flex gap-2">
        <button
          v-if="isPausedOrWaiting"
          type="button"
          class="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md border border-input bg-background text-sm hover:bg-muted transition-colors disabled:opacity-50"
          :disabled="busy"
          :aria-label="t('book.offline.retry')"
          @click="handleSave"
        >
          <HardDriveDownload class="size-3.5" aria-hidden="true" />
          <span class="truncate">{{ savingLabel }}</span>
        </button>
        <button
          v-else
          type="button"
          class="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-md border border-input bg-background text-sm"
          disabled
        >
          <Loader2 v-if="isActivelySaving" class="size-3.5 animate-spin" aria-hidden="true" />
          <HardDriveDownload v-else class="size-3.5" aria-hidden="true" />
          <span class="truncate">{{ savingLabel }}</span>
        </button>
        <button
          type="button"
          class="flex h-9 w-10 shrink-0 items-center justify-center rounded-md border border-input bg-background text-sm hover:bg-muted disabled:opacity-50"
          :disabled="busy"
          :aria-label="t('book.offline.cancel')"
          @click="handleCancel"
        >
          <X class="size-3.5" aria-hidden="true" />
        </button>
      </div>
      <ByteProgressBar :loaded="bytesDownloaded" :total="bytesTotal" :label="savingLabel" data-testid="save-offline-progress" />
    </div>

    <div v-else class="flex flex-col gap-1">
      <Tooltip>
        <TooltipTrigger as-child>
          <button
            type="button"
            class="flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-input bg-background text-sm hover:bg-muted transition-colors disabled:opacity-50"
            :disabled="busy"
            :aria-label="t('book.offline.save')"
            @click="handleSave"
          >
            <Loader2 v-if="busy" class="size-3.5 animate-spin" aria-hidden="true" />
            <HardDriveDownload v-else class="size-3.5" aria-hidden="true" />
            <span>{{ record?.status === 'error' ? t('book.offline.retry') : t('book.offline.save') }}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent>{{ t('book.offline.saveHint') }}</TooltipContent>
      </Tooltip>
      <p v-if="record?.status === 'error'" class="text-[11px] text-destructive">{{ record.errorMessage || t('book.offline.saveFailed') }}</p>
    </div>

    <p v-if="summary.bytesUsed > 0" class="text-[11px] text-muted-foreground">
      {{ t('book.offline.deviceStorageUsed', { size: formatBytes(summary.bytesUsed) }) }}
    </p>
  </div>
</template>
