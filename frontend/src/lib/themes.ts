/** Built-in themes: ids, Settings preview swatches, and the apply helper. */

export const THEME_IDS = ['light', 'dark-warm', 'dark-neutral'] as const

export type ThemeId = (typeof THEME_IDS)[number]

export interface ThemeOption {
  id: ThemeId
  label: string
  /** bg, sidebar, surface, ink, accent — for the Settings preview only. */
  swatches: [string, string, string, string, string]
}

export const THEMES: readonly ThemeOption[] = [
  {
    id: 'light',
    label: 'Light',
    swatches: ['#faf7f2', '#f0ede6', '#ffffff', '#2b2b2e', '#9e5227'],
  },
  {
    id: 'dark-warm',
    label: 'Dark — warm',
    swatches: ['#1b1a18', '#141311', '#23211e', '#eae6df', '#e0915c'],
  },
  {
    id: 'dark-neutral',
    label: 'Dark — neutral',
    swatches: ['#17181a', '#101113', '#1f2124', '#e6e8ea', '#e0915c'],
  },
]

export const DEFAULT_THEME: ThemeId = 'light'
export const THEME_STORAGE_KEY = 'chatbot.theme'

export function isThemeId(value: unknown): value is ThemeId {
  return (
    typeof value === 'string' && (THEME_IDS as readonly string[]).includes(value)
  )
}

export function cacheTheme(id: ThemeId): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, id)
  } catch {
    // Storage can be blocked; the server value still applies.
  }
}

export function readCachedTheme(): ThemeId {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY)
    return isThemeId(stored) ? stored : DEFAULT_THEME
  } catch {
    return DEFAULT_THEME
  }
}

export function applyTheme(
  id: ThemeId,
  root: HTMLElement = document.documentElement,
): void {
  const safe: ThemeId = isThemeId(id) ? id : DEFAULT_THEME
  root.dataset.theme = safe
  cacheTheme(safe)
}
