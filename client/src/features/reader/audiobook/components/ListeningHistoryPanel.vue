<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CircleDot, History, MapPin, Pause, Play, SkipBack, X } from '@lucide/vue'
import type { AudiobookListeningHistoryEntry, AudiobookListeningHistoryEventType } from '@bookorbit/types'

const props = defineProps<{
  entries: AudiobookListeningHistoryEntry[]
  loading?: boolean
}>()

const emit = defineEmits<{
  close: []
  select: [entry: AudiobookListeningHistoryEntry]
}>()

const { t, locale } = useI18n()

type HistoryGroup = {
  key: string
  label: string
  entries: AudiobookListeningHistoryEntry[]
}

const EVENT_META: Record<AudiobookListeningHistoryEventType, { icon: typeof Play; badgeClass: string; railClass: string; labelKey: string }> = {
  started: {
    icon: Play,
    badgeClass: 'bg-emerald-400/15 text-emerald-300 ring-emerald-400/25',
    railClass: 'bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.45)]',
    labelKey: 'reader.audiobook.historyEventStarted',
  },
  paused: {
    icon: Pause,
    badgeClass: 'bg-amber-400/15 text-amber-300 ring-amber-400/25',
    railClass: 'bg-amber-400 shadow-[0_0_12px_rgba(251,191,36,0.4)]',
    labelKey: 'reader.audiobook.historyEventPaused',
  },
  before_seek: {
    icon: SkipBack,
    badgeClass: 'bg-sky-400/15 text-sky-300 ring-sky-400/25',
    railClass: 'bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.45)]',
    labelKey: 'reader.audiobook.historyEventBeforeSeek',
  },
  checkpoint: {
    icon: CircleDot,
    badgeClass: 'bg-violet-400/15 text-violet-300 ring-violet-400/25',
    railClass: 'bg-violet-400 shadow-[0_0_12px_rgba(167,139,250,0.4)]',
    labelKey: 'reader.audiobook.historyEventCheckpoint',
  },
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

function formatGroupLabel(dayStart: number, now: Date): string {
  const today = startOfLocalDay(now)
  const yesterday = today - 86_400_000
  if (dayStart === today) return t('reader.audiobook.historyToday')
  if (dayStart === yesterday) return t('reader.audiobook.historyYesterday')
  return new Intl.DateTimeFormat(locale.value, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(dayStart))
}

function formatLocalTime(iso: string): string {
  return new Intl.DateTimeFormat(locale.value, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso))
}

function formatBookTime(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  return `${m}:${String(s).padStart(2, '0')}`
}

function formatPercent(value: number): string {
  return `${Math.round(Math.max(0, Math.min(100, value)))}%`
}

function progressRingOffset(percentage: number): number {
  const clamped = Math.max(0, Math.min(100, percentage))
  return 88 - (88 * clamped) / 100
}

const grouped = computed<HistoryGroup[]>(() => {
  const now = new Date()
  const buckets = new Map<number, AudiobookListeningHistoryEntry[]>()
  for (const entry of props.entries) {
    const day = startOfLocalDay(new Date(entry.createdAt))
    const list = buckets.get(day)
    if (list) list.push(entry)
    else buckets.set(day, [entry])
  }
  return [...buckets.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([day, dayEntries]) => ({
      key: String(day),
      label: formatGroupLabel(day, now),
      entries: dayEntries,
    }))
})

function eventMeta(eventType: AudiobookListeningHistoryEventType) {
  return EVENT_META[eventType] ?? EVENT_META.checkpoint
}

function closePanel() {
  emit('close')
}

function selectEntry(entry: AudiobookListeningHistoryEntry) {
  emit('select', entry)
}
</script>

<template>
  <div
    class="absolute inset-x-0 bottom-0 z-30 mx-auto bg-black/80 backdrop-blur-2xl rounded-t-2xl max-h-[75vh] flex flex-col border-t border-white/10 md:max-w-lg md:mb-6 md:rounded-2xl md:border shadow-2xl"
  >
    <div class="flex items-center justify-between px-5 py-4 shrink-0">
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="w-8 h-8 rounded-full bg-white/10 ring-1 ring-white/10 flex items-center justify-center shrink-0">
          <History class="w-4 h-4 text-white/85" />
        </div>
        <div class="min-w-0">
          <p class="text-sm font-semibold text-white truncate">{{ t('reader.audiobook.listeningHistory') }}</p>
          <p class="text-[11px] text-white/45 truncate">{{ t('reader.audiobook.listeningHistoryHint') }}</p>
        </div>
      </div>
      <button type="button" class="p-1.5 hover:bg-white/10 rounded-full transition-colors" :aria-label="t('common.close')" @click="closePanel">
        <X class="w-4 h-4" />
      </button>
    </div>

    <div class="flex-1 overflow-y-auto px-5 pb-5">
      <div v-if="loading && entries.length === 0" class="py-10 flex flex-col items-center gap-3 text-white/50">
        <div class="w-6 h-6 rounded-full border-2 border-white/30 border-t-white/80 animate-spin" />
        <p class="text-sm">{{ t('reader.audiobook.historyLoading') }}</p>
      </div>

      <div v-else-if="entries.length === 0" class="py-12 px-2 text-center">
        <div class="mx-auto mb-4 w-12 h-12 rounded-2xl bg-white/5 ring-1 ring-white/10 flex items-center justify-center">
          <MapPin class="w-5 h-5 text-white/45" />
        </div>
        <p class="text-sm text-white/70 mb-1.5">{{ t('reader.audiobook.noHistory') }}</p>
        <p class="text-xs text-white/40 max-w-[16rem] mx-auto leading-relaxed">{{ t('reader.audiobook.noHistoryHint') }}</p>
      </div>

      <div v-else class="space-y-6">
        <section v-for="group in grouped" :key="group.key">
          <div class="sticky top-0 z-10 -mx-1 px-1 py-1.5 mb-2 backdrop-blur-md bg-black/40">
            <p class="text-[10px] font-semibold uppercase tracking-[0.18em] text-white/45">{{ group.label }}</p>
          </div>

          <ol class="relative ms-2 border-s border-white/10 space-y-3 ps-5">
            <li v-for="entry in group.entries" :key="entry.id" class="relative">
              <span
                class="absolute -start-[1.4rem] top-4 w-2.5 h-2.5 rounded-full ring-4 ring-black/70"
                :class="eventMeta(entry.eventType).railClass"
              />
              <button
                type="button"
                class="group w-full text-left rounded-2xl border border-white/8 bg-white/[0.035] hover:bg-white/[0.08] hover:border-white/15 active:scale-[0.99] transition-all duration-150 p-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                @click="selectEntry(entry)"
              >
                <div class="flex items-start justify-between gap-3 mb-2.5">
                  <span
                    class="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide ring-1"
                    :class="eventMeta(entry.eventType).badgeClass"
                  >
                    <component :is="eventMeta(entry.eventType).icon" class="w-3 h-3" aria-hidden="true" />
                    {{ t(eventMeta(entry.eventType).labelKey) }}
                  </span>
                  <span class="text-[11px] tabular-nums text-white/45 shrink-0">{{ formatLocalTime(entry.createdAt) }}</span>
                </div>

                <div class="flex items-center gap-2.5 min-w-0">
                  <div class="min-w-0 flex-1">
                    <p class="text-sm font-medium text-white truncate">
                      {{ entry.chapterTitle || t('reader.audiobook.historyUnknownChapter') }}
                    </p>
                    <div class="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <span class="inline-flex items-center rounded-full bg-white/10 px-2 py-0.5 text-[11px] tabular-nums text-white/80">
                        {{ formatBookTime(entry.absolutePositionMs) }}
                      </span>
                      <span
                        class="inline-flex items-center rounded-full bg-primary/20 text-primary px-2 py-0.5 text-[11px] font-semibold tabular-nums"
                      >
                        {{ formatPercent(entry.percentage) }}
                      </span>
                    </div>
                  </div>
                  <div
                    class="shrink-0 w-10 h-10 rounded-full bg-white/5 ring-1 ring-white/10 flex items-center justify-center group-hover:bg-white/10 transition-colors"
                  >
                    <div class="relative w-6 h-6">
                      <svg viewBox="0 0 36 36" class="w-6 h-6 -rotate-90" aria-hidden="true">
                        <circle cx="18" cy="18" r="14" fill="none" stroke="currentColor" stroke-width="3" class="text-white/15" />
                        <circle
                          cx="18"
                          cy="18"
                          r="14"
                          fill="none"
                          stroke="currentColor"
                          stroke-width="3"
                          stroke-linecap="round"
                          class="text-primary"
                          :stroke-dasharray="88"
                          :stroke-dashoffset="progressRingOffset(entry.percentage)"
                        />
                      </svg>
                    </div>
                  </div>
                </div>
              </button>
            </li>
          </ol>
        </section>
      </div>
    </div>
  </div>
</template>
