/** Shared clipboard copy with a short "Copied!" feedback window. */
import { useCallback, useRef, useState } from 'react'

export function useCopy(): { copy: (text: string) => Promise<void>; copied: boolean } {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | null>(null)

  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard unavailable (permissions/insecure context); no feedback.
    }
  }, [])

  return { copy, copied }
}
