import { describe, expect, it } from 'vitest'
import { parseContentRange } from '../offline-partial-store'

describe('parseContentRange', () => {
  it('parses start-end/total forms used by 206 responses', () => {
    expect(parseContentRange('bytes 4-9/200')).toEqual({ start: 4, end: 9, total: 200 })
    expect(parseContentRange('bytes 0-3/*')).toEqual({ start: 0, end: 3, total: null })
    expect(parseContentRange('bytes 10-19/20')).toEqual({ start: 10, end: 19, total: 20 })
    expect(parseContentRange('invalid')).toBeNull()
    expect(parseContentRange(null)).toBeNull()
  })
})
