/** Edit the extra folders the OpenCode workspace picker may browse. */
import { useEffect, useState } from 'react'
import {
  getWorkspaceRoots,
  updateWorkspaceRoots,
  type WorkspaceRootsValues,
} from '../api/settings'

const inputClass =
  'w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm'
const fieldStyle = {
  borderColor: 'var(--edge)',
  backgroundColor: 'var(--bg)',
  color: 'var(--ink)',
} as const
const buttonClass =
  'rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs disabled:opacity-50'

export function WorkspaceRootsSettings() {
  const [roots, setRoots] = useState<string[]>([])
  const [allowed, setAllowed] = useState<string[]>([])
  const [workspace, setWorkspace] = useState('')
  const [input, setInput] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  function apply(values: WorkspaceRootsValues) {
    setRoots(values.roots)
    setAllowed(values.allowed)
    setWorkspace(values.workspace)
  }

  useEffect(() => {
    let cancelled = false
    void getWorkspaceRoots()
      .then((values) => {
        if (!cancelled) apply(values)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load folders')
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function persist(next: string[]): Promise<boolean> {
    setSaving(true)
    setError(null)
    try {
      apply(await updateWorkspaceRoots(next))
      return true
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save folders')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function add(event: React.FormEvent) {
    event.preventDefault()
    const value = input.trim()
    if (!value) return
    if (await persist([...roots, value])) setInput('')
  }

  function remove(root: string) {
    void persist(roots.filter((item) => item !== root))
  }

  const alwaysAllowed = [...allowed]
  if (workspace && !alwaysAllowed.includes(workspace)) {
    alwaysAllowed.push(workspace)
  }

  return (
    <div className="flex flex-col gap-[var(--space-3)]">
      <div className="flex flex-col gap-[var(--space-1)]">
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Extra folders
        </p>
        {roots.length === 0 ? (
          <p className="text-sm" style={{ color: 'var(--ink-faint)' }}>
            No folders added yet.
          </p>
        ) : (
          <ul>
            {roots.map((root) => (
              <li
                key={root}
                className="flex items-center gap-[var(--space-2)] py-[var(--space-1)]"
              >
                <span className="min-w-0 flex-1 truncate text-sm" style={{ color: 'var(--ink)' }}>
                  {root}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${root}`}
                  className="rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs disabled:opacity-50"
                  style={{ color: 'var(--ink-muted)' }}
                  disabled={saving}
                  onClick={() => remove(root)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form className="flex items-end gap-[var(--space-2)]" onSubmit={add}>
        <label
          className="flex min-w-0 flex-1 flex-col gap-[var(--space-1)] text-xs"
          style={{ color: 'var(--ink-muted)' }}
        >
          Add workspace folder
          <input
            className={inputClass}
            style={fieldStyle}
            value={input}
            onChange={(event) => {
              setInput(event.target.value)
              setError(null)
            }}
            placeholder="/run/media"
          />
        </label>
        <button
          type="submit"
          disabled={saving || !input.trim()}
          className={buttonClass}
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
        >
          {saving ? 'Saving…' : 'Add folder'}
        </button>
      </form>

      <div className="flex flex-col gap-[var(--space-1)]">
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Always allowed
        </p>
        <ul>
          {alwaysAllowed.map((root) => (
            <li key={root} className="truncate text-sm" style={{ color: 'var(--ink-faint)' }}>
              {root}
            </li>
          ))}
        </ul>
      </div>

      {error && (
        <span role="alert" className="text-xs" style={{ color: 'var(--accent)' }}>
          {error}
        </span>
      )}
    </div>
  )
}
