import { READ_STATUSES, type ReadStatus, type UserBookStatus } from '@bookorbit/types'
import { readStatusLabel } from './read-status-label'
import { i18n } from '@/i18n'

export type StatusPickerOption =
  | { key: string; kind: 'status'; status: Exclude<ReadStatus, 'read'>; elsewhere?: undefined }
  | { key: string; kind: 'read'; status: 'read'; elsewhere: boolean }

/** Status menu rows: `read` expands into Read in BookOrbit and Read elsewhere. */
export function statusPickerOptions(): StatusPickerOption[] {
  const options: StatusPickerOption[] = []
  for (const status of READ_STATUSES) {
    if (status === 'read') {
      options.push({ key: 'read-in-app', kind: 'read', status: 'read', elsewhere: false })
      options.push({ key: 'read-elsewhere', kind: 'read', status: 'read', elsewhere: true })
      continue
    }
    options.push({ key: status, kind: 'status', status })
  }
  return options
}

export function statusPickerLabel(option: StatusPickerOption): string {
  if (option.kind === 'read') {
    return option.elsewhere ? i18n.global.t('book.readStatus.readElsewhere') : i18n.global.t('book.readStatus.readInBookOrbit')
  }
  return readStatusLabel(option.status) ?? option.status
}

/** Label for the current status chip/trigger, including the Read elsewhere distinction. */
export function currentReadStatusLabel(readStatus: UserBookStatus | null | undefined): string {
  if (readStatus?.status === 'read') {
    return readStatus.elsewhere === true ? i18n.global.t('book.readStatus.readElsewhere') : i18n.global.t('book.readStatus.readInBookOrbit')
  }
  return readStatusLabel(readStatus?.status ?? 'unread') ?? readStatusLabel('unread')!
}

export function isStatusPickerSelected(option: StatusPickerOption, readStatus: UserBookStatus | null | undefined): boolean {
  const current = readStatus?.status ?? 'unread'
  if (option.kind === 'read') {
    return current === 'read' && (readStatus?.elsewhere === true) === option.elsewhere
  }
  return current === option.status
}

/** Bulk dialog values: keep a single `read` entry labeled generically, plus an elsewhere choice. */
export type BulkStatusOption = { value: string; status: ReadStatus; elsewhere?: boolean; label: string }

export function bulkStatusOptions(): BulkStatusOption[] {
  return statusPickerOptions().map((option) => ({
    value: option.key,
    status: option.status,
    elsewhere: option.kind === 'read' ? option.elsewhere : undefined,
    label: statusPickerLabel(option),
  }))
}
