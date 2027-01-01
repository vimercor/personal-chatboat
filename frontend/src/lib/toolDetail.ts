/** Display formatting for tool payloads, cached by value identity. */
const detailCache = new WeakMap<object, string>()

/**
 * Pretty-print a tool input/output/error. Strings render verbatim. Object
 * payloads are formatted once per identity so re-renders of long runs do not
 * re-stringify megabytes of nested tool calls.
 */
export function toolDetail(value: unknown): string {
  if (typeof value === 'string') return value
  if (value !== null && (typeof value === 'object' || typeof value === 'function')) {
    const cached = detailCache.get(value)
    if (cached !== undefined) return cached
    const text = JSON.stringify(value, null, 2)
    detailCache.set(value, text)
    return text
  }
  return JSON.stringify(value, null, 2)
}
