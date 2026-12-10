/** Per-conversation composer drafts, cached in localStorage. */

export const DRAFTS_STORAGE_KEY = 'chatbot.drafts'

export type DraftMap = Record<string, string>

function sanitize(value: unknown): DraftMap {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const drafts: DraftMap = {}
  for (const [threadId, text] of Object.entries(value as Record<string, unknown>)) {
    if (typeof text === 'string' && text.length > 0) drafts[threadId] = text
  }
  return drafts
}

export function readDrafts(): DraftMap {
  try {
    const raw = localStorage.getItem(DRAFTS_STORAGE_KEY)
    return raw ? sanitize(JSON.parse(raw)) : {}
  } catch {
    return {}
  }
}

export function writeDrafts(drafts: DraftMap): void {
  try {
    const clean = sanitize(drafts)
    if (Object.keys(clean).length === 0) {
      localStorage.removeItem(DRAFTS_STORAGE_KEY)
    } else {
      localStorage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(clean))
    }
  } catch {
    // Storage can be blocked; drafts stay in memory for this session.
  }
}

export function setDraft(
  drafts: DraftMap,
  threadId: number,
  text: string,
): DraftMap {
  const key = String(threadId)
  const next = { ...drafts }
  if (text.length === 0) delete next[key]
  else next[key] = text
  return next
}

export function clearDraft(drafts: DraftMap, threadId: number): DraftMap {
  return setDraft(drafts, threadId, '')
}
