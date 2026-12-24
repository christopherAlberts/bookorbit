import { isRef, toRaw, unref } from 'vue'

/**
 * Deep-unwrap Vue refs/reactive proxies into plain data that IndexedDB can
 * structured-clone. Nested arrays/objects from `props.book` (and similar) stay
 * proxies unless walked; a top-level `toRaw` alone is not enough.
 */
export function toCloneable<T>(value: T): T {
  return structuredClone(deepUnwrap(value)) as T
}

function deepUnwrap(value: unknown): unknown {
  const current = isRef(value) ? unref(value) : value
  if (current === null || typeof current !== 'object') return current

  const raw = toRaw(current)

  if (Array.isArray(raw)) return raw.map(deepUnwrap)

  if (raw instanceof Date || raw instanceof RegExp || raw instanceof Blob || raw instanceof File || raw instanceof ArrayBuffer) {
    return raw
  }
  if (ArrayBuffer.isView(raw)) return raw

  const proto = Object.getPrototypeOf(raw)
  if (proto !== Object.prototype && proto !== null) {
    // Leave exotic objects alone; structuredClone will accept or reject them.
    return raw
  }

  const out: Record<string, unknown> = {}
  for (const key of Object.keys(raw as Record<string, unknown>)) {
    out[key] = deepUnwrap((raw as Record<string, unknown>)[key])
  }
  return out
}
