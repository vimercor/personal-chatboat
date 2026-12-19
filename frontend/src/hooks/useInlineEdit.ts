/** In-place rename state shared by the header title and project label. */
import { useRef, useState } from 'react'

export interface InlineEditState {
  editing: boolean
  draft: string
  error: string | null
  start: () => void
  cancel: () => void
  change: (value: string) => void
  commit: () => Promise<void>
}

export function useInlineEdit(
  value: string,
  onSave?: (next: string) => void | Promise<void>,
): InlineEditState {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)

  function start() {
    setDraft(value)
    setError(null)
    setEditing(true)
  }

  function cancel() {
    setDraft(value)
    setError(null)
    setEditing(false)
  }

  function change(next: string) {
    setDraft(next)
  }

  async function commit() {
    if (busy.current || !onSave) return
    const next = draft.trim()
    if (!next) return
    if (next === value) {
      setEditing(false)
      setError(null)
      return
    }
    busy.current = true
    setEditing(false)
    try {
      await onSave(next)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.')
      setEditing(true)
    } finally {
      busy.current = false
    }
  }

  return { editing, draft, error, start, cancel, change, commit }
}
