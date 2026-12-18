/** Thread ids opened most recently, cached in localStorage. */

export const RECENT_STORAGE_KEY = 'chatbot.recent-threads'
export const RECENT_LIMIT = 12

/** Keep only positive integer ids, first occurrence wins, capped at the limit. */
function sanitize(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<number>()
  const ids: number[] = []
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item <= 0) continue
    if (seen.has(item)) continue
    seen.add(item)
    ids.push(item)
    if (ids.length === RECENT_LIMIT) break
  }
  return ids
}

export function readRecent(): number[] {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY)
    return raw ? sanitize(JSON.parse(raw)) : []
  } catch {
    return []
  }
}

export function writeRecent(ids: number[]): void {
  try {
    const clean = sanitize(ids)
    if (clean.length === 0) {
      localStorage.removeItem(RECENT_STORAGE_KEY)
    } else {
      localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(clean))
    }
  } catch {
    // Storage can be blocked; the in-memory list still works this session.
  }
}

export function pushRecent(ids: number[], threadId: number): number[] {
  return sanitize([threadId, ...ids])
}
