<script setup lang="ts">
import { computed, ref, useAttrs } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRouter } from 'vue-router'
import { BookMarked, ChevronLeft, ChevronRight, ExternalLink, Loader2, RefreshCw, Star } from '@lucide/vue'
import type { HardcoverUnmatchedBook, HardcoverUnmatchedShelfStatus } from '@bookorbit/types'

import { type FromHardcoverFilter, useFromHardcoverShelf } from '../composables/useFromHardcoverShelf'
import { FROM_HARDCOVER_SORT_OPTIONS, type FromHardcoverSort, isFromHardcoverSort } from '../lib/from-hardcover-sort'

defineOptions({
  inheritAttrs: false,
})

defineProps<{
  title: string
}>()

const attrs = useAttrs()
const { t } = useI18n()
const router = useRouter()

const { data, books, loading, refreshing, filter, sort, offline, visibleFilters, setFilter, setSort, refresh } = useFromHardcoverShelf()

const scrollEl = ref<HTMLElement | null>(null)
const showConnect = computed(() => data.value.state === 'unconfigured' || data.value.state === 'disabled')

function scrollBy(delta: number) {
  scrollEl.value?.scrollBy({ left: delta, behavior: 'smooth' })
}

function handleRefresh() {
  void refresh()
}

function handleScrollBack() {
  scrollBy(-560)
}

function handleScrollForward() {
  scrollBy(560)
}

function handleFilterClick(event: Event) {
  const target = event.currentTarget as HTMLButtonElement | null
  const next = target?.dataset.filter as FromHardcoverFilter | undefined
  if (!next) return
  setFilter(next)
}

function handleSortChange(event: Event) {
  const target = event.currentTarget as HTMLSelectElement | null
  const next = target?.value
  if (!isFromHardcoverSort(next)) return
  setSort(next)
}

function handleConnect() {
  void router.push({ name: 'settings-hardcover' })
}

function bookTitle(book: HardcoverUnmatchedBook): string {
  return book.title?.trim() || t('dashboard.common.untitled')
}

function authorsLabel(book: HardcoverUnmatchedBook): string {
  return book.authors.length > 0 ? book.authors.join(', ') : ''
}

function statusLabel(status: HardcoverUnmatchedShelfStatus): string {
  return t(`dashboard.fromHardcover.status.${status}`)
}

function filterLabel(id: FromHardcoverFilter): string {
  if (id === 'all') return t('dashboard.fromHardcover.filters.all')
  if (id === 'want_to_read') return t('dashboard.fromHardcover.filters.wantToRead')
  if (id === 'reading') return t('dashboard.fromHardcover.filters.reading')
  if (id === 'read') return t('dashboard.fromHardcover.filters.read')
  if (id === 'on_hold') return t('dashboard.fromHardcover.filters.onHold')
  return t('dashboard.fromHardcover.filters.abandoned')
}

function sortLabel(id: FromHardcoverSort): string {
  if (id === 'latest') return t('dashboard.fromHardcover.sort.latest')
  if (id === 'date_read') return t('dashboard.fromHardcover.sort.dateRead')
  if (id === 'date_added') return t('dashboard.fromHardcover.sort.dateAdded')
  return t('dashboard.fromHardcover.sort.recentlyUpdated')
}

function bookLocalRoute(bookId: number) {
  return { name: 'book-detail' as const, params: { bookId: String(bookId) } }
}

function coverAnimationDelay(index: number): string {
  return `${index * 35}ms`
}

function emptyMessage(): string {
  if (data.value.state === 'unconfigured') return t('dashboard.fromHardcover.empty.unconfigured')
  if (data.value.state === 'disabled') return t('dashboard.fromHardcover.empty.disabled')
  if (data.value.state === 'error' || offline.value) return data.value.error || t('dashboard.fromHardcover.empty.error')
  if (data.value.state === 'empty') return t('dashboard.fromHardcover.empty.noBooks')
  return t('dashboard.fromHardcover.empty.filtered')
}
</script>

<template>
  <section
    v-bind="attrs"
    data-dashboard-shelf="from-hardcover"
    class="group/scroller overflow-hidden rounded-2xl border border-primary/40 bg-card/30 shadow-sm backdrop-blur-[1px]"
  >
    <div class="mb-2 flex items-center justify-between gap-3 px-5 pt-4">
      <div class="flex min-w-0 items-center gap-2.5">
        <div class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted/50">
          <BookMarked :size="14" class="text-foreground" aria-hidden="true" />
        </div>
        <h2 class="truncate text-[15px] font-bold tracking-tight">{{ title }}</h2>
        <span
          v-if="!loading && data.state === 'ready' && data.counts.all > 0"
          class="rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-bold tabular-nums text-foreground"
        >
          {{ data.counts.all }}
        </span>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <label class="sr-only" for="from-hardcover-sort">{{ t('dashboard.fromHardcover.sort.label') }}</label>
        <select
          id="from-hardcover-sort"
          class="h-7 max-w-[9.5rem] appearance-none rounded-md border border-border bg-background px-2 text-[11px] font-medium text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
          :value="sort"
          :disabled="loading || showConnect"
          :aria-label="t('dashboard.fromHardcover.sort.label')"
          @change="handleSortChange"
        >
          <option v-for="option in FROM_HARDCOVER_SORT_OPTIONS" :key="option" :value="option">
            {{ sortLabel(option) }}
          </option>
        </select>
        <button
          type="button"
          class="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
          :aria-label="refreshing ? t('dashboard.fromHardcover.refreshing') : t('dashboard.fromHardcover.refresh')"
          :disabled="loading || refreshing || showConnect"
          @click="handleRefresh"
        >
          <Loader2 v-if="refreshing" :size="14" class="animate-spin" aria-hidden="true" />
          <RefreshCw v-else :size="14" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="hidden h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:flex"
          @click="handleScrollBack"
        >
          <ChevronLeft :size="16" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="hidden h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:flex"
          @click="handleScrollForward"
        >
          <ChevronRight :size="16" aria-hidden="true" />
        </button>
      </div>
    </div>

    <div v-if="!loading && data.state === 'ready' && data.counts.all > 0" class="mb-3 flex flex-wrap gap-1.5 px-5">
      <button
        v-for="item in visibleFilters"
        :key="item.id"
        type="button"
        class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors"
        :class="
          filter === item.id
            ? 'border-primary/40 bg-primary/10 text-foreground'
            : 'border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground'
        "
        :data-filter="item.id"
        @click="handleFilterClick"
      >
        <span>{{ filterLabel(item.id) }}</span>
        <span class="tabular-nums opacity-70">{{ item.count }}</span>
      </button>
    </div>

    <p v-if="data.stale && !loading" class="px-5 pb-2 text-[11px] text-muted-foreground">
      {{ data.error || t('dashboard.fromHardcover.staleNotice') }}
    </p>

    <div v-if="loading" class="flex gap-3 overflow-hidden px-5 pb-5">
      <div v-for="n in 8" :key="n" class="w-[120px] shrink-0">
        <div class="w-full animate-pulse rounded-lg bg-muted" style="aspect-ratio: 2/3" />
        <div class="mt-2 h-3 w-4/5 animate-pulse rounded bg-muted" />
        <div class="mt-1.5 h-2.5 w-3/5 animate-pulse rounded bg-muted" />
      </div>
    </div>

    <div v-else-if="books.length === 0" class="flex flex-col items-center justify-center gap-3 px-5 py-10 text-center animate-fade-up">
      <div class="flex h-12 w-12 items-center justify-center rounded-full bg-muted animate-scale-in">
        <BookMarked :size="20" class="text-muted-foreground" aria-hidden="true" />
      </div>
      <p class="max-w-md text-sm text-muted-foreground">{{ emptyMessage() }}</p>
      <button
        v-if="showConnect"
        type="button"
        class="inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline"
        @click="handleConnect"
      >
        {{ t('dashboard.fromHardcover.connect') }}
        <ExternalLink :size="13" aria-hidden="true" />
      </button>
      <button
        v-else-if="data.state === 'error' || offline"
        type="button"
        class="inline-flex items-center gap-1.5 text-xs text-primary hover:underline"
        @click="handleRefresh"
      >
        <RefreshCw :size="12" aria-hidden="true" />
        {{ t('dashboard.common.retry') }}
      </button>
    </div>

    <div v-else ref="scrollEl" class="overflow-x-auto px-5 pb-5 pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      <div class="flex w-max items-start gap-5">
        <article
          v-for="(book, index) in books"
          :key="book.hardcoverUserBookId"
          class="group/card w-[120px] shrink-0"
          style="animation: dashboardFadeUp 0.35s ease both"
          :style="{ animationDelay: coverAnimationDelay(index) }"
        >
          <div
            class="relative overflow-hidden rounded-lg border border-border bg-muted/40 shadow-sm transition-transform duration-200 group-hover/card:-translate-y-0.5"
          >
            <a
              :href="book.url"
              target="_blank"
              rel="noopener noreferrer"
              class="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              :aria-label="t('dashboard.fromHardcover.openOnHardcover', { title: bookTitle(book) })"
            >
              <img
                v-if="book.coverUrl"
                :src="book.coverUrl"
                :alt="t('dashboard.common.bookCover')"
                class="aspect-[2/3] w-full object-cover"
                loading="lazy"
                referrerpolicy="no-referrer"
              />
              <div v-else class="flex aspect-[2/3] w-full items-center justify-center bg-muted px-2 text-center text-[11px] text-muted-foreground">
                {{ t('dashboard.fromHardcover.noCover') }}
              </div>
            </a>
            <span
              class="pointer-events-none absolute start-1.5 top-1.5 max-w-[calc(100%-0.75rem)] truncate rounded-md border border-border/70 bg-background/90 px-1.5 py-0.5 text-[10px] font-medium text-foreground backdrop-blur-sm"
            >
              {{ statusLabel(book.status) }}
            </span>
            <RouterLink
              v-if="book.matchedBookId != null"
              :to="bookLocalRoute(book.matchedBookId)"
              class="absolute bottom-1.5 start-1.5 max-w-[calc(100%-0.75rem)] truncate rounded-md border border-primary/40 bg-background/90 px-1.5 py-0.5 text-[10px] font-medium text-foreground backdrop-blur-sm hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              :title="t('dashboard.fromHardcover.inLibrary')"
              :aria-label="t('dashboard.fromHardcover.openInLibrary', { title: bookTitle(book) })"
            >
              {{ t('dashboard.fromHardcover.inLibrary') }}
            </RouterLink>
            <span
              v-if="book.rating != null"
              class="pointer-events-none absolute bottom-1.5 end-1.5 inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-background/90 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-foreground backdrop-blur-sm"
            >
              <Star :size="10" class="fill-current" aria-hidden="true" />
              {{ book.rating }}
            </span>
          </div>
          <a
            :href="book.url"
            target="_blank"
            rel="noopener noreferrer"
            class="mt-2 block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :aria-label="t('dashboard.fromHardcover.openOnHardcover', { title: bookTitle(book) })"
          >
            <p class="line-clamp-2 text-[12px] font-semibold leading-snug text-foreground">{{ bookTitle(book) }}</p>
            <p v-if="authorsLabel(book)" class="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">{{ authorsLabel(book) }}</p>
          </a>
        </article>
      </div>
    </div>
  </section>
</template>

<style scoped>
@keyframes dashboardFadeUp {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
</style>
