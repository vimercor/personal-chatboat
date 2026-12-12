/** Create an OpenCode-backed thread: choose agent and workspace folder. */
import { useEffect, useRef, useState } from 'react'
import { getOpenCodeConfig } from '../api/opencode'
import type { OpenCodeThreadInput } from '../api/opencode'
import { FolderPicker } from './FolderPicker'
import { useDialogFocus } from '../hooks/useDialogFocus'

export interface OpenCodeThreadModalProps {
  /** Preselected folder, e.g. the project currently filtered on home. */
  initialWorkspace?: string
  /** Folder to file the new session into, when the workspace still matches. */
  folderId?: number | null
  folderName?: string
  /** The selected project's path; a different workspace drops the folder. */
  folderProjectPath?: string
  onCreate: (input: OpenCodeThreadInput) => void | Promise<void>
  onClose: () => void
}

function comparablePath(path: string): string {
  return path.trim().replace(/\/+$/, '')
}

export function OpenCodeThreadModal({
  initialWorkspace,
  folderId = null,
  folderName,
  folderProjectPath,
  onCreate,
  onClose,
}: OpenCodeThreadModalProps) {
  const [agent, setAgent] = useState('ask-chat')
  const [agents, setAgents] = useState<string[]>(['ask-chat'])
  const [workspace, setWorkspace] = useState(initialWorkspace ?? '')
  const [folder, setFolder] = useState<number | null>(folderId)
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const dialogRef = useRef<HTMLFormElement>(null)
  useDialogFocus(dialogRef, true, onClose)

  // A folder only applies inside its own project. If the user browses to a
  // different workspace, drop it rather than relying on the server guard.
  useEffect(() => {
    if (
      folder !== null &&
      folderProjectPath !== undefined &&
      comparablePath(workspace) !== comparablePath(folderProjectPath)
    ) {
      setFolder(null)
    }
  }, [workspace, folder, folderProjectPath])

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
        ...(folder !== null ? { folder_id: folder } : {}),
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
      className="fixed inset-0 z-50 flex items-center justify-center px-[var(--space-4)]"
      style={{ backgroundColor: 'var(--overlay)' }}
      role="presentation"
      onClick={onClose}
    >
      <form
        ref={dialogRef}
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

        {folder !== null && folderName && (
          <div className="mb-[var(--space-2)] flex items-center gap-[var(--space-1)] text-xs">
            <span
              className="flex items-center gap-[var(--space-1)] rounded-[var(--radius-sm)] border px-[var(--space-2)]"
              style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
            >
              Folder: {folderName}
              <button
                type="button"
                aria-label="Remove folder"
                onClick={() => setFolder(null)}
              >
                ×
              </button>
            </span>
          </div>
        )}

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
            style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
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
