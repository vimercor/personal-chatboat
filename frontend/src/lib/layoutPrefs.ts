/** Desktop layout preferences that do not belong on the server. */

export const SIDEBAR_COLLAPSED_KEY = 'chatbot.sidebarCollapsed'

export function readSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
  } catch {
    return false
  }
}

export function writeSidebarCollapsed(value: boolean): void {
  try {
    if (value) localStorage.setItem(SIDEBAR_COLLAPSED_KEY, '1')
    else localStorage.removeItem(SIDEBAR_COLLAPSED_KEY)
  } catch {
    // Storage can be blocked; the in-memory choice still applies.
  }
}
