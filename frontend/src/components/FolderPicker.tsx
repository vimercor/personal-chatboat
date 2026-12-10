/** Filesystem folder browser: navigate allowed roots, create folders, select one. */
import { useEffect, useRef, useState } from 'react'
import { createFolder, listFolders } from '../api/opencode'
import type { FolderListing } from '../api/opencode'
import { useDialogFocus } from '../hooks/useDialogFocus'

export interface FolderPickerProps {
  /** Dialog heading, e.g. "Open project" or "Choose workspace". */
  title?: string
  /** Folder shown first; defaults to the backend's first allowed root. */
  initialPath?: string
  onSelect: (path: string) => void
  onClose: () => void
}

interface Crumb {
  label: string
  path: string
}

/** The allowed root containing *path*, if any. */
function rootFor(path: string, roots: string[]): string | null {
  return (
    roots.find(
      (root) => path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`),
    ) ?? null
  )
}

/** Build clickable breadcrumb segments starting at the containing root. */
function breadcrumbs(path: string, roots: string[]): Crumb[] {
  const root = rootFor(path, roots)
  const base = root ?? ''
  const relative = (root ? path.slice(root.length) : path).replace(/^\/+/, '')
  const parts = relative.split('/').filter(Boolean)
  const crumbs: Crumb[] = []
  if (root) {
    crumbs.push({
      label: root.split('/').filter(Boolean).pop() ?? root,
      path: root,
    })
  }
  parts.forEach((label, index) => {
    crumbs.push({
      label,
      path: `${base}/${parts.slice(0, index + 1).join('/')}`,
    })
  })
  return crumbs
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

export function FolderPicker({
  title = 'Choose folder',
  initialPath,
  onSelect,
  onClose,
}: FolderPickerProps) {
  const [listing, setListing] = useState<FolderListing | null>(null)
  const [pathInput, setPathInput] = useState(initialPath ?? '')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, true, onClose)

  async function navigate(path?: string) {
    setLoading(true)
    setError(null)
    try {
      const next = await listFolders(path)
      setListing(next)
      setPathInput(next.path)
    } catch (err) {
      setError(errorMessage(err, 'Could not read folder'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void (async () => {
      setLoading(true)
      try {
        const next = await listFolders(initialPath)
        if (cancelled) return
        setListing(next)
        setPathInput(next.path)
        setError(null)
      } catch (err) {
        if (!cancelled) setError(errorMessage(err, 'Could not read folder'))
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [initialPath])

  async function handleCreate(event: React.FormEvent) {
    event.preventDefault()
    if (!listing || !newName.trim() || creating) return
    setCreating(true)
    setCreateError(null)
    try {
      const created = await createFolder(listing.path, newName.trim())
      setNewName('')
      await navigate(created.path)
    } catch (err) {
      setCreateError(errorMessage(err, 'Could not create folder'))
    } finally {
      setCreating(false)
    }
  }

  const crumbs = listing ? breadcrumbs(listing.path, listing.roots) : []

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-[var(--space-4)]"
      style={{ backgroundColor: 'var(--overlay)' }}
      role="presentation"
      onClick={(event) => {
        event.stopPropagation()
        onClose()
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex max-h-[90vh] w-full max-w-[560px] flex-col rounded-[var(--radius-md)] border p-[var(--space-4)]"
        style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-[var(--space-3)] flex items-center justify-between">
          <h2 className="text-base font-medium" style={{ color: 'var(--ink)' }}>
            {title}
          </h2>
          <button
            type="button"
            aria-label="Close folder picker"
            className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-sm"
            style={{ color: 'var(--ink-muted)' }}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <form
          className="mb-[var(--space-2)] flex gap-[var(--space-2)]"
          onSubmit={(event) => {
            event.preventDefault()
            void navigate(pathInput.trim() || undefined)
          }}
        >
          <input
            aria-label="Folder path"
            className="min-w-0 flex-1 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm"
            style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
            value={pathInput}
            placeholder="Type a folder path and press Enter"
            onChange={(event) => setPathInput(event.target.value)}
          />
          <button
            type="submit"
            className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
          >
            Go
          </button>
        </form>

        {listing && listing.roots.length > 0 && (
          <div className="mb-[var(--space-2)] flex flex-wrap gap-[var(--space-1)]">
            {listing.roots.map((root) => (
              <button
                key={root}
                type="button"
                title={root}
                className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
                style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
                onClick={() => void navigate(root)}
              >
                {root.split('/').filter(Boolean).pop() ?? root}
              </button>
            ))}
          </div>
        )}

        <nav
          aria-label="Breadcrumbs"
          className="mb-[var(--space-2)] flex flex-wrap items-center gap-[var(--space-1)] text-xs"
          style={{ color: 'var(--ink-muted)' }}
        >
          {crumbs.map((crumb, index) => (
            <span key={crumb.path} className="flex items-center gap-[var(--space-1)]">
              {index > 0 && <span aria-hidden="true">›</span>}
              <button
                type="button"
                className="rounded-[var(--radius-sm)] px-[var(--space-1)]"
                style={{ color: 'var(--ink)' }}
                onClick={() => void navigate(crumb.path)}
              >
                {crumb.label}
              </button>
            </span>
          ))}
        </nav>

        <div
          className="min-h-[180px] flex-1 overflow-y-auto rounded-[var(--radius-sm)] border"
          style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
        >
          {listing?.parent && (
            <button
              type="button"
              aria-label="Go to parent folder"
              className="block w-full px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => void navigate(listing.parent ?? undefined)}
            >
              ↑ Parent folder
            </button>
          )}
          {loading && (
            <p className="px-[var(--space-2)] py-[var(--space-1)] text-sm" style={{ color: 'var(--ink-muted)' }}>
              Loading…
            </p>
          )}
          {!loading && listing && listing.entries.length === 0 && (
            <p className="px-[var(--space-2)] py-[var(--space-1)] text-sm" style={{ color: 'var(--ink-faint)' }}>
              No folders here.
            </p>
          )}
          <ul>
            {listing?.entries.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  aria-label={`Open folder ${entry.name}`}
                  className="block w-full truncate px-[var(--space-2)] py-[var(--space-1)] text-left text-sm hover:bg-[var(--accent-soft)]"
                  style={{ color: 'var(--ink)' }}
                  onClick={() => void navigate(entry.path)}
                >
                  {entry.name}
                </button>
              </li>
            ))}
          </ul>
        </div>

        <form
          className="mt-[var(--space-2)] flex gap-[var(--space-2)]"
          onSubmit={(event) => void handleCreate(event)}
        >
          <input
            aria-label="New folder name"
            className="min-w-0 flex-1 rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm"
            style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
            value={newName}
            placeholder="New folder name"
            onChange={(event) => setNewName(event.target.value)}
          />
          <button
            type="submit"
            disabled={creating || !newName.trim() || !listing}
            className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm disabled:opacity-40"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
          >
            {creating ? 'Creating…' : 'New folder'}
          </button>
        </form>

        {(error || createError) && (
          <p role="alert" className="mt-[var(--space-1)] text-sm" style={{ color: 'var(--accent)' }}>
            {createError ?? error}
          </p>
        )}

        <div className="mt-[var(--space-3)] flex justify-end gap-[var(--space-2)]">
          <button
            type="button"
            className="rounded-[var(--radius-sm)] border px-[var(--space-3)] py-[var(--space-1)] text-sm"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!listing}
            className="rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-1)] text-sm disabled:opacity-40"
            style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
            onClick={() => listing && onSelect(listing.path)}
          >
            Select folder
          </button>
        </div>
      </div>
    </div>
  )
}
