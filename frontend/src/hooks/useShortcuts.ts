/** App-level keyboard shortcuts, disabled while a dialog owns the screen. */
import { useEffect } from 'react'

export interface ShortcutHandlers {
  onSearch: () => void
  onNewChat: () => void
  onHelp: () => void
  /** Toggles the code pane; omitted outside OpenCode sessions. */
  onToggleEditor?: () => void
}

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.isContentEditable
  )
}

export function useShortcuts(
  handlers: ShortcutHandlers,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) return
    function onKey(event: KeyboardEvent) {
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        handlers.onSearch()
        return
      }
      if (mod && event.shiftKey && event.key.toLowerCase() === 'e') {
        if (handlers.onToggleEditor) {
          event.preventDefault()
          handlers.onToggleEditor()
        }
        return
      }
      if (event.altKey && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        handlers.onNewChat()
        return
      }
      if (event.key === '?' && !isEditable(event.target)) {
        event.preventDefault()
        handlers.onHelp()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled, handlers])
}
