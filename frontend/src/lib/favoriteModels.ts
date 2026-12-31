export const FAVORITE_MODELS_STORAGE_KEY = 'chatbot.favoriteModels'

/** Reads favorite model ids; corrupt, missing, or non-array storage reads empty. */
export function readFavoriteModels(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITE_MODELS_STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    const ids: string[] = []
    for (const item of parsed) {
      if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
        seen.add(item)
        ids.push(item)
      }
    }
    return ids
  } catch {
    return []
  }
}

/** Writes deduped favorite model ids, removing the key when the list is empty. */
export function writeFavoriteModels(ids: string[]): void {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const id of ids) {
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue
    seen.add(id)
    unique.push(id)
  }
  try {
    if (unique.length === 0) {
      localStorage.removeItem(FAVORITE_MODELS_STORAGE_KEY)
      return
    }
    localStorage.setItem(FAVORITE_MODELS_STORAGE_KEY, JSON.stringify(unique))
  } catch {
    // Storage can be unavailable or full; favorites stay in-memory only.
  }
}

/** Returns a new list with `id` removed when present, appended when absent. */
export function toggleFavoriteModel(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]
}
