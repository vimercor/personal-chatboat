import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Agent } from '../types'
import { ApiError } from '../api/client'
import { listModels } from '../api/models'
import type { ModelOption } from '../api/models'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { AgentCard } from './AgentCard'

export interface AgentModalProps {
  /** Existing agent to edit, or null to create a new one. */
  agent: Agent | null
  /** Called with the form values on save. */
  onSave: (input: {
    name: string
    system_prompt: string
    model: string
    temperature: number
  }) => void | Promise<void>
  /** Called when the user deletes the agent (edit mode only). */
  onDelete: () => void | Promise<void>
  onClose: () => void
}

/**
 * Create/edit dialog for agents: Name, System prompt, Model, Temperature.
 * Deleting an in-use agent is blocked by the backend (409); its `detail`
 * message is shown inline and the agent stays editable.
 */
export function AgentModal({
  agent,
  onSave,
  onDelete,
  onClose,
}: AgentModalProps) {
  const [name, setName] = useState(agent?.name ?? '')
  const [systemPrompt, setSystemPrompt] = useState(agent?.system_prompt ?? '')
  const [model, setModel] = useState(agent?.model ?? '')
  const [temperature, setTemperature] = useState(
    String(agent?.temperature ?? 0.7),
  )
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [models, setModels] = useState<ModelOption[] | null>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, true, onClose)

  // Load the provider's model catalog once; null = unavailable, fall back to text input.
  useEffect(() => {
    let cancelled = false
    listModels()
      .then((options) => {
        if (!cancelled) setModels(options.length > 0 ? options : null)
      })
      .catch(() => {
        if (!cancelled) setModels(null)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    if (!name.trim()) {
      setError('Name is required.')
      return
    }
    if (!model.trim()) {
      setError('Model is required — pick one from the list or type a provider/model ID.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      await onSave({
        name: name.trim(),
        system_prompt: systemPrompt,
        model: model.trim(),
        temperature: Number.parseFloat(temperature),
      })
      onClose()
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : 'Save failed',
      )
    } finally {
      setBusy(false)
    }
  }

  async function handleDelete() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await onDelete()
      onClose()
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.detail
          : err instanceof Error
            ? err.message
            : 'Delete failed',
      )
    } finally {
      setBusy(false)
    }
  }

  const preview: Agent = {
    id: agent?.id ?? 0,
    name: name.trim() || (agent ? 'Unnamed agent' : 'New agent'),
    system_prompt: systemPrompt,
    model: model.trim(),
    temperature: Number.parseFloat(temperature),
    memory_key: agent?.memory_key,
    created_at: agent?.created_at ?? '',
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-[var(--space-4)]"
      style={{ backgroundColor: 'var(--overlay)' }}
      onClick={onClose}
      role="presentation"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={agent ? `Edit agent ${agent.name}` : 'New agent'}
        className="w-full max-w-[440px] rounded-[var(--radius-lg)] border p-[var(--space-4)]"
        style={{
          backgroundColor: 'var(--surface)',
          borderColor: 'var(--edge)',
          color: 'var(--ink)',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="mb-[var(--space-3)] text-base font-medium">
          {agent ? 'Edit agent' : 'New agent'}
        </h2>
        <section
          aria-label="Agent preview"
          data-testid="agent-preview"
          className="mb-[var(--space-3)]"
        >
          <AgentCard agent={preview} variant="full" />
        </section>
        <form onSubmit={(event) => void handleSubmit(event)}>
          <label className="mb-[var(--space-2)] block text-sm">
            Name
            <input
              className="mt-[var(--space-1)] w-full rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
              style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label className="mb-[var(--space-2)] block text-sm">
            System prompt
            <textarea
              className="mt-[var(--space-1)] w-full resize-y rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
              style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
              rows={4}
              value={systemPrompt}
              onChange={(event) => setSystemPrompt(event.target.value)}
            />
          </label>
          <label className="mb-[var(--space-2)] block text-sm">
            Model
            {models ? (
              <select
                className="mt-[var(--space-1)] w-full rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
                style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
                value={model}
                onChange={(event) => setModel(event.target.value)}
              >
                {!model && <option value="">Choose a model…</option>}
                {!models.some((m) => m.id === model) && model && (
                  <option value={model}>{model}</option>
                )}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({m.id})
                  </option>
                ))}
              </select>
            ) : (
              <input
                className="mt-[var(--space-1)] w-full rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
                style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
                placeholder="provider/model"
                value={model}
                onChange={(event) => setModel(event.target.value)}
              />
            )}
          </label>
          <label className="mb-[var(--space-2)] block text-sm">
            Temperature
            <input
              type="number"
              step="0.1"
              min="0"
              max="2"
              className="mt-[var(--space-1)] w-full rounded-[var(--radius-md)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none focus:border-[var(--accent)]"
              style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--bg)' }}
              value={temperature}
              onChange={(event) => setTemperature(event.target.value)}
            />
          </label>
          {error && (
            <p
              className="mb-[var(--space-2)] text-xs"
              style={{ color: 'var(--accent)' }}
              role="alert"
            >
              {error}
            </p>
          )}
          <div className="flex items-center justify-end gap-[var(--space-2)]">
            {agent && (
              <button
                type="button"
                className="mr-auto rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-sm"
                style={{ color: 'var(--accent)' }}
                onClick={() => void handleDelete()}
                disabled={busy}
              >
                Delete
              </button>
            )}
            <button
              type="button"
              className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-sm"
              style={{ color: 'var(--ink-muted)' }}
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-1)] text-sm font-medium disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
              disabled={busy}
            >
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
