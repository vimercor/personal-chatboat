/** Escape stops an active run unless a dialog owns the key or a control handled it. */
import { useEffect } from 'react'

export function useEscapeStop(
  active: boolean,
  onStop: () => void,
  blocked = false,
): void {
  useEffect(() => {
    if (!active) return
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || blocked || event.defaultPrevented) return
      onStop()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, blocked, onStop])
}
