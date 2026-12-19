export interface CodeTabsState {
  open: string[]
  active: string | null
}

const EMPTY: CodeTabsState = { open: [], active: null }

function key(threadId: number): string {
  return `chatbot.codeTabs.${threadId}`
}

export function readCodeTabs(threadId: number): CodeTabsState {
  try {
    const raw = localStorage.getItem(key(threadId))
    if (!raw) return { ...EMPTY }
    const parsed = JSON.parse(raw) as Partial<CodeTabsState>
    const open = Array.isArray(parsed.open)
      ? [
          ...new Set(
            parsed.open.filter((item): item is string => typeof item === 'string'),
          ),
        ]
      : []
    const active =
      typeof parsed.active === 'string' && open.includes(parsed.active)
        ? parsed.active
        : null
    return { open, active }
  } catch {
    return { ...EMPTY }
  }
}

export function writeCodeTabs(threadId: number, state: CodeTabsState): void {
  try {
    localStorage.setItem(key(threadId), JSON.stringify(state))
  } catch {
    // Storage can be blocked; the in-memory choice still applies.
  }
}
