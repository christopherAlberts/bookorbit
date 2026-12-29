import { describe, expect, it } from 'vitest'
import { currentReadStatusLabel, isStatusPickerSelected, statusPickerOptions } from '../status-picker-options'

describe('statusPickerOptions', () => {
  it('splits Read into BookOrbit and elsewhere choices', () => {
    const options = statusPickerOptions()
    expect(options.map((option) => option.key)).toEqual([
      'unread',
      'want_to_read',
      'reading',
      'on_hold',
      'rereading',
      'read-in-app',
      'read-elsewhere',
      'skimmed',
      'abandoned',
    ])
  })

  it('selects the matching read variant from elsewhere', () => {
    const [inApp, elsewhere] = statusPickerOptions().filter((option) => option.kind === 'read')
    const readElsewhere = {
      status: 'read' as const,
      source: 'manual' as const,
      startedAt: null,
      finishedAt: null,
      updatedAt: '2026-01-01T00:00:00.000Z',
      elsewhere: true,
    }
    expect(isStatusPickerSelected(inApp!, readElsewhere)).toBe(false)
    expect(isStatusPickerSelected(elsewhere!, readElsewhere)).toBe(true)
    expect(currentReadStatusLabel(readElsewhere)).toBe('Read elsewhere')
    expect(currentReadStatusLabel({ ...readElsewhere, elsewhere: false })).toBe('Read in BookOrbit')
  })
})
