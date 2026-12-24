import { computed, ref, watch } from 'vue'

import {
  DASHBOARD_SCROLLER_DEFAULT_LIMIT,
  SCROLLER_TYPES,
  type DashboardShelfConfig,
  type DashboardShelfLayout,
  type ScrollerConfig,
  type ScrollerType,
} from '@bookorbit/types'
import { useAuth } from '@/features/auth/composables/useAuth'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { api } from '@/lib/api'
import { normalizeShelfLimit, normalizeShelfRows } from '../lib/shelf-rows'

const STORAGE_KEY = 'bookorbit:dashboard:config'
const MAX_SCROLLERS = 11
/** Bump when a new built-in shelf should appear for existing saved layouts. */
export const DASHBOARD_DEFAULTS_VERSION = 4

export const SHELF_LAYOUT = {
  WIDE: 'wide',
  TWO_COLUMNS: 'two-columns',
} as const

export type { DashboardShelfLayout } from '@bookorbit/types'

interface StoredDashboardConfig {
  scrollers: ScrollerConfig[]
  shelfLayout: DashboardShelfLayout
  defaultsVersion: number
}

export const DEFAULT_SCROLLERS: ScrollerConfig[] = [
  { id: '2', type: 'recently-added', label: 'Recently Added', enabled: true, order: 1, limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT, rows: 1 },
  { id: '3', type: 'random', label: 'Discover Something New', enabled: true, order: 2, limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT, rows: 1 },
  { id: '1', type: 'continue-reading', label: 'Continue Reading', enabled: true, order: 3, limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT, rows: 1 },
  { id: '5', type: 'continue-listening', label: 'Continue Listening', enabled: true, order: 4, limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT, rows: 1 },
  { id: '7', type: 'completed', label: 'Completed in BookOrbit', enabled: true, order: 5, limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT, rows: 1 },
  {
    id: '8',
    type: 'downloaded-audiobooks',
    label: 'Downloaded Audiobooks',
    enabled: true,
    order: 6,
    limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT,
    rows: 1,
  },
  { id: '6', type: 'want-to-read', label: 'Want to Read', enabled: false, order: 7, limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT, rows: 1 },
  { id: '4', type: 'up-next-in-series', label: 'Up Next in Series', enabled: false, order: 8, limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT, rows: 1 },
  { id: '9', type: 'from-hardcover', label: 'From Hardcover', enabled: true, order: 9, limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT, rows: 1 },
]

// Persisted-only. Shelf headings and the type selector resolve their text from the active
// locale via useDashboardLabels(); these values just keep stored configs shaped as before.
export const SCROLLER_LABELS: Record<ScrollerType, string> = {
  'continue-reading': 'Continue Reading',
  'continue-listening': 'Continue Listening',
  completed: 'Completed in BookOrbit',
  'downloaded-audiobooks': 'Downloaded Audiobooks',
  'want-to-read': 'Want to Read',
  'up-next-in-series': 'Up Next in Series',
  'recently-added': 'Recently Added',
  random: 'Discover Something New',
  'smart-scope': 'Smart Scope',
  'from-hardcover': 'From Hardcover',
}

/** Stored configs can name shelves this client no longer has; those are dropped on read and never written back. */
const VALID_SCROLLER_TYPES = new Set<ScrollerType>(SCROLLER_TYPES)

function cloneDefaultScrollers(): ScrollerConfig[] {
  return DEFAULT_SCROLLERS.map((scroller) => ({ ...scroller }))
}

function parseStoredScrollers(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value
  if (!value || typeof value !== 'object') return null

  const { scrollers } = value as { scrollers?: unknown }
  return Array.isArray(scrollers) ? scrollers : null
}

function normalizeShelfLayout(value: unknown): DashboardShelfLayout {
  return value === SHELF_LAYOUT.TWO_COLUMNS ? SHELF_LAYOUT.TWO_COLUMNS : SHELF_LAYOUT.WIDE
}

function normalizeDefaultsVersion(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value)
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed)
  }
  return 0
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (value === 'true') return true
  if (value === 'false') return false
  return fallback
}

function normalizeSmartScopeId(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return undefined
}

function normalizeId(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim().length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return fallback
}

function normalizeScroller(value: unknown, index: number): ScrollerConfig | null {
  if (!value || typeof value !== 'object') return null

  const raw = value as Partial<ScrollerConfig> & { type?: unknown }
  if (typeof raw.type !== 'string' || !VALID_SCROLLER_TYPES.has(raw.type as ScrollerType)) return null

  const type = raw.type as ScrollerType
  const label = typeof raw.label === 'string' && raw.label.trim().length > 0 ? raw.label.trim() : SCROLLER_LABELS[type]
  const smartScopeId = type === 'smart-scope' ? normalizeSmartScopeId(raw.smartScopeId) : undefined

  return {
    id: normalizeId(raw.id, String(index + 1)),
    type,
    label,
    enabled: normalizeBoolean(raw.enabled, true),
    order: index + 1,
    limit: normalizeShelfLimit(raw.limit, DASHBOARD_SCROLLER_DEFAULT_LIMIT),
    rows: normalizeShelfRows(raw.rows),
    ...(smartScopeId === undefined ? {} : { smartScopeId }),
  }
}

function appendMissingDefaultScrollers(normalized: ScrollerConfig[]): ScrollerConfig[] {
  const seenTypes = new Set(normalized.map((scroller) => scroller.type))
  const maxId = Math.max(0, ...normalized.map((entry) => Number(entry.id)).filter((id) => Number.isFinite(id)))
  const missing = DEFAULT_SCROLLERS.filter((scroller) => !seenTypes.has(scroller.type)).map((scroller, index) => ({
    id: String(maxId + index + 1),
    type: scroller.type,
    label: SCROLLER_LABELS[scroller.type],
    enabled: scroller.enabled,
    order: normalized.length + index + 1,
    limit: scroller.limit,
    rows: scroller.rows,
  }))

  return [...normalized, ...missing].slice(0, MAX_SCROLLERS).map((scroller, index) => ({ ...scroller, order: index + 1 }))
}

function normalizeScrollers(value: unknown, defaultsVersion = DASHBOARD_DEFAULTS_VERSION): ScrollerConfig[] {
  const storedScrollers = parseStoredScrollers(value)
  if (!storedScrollers) return cloneDefaultScrollers()

  const normalized = storedScrollers
    .map((scroller, index) => normalizeScroller(scroller, index))
    .filter((scroller): scroller is ScrollerConfig => scroller !== null)
    .slice(0, MAX_SCROLLERS)
    .map((scroller, index) => ({ ...scroller, order: index + 1 }))

  if (normalized.length === 0) return cloneDefaultScrollers()

  // Only backfill missing built-in shelves when the saved layout is older than the current
  // defaults. After that, removals in Customize stay removed.
  if (defaultsVersion < DASHBOARD_DEFAULTS_VERSION) {
    return appendMissingDefaultScrollers(normalized)
  }

  return normalized
}

function loadConfig(): StoredDashboardConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { scrollers: cloneDefaultScrollers(), shelfLayout: SHELF_LAYOUT.WIDE, defaultsVersion: DASHBOARD_DEFAULTS_VERSION }

    const parsed: unknown = JSON.parse(raw)
    const object = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
    const shelfLayout = object ? normalizeShelfLayout(object.shelfLayout) : SHELF_LAYOUT.WIDE
    const defaultsVersion = object ? normalizeDefaultsVersion(object.defaultsVersion) : 0

    return {
      scrollers: normalizeScrollers(parsed, defaultsVersion),
      shelfLayout,
      defaultsVersion: DASHBOARD_DEFAULTS_VERSION,
    }
  } catch {
    return { scrollers: cloneDefaultScrollers(), shelfLayout: SHELF_LAYOUT.WIDE, defaultsVersion: DASHBOARD_DEFAULTS_VERSION }
  }
}

function areScrollersEqual(left: ScrollerConfig[], right: ScrollerConfig[]): boolean {
  if (left.length !== right.length) return false
  return left.every((scroller, index) => {
    const other = right[index]
    if (!other) return false
    return (
      scroller.id === other.id &&
      scroller.type === other.type &&
      scroller.label === other.label &&
      scroller.enabled === other.enabled &&
      scroller.order === other.order &&
      scroller.limit === other.limit &&
      scroller.rows === other.rows &&
      scroller.smartScopeId === other.smartScopeId
    )
  })
}

function persistLocalConfig(config: StoredDashboardConfig) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config))
}

// Module-level singletons - all callers share the same reactive state
const initialConfig = loadConfig()
const scrollers = ref<ScrollerConfig[]>(initialConfig.scrollers)
const shelfLayout = ref<DashboardShelfLayout>(initialConfig.shelfLayout)
const defaultsVersion = ref(initialConfig.defaultsVersion)
let hydratedUserId: number | undefined
let hydratedFromServer = false

// Persist a migrated layout immediately so the next visit keeps the new shelf and
// later removals are not undone by re-running the defaults backfill.
try {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw) {
    const parsed: unknown = JSON.parse(raw)
    const previousVersion =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? normalizeDefaultsVersion((parsed as { defaultsVersion?: unknown }).defaultsVersion)
        : 0
    if (previousVersion < DASHBOARD_DEFAULTS_VERSION) {
      persistLocalConfig({
        scrollers: initialConfig.scrollers,
        shelfLayout: initialConfig.shelfLayout,
        defaultsVersion: DASHBOARD_DEFAULTS_VERSION,
      })
    }
  }
} catch {
  // Keep the in-memory migrated config; a later save can rewrite storage.
}

export function useDashboardConfig() {
  const { user } = useAuth()
  const { isDemoRestrictedAccount } = usePermissions()
  const syncAcrossSessions = computed(() => !isDemoRestrictedAccount.value && user.value?.settings?.dashboardShelfConfig?.syncAcrossSessions === true)

  watch(
    () => [user.value?.id, user.value?.settings?.dashboardShelfConfig, isDemoRestrictedAccount.value] as const,
    ([userId, config, demoRestricted]) => {
      if (!demoRestricted && config?.syncAcrossSessions === true) {
        const version = normalizeDefaultsVersion(config.defaultsVersion)
        scrollers.value = normalizeScrollers(config.scrollers, version)
        shelfLayout.value = normalizeShelfLayout(config.shelfLayout)
        defaultsVersion.value = DASHBOARD_DEFAULTS_VERSION
      } else if (hydratedUserId !== userId || hydratedFromServer) {
        const local = loadConfig()
        scrollers.value = local.scrollers
        shelfLayout.value = local.shelfLayout
        defaultsVersion.value = local.defaultsVersion
      }
      hydratedUserId = userId
      hydratedFromServer = !demoRestricted && config?.syncAcrossSessions === true
    },
    { immediate: true, flush: 'sync' },
  )

  function save() {
    scrollers.value = normalizeScrollers(scrollers.value, defaultsVersion.value)
    shelfLayout.value = normalizeShelfLayout(shelfLayout.value)
    defaultsVersion.value = DASHBOARD_DEFAULTS_VERSION
    if (syncAcrossSessions.value) return
    persistLocalConfig({
      scrollers: scrollers.value,
      shelfLayout: shelfLayout.value,
      defaultsVersion: defaultsVersion.value,
    })
  }

  function saveScrollers(newScrollers: ScrollerConfig[]) {
    scrollers.value = normalizeScrollers(newScrollers, defaultsVersion.value)
    save()
  }

  async function saveShelfSettings(newScrollers: ScrollerConfig[], newShelfLayout: DashboardShelfLayout, sync = syncAcrossSessions.value) {
    sync = sync && !isDemoRestrictedAccount.value
    const nextScrollers = normalizeScrollers(newScrollers, defaultsVersion.value)
    const nextLayout = normalizeShelfLayout(newShelfLayout)
    defaultsVersion.value = DASHBOARD_DEFAULTS_VERSION
    if (sync || syncAcrossSessions.value) {
      const currentUser = user.value
      if (!currentUser) throw new Error('Sign in to sync dashboard shelves')
      const config: DashboardShelfConfig = {
        syncAcrossSessions: sync,
        scrollers: nextScrollers,
        shelfLayout: nextLayout,
        defaultsVersion: defaultsVersion.value,
      }
      const response = await api('/api/v1/users/me/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { dashboardShelfConfig: config } }),
      })
      if (!response.ok) throw new Error(`Failed to save dashboard shelves: ${response.status}`)
      if (user.value?.id !== currentUser.id) return
      user.value = { ...user.value, settings: { ...user.value.settings, dashboardShelfConfig: config } }
    }
    scrollers.value = nextScrollers
    shelfLayout.value = nextLayout
    save()
  }

  function addScroller(type: ScrollerType) {
    scrollers.value = normalizeScrollers(scrollers.value, defaultsVersion.value)
    if (scrollers.value.length >= MAX_SCROLLERS) return
    const maxId = Math.max(0, ...scrollers.value.map((s) => Number(s.id)))
    scrollers.value.push({
      id: String(maxId + 1),
      type,
      label: SCROLLER_LABELS[type],
      enabled: true,
      order: scrollers.value.length + 1,
      limit: DASHBOARD_SCROLLER_DEFAULT_LIMIT,
      rows: 1,
    })
    save()
  }

  function pruneDeletedSmartScopeScrollers(validSmartScopeIds: readonly number[]) {
    const validIds = new Set(validSmartScopeIds.filter((id) => Number.isFinite(id) && id > 0))
    const next = scrollers.value
      .filter((scroller) => {
        if (scroller.type !== 'smart-scope') return true
        if (!scroller.smartScopeId) return false
        return validIds.has(scroller.smartScopeId)
      })
      .map((scroller, index) => ({ ...scroller, order: index + 1 }))

    if (areScrollersEqual(scrollers.value, next)) return
    scrollers.value = next
    save()
  }

  function reset() {
    scrollers.value = cloneDefaultScrollers()
    shelfLayout.value = SHELF_LAYOUT.WIDE
    defaultsVersion.value = DASHBOARD_DEFAULTS_VERSION
    localStorage.removeItem(STORAGE_KEY)
  }

  return {
    scrollers,
    shelfLayout,
    syncAcrossSessions,
    saveScrollers,
    saveShelfSettings,
    addScroller,
    pruneDeletedSmartScopeScrollers,
    reset,
    MAX_SCROLLERS,
  }
}
