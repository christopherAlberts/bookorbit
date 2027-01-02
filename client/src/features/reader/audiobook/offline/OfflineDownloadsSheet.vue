<script setup lang="ts">
import { watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { HardDrive, Loader2, RotateCcw, Trash2, X } from '@lucide/vue'
import type { OfflineAudiobookRecord, OfflineDownloadPhase } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import ByteProgressBar from '@/features/book/components/ByteProgressBar.vue'
import { useCoverVersions } from '@/features/book/composables/useCoverVersions'
import { formatBytes } from '@/lib/formatting'
import { OfflineStorageError } from './offline-storage'
import { useOfflineAudiobooks } from './useOfflineAudiobooks'
import { useOfflineDownloadsUi } from './useOfflineDownloadsUi'
import { toast } from 'vue-sonner'

const { t } = useI18n()
const router = useRouter()
const { coverUrl } = useCoverVersions()
const { sheetOpen, setDownloadsOpen } = useOfflineDownloadsUi()
const { inProgressDownloads, savedOfflineBooks, loading, refresh, cancel, remove, retry } = useOfflineAudiobooks()

watch(sheetOpen, (open) => {
  if (open) void refresh()
})

function phaseLabel(phase: OfflineDownloadPhase | null | undefined, status: OfflineAudiobookRecord['status']): string {
  const resolved = phase ?? (status === 'error' ? 'failed' : status === 'downloading' ? 'downloading' : null)
  switch (resolved) {
    case 'queued':
      return t('book.offline.downloads.phaseQueued')
    case 'paused':
      return t('book.offline.downloads.phasePaused')
    case 'waiting':
      return t('book.offline.downloads.phaseWaiting')
    case 'failed':
      return t('book.offline.downloads.phaseFailed')
    case 'downloading':
      return t('book.offline.downloads.phaseDownloading')
    default:
      return status === 'ready' ? t('book.offline.savedOnDevice') : t('book.offline.downloads.phaseDownloading')
  }
}

function progressLabel(record: OfflineAudiobookRecord): string {
  const percent = Math.max(0, Math.min(100, record.progress ?? 0))
  const downloaded = Math.max(0, record.bytesDownloaded ?? 0)
  const total = record.bytesTotal > 0 ? record.bytesTotal : null
  if (total != null && downloaded > 0) {
    return t('book.offline.savingBytes', {
      percent,
      transferred: formatBytes(downloaded),
      total: formatBytes(total),
    })
  }
  if (downloaded > 0) {
    return t('book.offline.savingBytesIndeterminate', { transferred: formatBytes(downloaded) })
  }
  return t('book.offline.savingPercent', { percent })
}

function coverSrc(record: OfflineAudiobookRecord): string | null {
  if (!record.hasCover) return null
  return coverUrl(record.bookId, 'thumbnail', record.coverVersion)
}

async function handleCancel(bookId: number) {
  try {
    await cancel(bookId)
    toast.message(t('book.offline.cancelled'))
  } catch {
    toast.error(t('book.offline.saveFailed'))
  }
}

async function handleRemove(bookId: number) {
  try {
    await remove(bookId)
    toast.success(t('book.offline.removed'))
  } catch {
    toast.error(t('book.offline.removeFailed'))
  }
}

async function handleRetry(bookId: number) {
  try {
    await retry(bookId)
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
  }
}

function openBook(bookId: number) {
  setDownloadsOpen(false)
  void router.push({ name: 'book-detail', params: { id: String(bookId) } })
}

function handleOpenChange(open: boolean) {
  setDownloadsOpen(open)
}

function handleCancelClick(event: Event) {
  const bookId = Number((event.currentTarget as HTMLElement).dataset.bookId)
  if (!Number.isFinite(bookId)) return
  void handleCancel(bookId)
}

function handleRetryClick(event: Event) {
  const bookId = Number((event.currentTarget as HTMLElement).dataset.bookId)
  if (!Number.isFinite(bookId)) return
  void handleRetry(bookId)
}

function handleRemoveClick(event: Event) {
  const bookId = Number((event.currentTarget as HTMLElement).dataset.bookId)
  if (!Number.isFinite(bookId)) return
  void handleRemove(bookId)
}

function handleOpenBookClick(event: Event) {
  const bookId = Number((event.currentTarget as HTMLElement).dataset.bookId)
  if (!Number.isFinite(bookId)) return
  openBook(bookId)
}
</script>

<template>
  <Sheet :open="sheetOpen" @update:open="handleOpenChange">
    <SheetContent side="right" class="w-[90vw] sm:max-w-md p-0 flex flex-col gap-0" data-testid="offline-downloads-sheet">
      <SheetHeader class="flex flex-row items-center justify-between border-b px-4 py-3 h-14 shrink-0 space-y-0">
        <div>
          <SheetTitle class="text-sm font-semibold text-foreground">{{ t('book.offline.downloads.title') }}</SheetTitle>
          <SheetDescription class="sr-only">{{ t('book.offline.downloads.description') }}</SheetDescription>
        </div>
      </SheetHeader>

      <div class="flex-1 overflow-y-auto min-h-0">
        <div v-if="loading && inProgressDownloads.length === 0 && savedOfflineBooks.length === 0" class="flex justify-center py-16">
          <Loader2 class="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
        </div>

        <div
          v-else-if="inProgressDownloads.length === 0 && savedOfflineBooks.length === 0"
          class="flex flex-col items-center justify-center px-6 py-20 text-muted-foreground"
        >
          <HardDrive :size="32" class="mb-4 opacity-20" aria-hidden="true" />
          <p class="text-sm text-center">{{ t('book.offline.downloads.empty') }}</p>
        </div>

        <div v-else class="flex flex-col gap-5 px-3 py-3">
          <section v-if="inProgressDownloads.length > 0" class="flex flex-col gap-2">
            <h3 class="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {{ t('book.offline.downloads.inProgress') }}
            </h3>
            <ul class="flex flex-col gap-2">
              <li
                v-for="record in inProgressDownloads"
                :key="`progress-${record.bookId}`"
                class="rounded-md border border-border/70 bg-background/60 p-2.5"
                data-testid="offline-download-row"
              >
                <div class="flex gap-2.5">
                  <button
                    type="button"
                    class="size-12 shrink-0 overflow-hidden rounded-sm bg-muted"
                    :data-book-id="record.bookId"
                    :aria-label="t('book.offline.downloads.openBook', { title: record.title })"
                    @click="handleOpenBookClick"
                  >
                    <img v-if="coverSrc(record)" :src="coverSrc(record)!" alt="" class="size-full object-cover" loading="lazy" />
                    <HardDrive v-else class="m-auto size-5 text-muted-foreground" aria-hidden="true" />
                  </button>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-start gap-2">
                      <div class="min-w-0 flex-1">
                        <p class="truncate text-sm font-medium text-foreground">{{ record.title }}</p>
                        <p class="truncate text-[11px] text-muted-foreground">
                          {{ phaseLabel(record.downloadPhase, record.status) }}
                          <span v-if="record.authors.length"> · {{ record.authors.join(', ') }}</span>
                        </p>
                      </div>
                      <div class="flex shrink-0 items-center gap-1">
                        <Button
                          v-if="
                            record.downloadPhase === 'failed' ||
                            record.status === 'error' ||
                            record.downloadPhase === 'paused' ||
                            record.downloadPhase === 'waiting'
                          "
                          variant="ghost"
                          size="icon"
                          class="size-8"
                          :data-book-id="record.bookId"
                          :aria-label="t('book.offline.retry')"
                          @click="handleRetryClick"
                        >
                          <RotateCcw :size="14" aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          class="size-8"
                          :data-book-id="record.bookId"
                          :aria-label="t('book.offline.cancel')"
                          @click="handleCancelClick"
                        >
                          <X :size="14" aria-hidden="true" />
                        </Button>
                      </div>
                    </div>
                    <p class="mt-1 text-[11px] tabular-nums text-muted-foreground">{{ progressLabel(record) }}</p>
                    <ByteProgressBar
                      class="mt-1.5"
                      :loaded="record.bytesDownloaded"
                      :total="record.bytesTotal > 0 ? record.bytesTotal : null"
                      :label="progressLabel(record)"
                    />
                    <p v-if="record.errorMessage" class="mt-1 text-[11px] text-destructive">{{ record.errorMessage }}</p>
                  </div>
                </div>
              </li>
            </ul>
          </section>

          <section v-if="savedOfflineBooks.length > 0" class="flex flex-col gap-2">
            <h3 class="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {{ t('book.offline.downloads.saved') }}
            </h3>
            <ul class="flex flex-col gap-2">
              <li
                v-for="record in savedOfflineBooks"
                :key="`saved-${record.bookId}`"
                class="rounded-md border border-border/70 bg-background/60 p-2.5"
                data-testid="offline-saved-row"
              >
                <div class="flex gap-2.5">
                  <button
                    type="button"
                    class="size-12 shrink-0 overflow-hidden rounded-sm bg-muted"
                    :data-book-id="record.bookId"
                    :aria-label="t('book.offline.downloads.openBook', { title: record.title })"
                    @click="handleOpenBookClick"
                  >
                    <img v-if="coverSrc(record)" :src="coverSrc(record)!" alt="" class="size-full object-cover" loading="lazy" />
                    <HardDrive v-else class="m-auto size-5 text-muted-foreground" aria-hidden="true" />
                  </button>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-start gap-2">
                      <div class="min-w-0 flex-1">
                        <p class="truncate text-sm font-medium text-foreground">{{ record.title }}</p>
                        <p class="truncate text-[11px] text-muted-foreground">
                          {{ t('book.offline.sizeOnDevice', { size: formatBytes(record.bytesDownloaded) }) }}
                        </p>
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        class="size-8 shrink-0"
                        :data-book-id="record.bookId"
                        :aria-label="t('book.offline.remove')"
                        @click="handleRemoveClick"
                      >
                        <Trash2 :size="14" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </div>
              </li>
            </ul>
          </section>
        </div>
      </div>
    </SheetContent>
  </Sheet>
</template>
