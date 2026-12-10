/** Renders the newest toast and clears it after a short delay. */
import { useEffect, useRef, useState } from 'react'
import { subscribeToast } from '../lib/toast'

export function Toaster() {
  const [message, setMessage] = useState<string | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(
    () =>
      subscribeToast((next) => {
        setMessage(next)
        if (timerRef.current !== null) window.clearTimeout(timerRef.current)
        timerRef.current = window.setTimeout(() => setMessage(null), 1500)
      }),
    [],
  )

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    },
    [],
  )

  if (!message) return null
  return (
    <div className="toast" role="status" aria-live="polite">
      {message}
    </div>
  )
}
