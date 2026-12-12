/** User text-size preference, applied as a root data attribute. */

export const FONT_SIZES = ['compact', 'comfortable', 'large'] as const

export type FontSize = (typeof FONT_SIZES)[number]

export const DEFAULT_FONT_SIZE: FontSize = 'comfortable'
export const FONT_SIZE_STORAGE_KEY = 'chatbot.fontSize'

export function isFontSize(value: unknown): value is FontSize {
  return (
    typeof value === 'string' &&
    (FONT_SIZES as readonly string[]).includes(value)
  )
}

export function cacheFontSize(id: FontSize): void {
  try {
    localStorage.setItem(FONT_SIZE_STORAGE_KEY, id)
  } catch {
    // Storage can be blocked; the in-memory choice still applies.
  }
}

export function readFontSize(): FontSize {
  try {
    const stored = localStorage.getItem(FONT_SIZE_STORAGE_KEY)
    return isFontSize(stored) ? stored : DEFAULT_FONT_SIZE
  } catch {
    return DEFAULT_FONT_SIZE
  }
}

export function applyFontSize(
  id: FontSize,
  root: HTMLElement = document.documentElement,
): void {
  const safe: FontSize = isFontSize(id) ? id : DEFAULT_FONT_SIZE
  root.dataset.fontSize = safe
  cacheFontSize(safe)
}
