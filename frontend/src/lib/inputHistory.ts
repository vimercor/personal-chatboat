/** Per-thread sent-message input history, cached in localStorage. */

export const INPUT_HISTORY_STORAGE_KEY = 'chatbot.inputHistory'
export const MAX_INPUT_HISTORY = 50

type InputHistoryMap = Record<string, string[]>

function readMap(): InputHistoryMap {
  try {
    const raw = localStorage.getItem(INPUT_HISTORY_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {}
    }
    const map: InputHistoryMap = {}
    for (const [threadId, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (!Array.isArray(value)) continue
      const entries = value.filter(
        (item): item is string => typeof item === 'string' && item.length > 0,
      )
      if (entries.length > 0) map[threadId] = entries
    }
    return map
  } catch {
    return {}
  }
}

export function readInputHistory(threadId: number): string[] {
  return readMap()[String(threadId)] ?? []
}

export function appendInputHistory(threadId: number, text: string): string[] {
  const trimmed = text.trim()
  const key = String(threadId)
  const map = readMap()
  const current = map[key] ?? []
  if (!trimmed) return current
  const next =
    current[current.length - 1] === trimmed
      ? current
      : [...current, trimmed].slice(-MAX_INPUT_HISTORY)
  map[key] = next
  try {
    localStorage.setItem(INPUT_HISTORY_STORAGE_KEY, JSON.stringify(map))
  } catch {
    // Storage can be blocked; history stays in memory for this session.
  }
  return next
}
