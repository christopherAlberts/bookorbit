import { DASHBOARD_SCROLLER_DEFAULT_LIMIT, DASHBOARD_SCROLLER_LIMIT_ALL, DASHBOARD_SCROLLER_MAX_LIMIT } from '@bookorbit/types'

export const MIN_SHELF_ROWS = 1
export const MAX_SHELF_ROWS = 3

// Below the sm breakpoint only two covers fit across, so a third row costs a
// screen height while adding two books.
export const COMPACT_MAX_SHELF_ROWS = 2

export const SHELF_ROW_OPTIONS: readonly number[] = [1, 2, 3]

/** Numeric books-per-row presets offered in Customize Dashboard. `All` is separate. */
export const SHELF_LIMIT_PRESETS: readonly number[] = [10, 20, 50, 100]

export function normalizeShelfRows(value: unknown, fallback: number = MIN_SHELF_ROWS): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(Math.max(Math.round(parsed), MIN_SHELF_ROWS), MAX_SHELF_ROWS)
}

export function effectiveShelfRows(rows: number, compact: boolean): number {
  const normalized = normalizeShelfRows(rows)
  return compact ? Math.min(normalized, COMPACT_MAX_SHELF_ROWS) : normalized
}

export function isShelfLimitAll(limit: number): boolean {
  return limit === DASHBOARD_SCROLLER_LIMIT_ALL
}

/**
 * Resolves the stored per-row limit (or All) into the book count the shelf should
 * request. Numeric limits still scale by rows; All ignores rows and uses the shared ceiling.
 */
export function shelfBookLimit(limit: number, rows: number): number {
  if (isShelfLimitAll(limit)) return DASHBOARD_SCROLLER_MAX_LIMIT
  const perRow = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 1
  return Math.min(perRow * normalizeShelfRows(rows), DASHBOARD_SCROLLER_MAX_LIMIT)
}

/**
 * Options for the per-shelf limit select. Presets plus All, and the current value
 * when a legacy or custom limit is not in the preset list.
 */
export function shelfLimitSelectOptions(current: number): number[] {
  const options = new Set<number>([...SHELF_LIMIT_PRESETS, DASHBOARD_SCROLLER_LIMIT_ALL])
  if (Number.isFinite(current) && current >= 0) options.add(Math.floor(current))
  return [...options].sort((left, right) => {
    if (left === DASHBOARD_SCROLLER_LIMIT_ALL) return 1
    if (right === DASHBOARD_SCROLLER_LIMIT_ALL) return -1
    return left - right
  })
}

export function normalizeShelfLimit(value: unknown, fallback: number = DASHBOARD_SCROLLER_DEFAULT_LIMIT): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const rounded = Math.floor(value)
    if (rounded === DASHBOARD_SCROLLER_LIMIT_ALL) return DASHBOARD_SCROLLER_LIMIT_ALL
    if (rounded > 0) return Math.min(rounded, DASHBOARD_SCROLLER_MAX_LIMIT)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase()
    if (trimmed === 'all' || trimmed === 'unlimited') return DASHBOARD_SCROLLER_LIMIT_ALL
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed)) {
      const rounded = Math.floor(parsed)
      if (rounded === DASHBOARD_SCROLLER_LIMIT_ALL) return DASHBOARD_SCROLLER_LIMIT_ALL
      if (rounded > 0) return Math.min(rounded, DASHBOARD_SCROLLER_MAX_LIMIT)
    }
  }
  return fallback
}

export function chunkIntoBands<T>(items: readonly T[], rows: number): T[][] {
  const bandCount = normalizeShelfRows(rows)
  if (items.length === 0) return []
  if (bandCount === 1) return [[...items]]

  const perBand = Math.ceil(items.length / bandCount)
  const bands: T[][] = []
  for (let band = 0; band < bandCount; band += 1) {
    const slice = items.slice(band * perBand, (band + 1) * perBand)
    if (slice.length > 0) bands.push(slice)
  }
  return bands
}
