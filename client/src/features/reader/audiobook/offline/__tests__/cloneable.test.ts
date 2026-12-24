import { describe, expect, it } from 'vitest'
import { reactive } from 'vue'
import { toCloneable } from '../cloneable'

describe('toCloneable', () => {
  it('rejects raw Vue reactive proxies under structuredClone', () => {
    const proxy = reactive({
      bookId: 42,
      genres: ['Sci-Fi'],
      nested: { tags: [{ name: 'classic' }], lockedFields: ['title'] },
    })
    expect(() => structuredClone(proxy)).toThrowError(/could not be cloned|DataCloneError/i)
  })

  it('deep-unwraps nested Vue reactive proxies into structured-cloneable plain data', () => {
    const proxy = reactive({
      bookId: 42,
      genres: ['Sci-Fi'],
      nested: { tags: [{ name: 'classic' }], lockedFields: ['title'] },
      customMetadata: [{ key: 'mood', value: 'grim' }],
    })

    const plain = toCloneable(proxy)
    expect(() => structuredClone(plain)).not.toThrow()
    expect(plain).toEqual({
      bookId: 42,
      genres: ['Sci-Fi'],
      nested: { tags: [{ name: 'classic' }], lockedFields: ['title'] },
      customMetadata: [{ key: 'mood', value: 'grim' }],
    })
    expect(plain).not.toBe(proxy)
    expect(plain.nested).not.toBe(proxy.nested)
    expect(plain.genres).not.toBe(proxy.genres)
  })

  it('round-trips arrays nested under reactive parents for IndexedDB put payloads', () => {
    const record = reactive({
      bookId: 7,
      card: {
        genres: reactive(['A', 'B']),
        tags: reactive(['x']),
        lockedFields: reactive(['title']),
        customMetadata: reactive([{ key: 'a', value: '1' }]),
      },
    })

    const plain = toCloneable(record)
    expect(() => structuredClone(plain)).not.toThrow()
    expect(plain.card.genres).toEqual(['A', 'B'])
    expect(plain.card.customMetadata[0]).toEqual({ key: 'a', value: '1' })
  })
})
