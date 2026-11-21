/** Create an OpenCode-backed thread: choose agent and workspace folder. */
import { useEffect, useState } from 'react'
import { getOpenCodeConfig } from '../api/opencode'
import type { OpenCodeThreadInput } from '../api/opencode'
import { FolderPicker } from './FolderPicker'

export interface OpenCodeThreadModalProps {
  /** Preselected folder, e.g. the project currently filtered on home. */
  initialWorkspace?: string
  onCreate: (input: OpenCodeThreadInput) => void | Promise<void>
  onClose: () => void
}

export function OpenCodeThreadModal({
  initialWorkspace,
  onCreate,
  onClose,
}: OpenCodeThreadModalProps) {
  const [agent, setAgent] = useState('ask-chat')
  const [agents, setAgents] = useState<string[]>(['ask-chat'])
  const [workspace, setWorkspace] = useState(initialWorkspace ?? '')
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)

  useEffect(() => {
    void (async () => {
      try {
        const config = await getOpenCodeConfig()
        setAgents(config.agents)
        setAgent(config.default_agent ?? config.agents[0] ?? 'ask-chat')
        if (!initialWorkspace) {
          setWorkspace(config.default_workspace ?? config.workspace)
        }
      } catch {
        // Keep defaults; the backend validates on submit.
      }
    })()
  }, [])

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError(null)
    try {
      await onCreate({
        agent,
        workspace: workspace.trim() || undefined,
        title: title.trim() || undefined,
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create thread')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-[var(--space-4)]"
      role="presentation"
      onClick={onClose}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label="New OpenCode thread"
        className="w-full max-w-[480px] rounded-[var(--radius-md)] border p-[var(--space-4)]"
        style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
        onClick={(event) => event.stopPropagation()}
        onSubmit={handleSubmit}
      >
        <h2 className="mb-[var(--space-3)] text-base font-medium" style={{ color: 'var(--ink)' }}>
          New OpenCode thread
        </h2>

        <label className="mb-[var(--space-2)] block text-sm" style={{ color: 'var(--ink)' }}>
          Agent
          <select
            className="mt-[var(--space-1)] w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
            style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
            value={agent}
            onChange={(event) => setAgent(event.target.value)}
          >
            {agents.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>

        <div className="mb-[var(--space-2)]">
          <span className="block text-sm" style={{ color: 'var(--ink)' }}>
            Workspace
          </span>
          <div className="mt-[var(--space-1)] flex gap-[var(--space-2)]">
            <input
              aria-label="Workspace"
              readOnly
              className="min-w-0 flex-1 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
              style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
              value={workspace}
              placeholder="Choose a folder"
            />
            <button
              type="button"
              className="shrink-0 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm"
              style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
              onClick={() => setPickerOpen(true)}
            >
              Browse…
            </button>
          </div>
        </div>

        <label className="mb-[var(--space-3)] block text-sm" style={{ color: 'var(--ink)' }}>
          Title
          <input
            className="mt-[var(--space-1)] w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)]"
            style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="OpenCode chat"
          />
        </label>

        {error && (
          <p role="alert" className="mb-[var(--space-2)] text-sm" style={{ color: 'var(--accent)' }}>
            {error}
          </p>
        )}

        <div className="flex justify-end gap-[var(--space-2)]">
          <button
            type="button"
            className="rounded-[var(--radius-sm)] border px-[var(--space-3)] py-[var(--space-1)] text-sm"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-1)] text-sm"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--surface)' }}
          >
            {saving ? 'Creating…' : 'Create'}
          </button>
        </div>
      </form>
      {pickerOpen && (
        <FolderPicker
          title="Choose workspace"
          initialPath={workspace || undefined}
          onSelect={(path) => {
            setWorkspace(path)
            setPickerOpen(false)
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}
    </div>
  )
}
