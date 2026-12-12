/** Edit the model and instruction used by the Enhance rewrite. */
import { useEffect, useState } from 'react'
import { getEnhanceSettings, resetEnhanceSettings, updateEnhanceSettings } from '../api/settings'
import { listModels } from '../api/models'
import type { ModelOption } from '../api/models'

const inputClass =
  'w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm'
const fieldStyle = {
  borderColor: 'var(--edge)',
  backgroundColor: 'var(--bg)',
  color: 'var(--ink)',
} as const

export function EnhanceSettings() {
  const [model, setModel] = useState('')
  const [prompt, setPrompt] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [models, setModels] = useState<ModelOption[] | null>(null)

  useEffect(() => {
    let cancelled = false
    void getEnhanceSettings()
      .then((values) => {
        if (cancelled) return
        setModel(values.model)
        setPrompt(values.prompt)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load settings')
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  // Load the model catalog; null = unavailable, fall back to text input.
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

  function edit(setter: (value: string) => void, value: string) {
    setter(value)
    setStatus(null)
    setError(null)
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError(null)
    setStatus(null)
    try {
      const saved = await updateEnhanceSettings({ model, prompt })
      setModel(saved.model)
      setPrompt(saved.prompt)
      setStatus('Saved')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save settings')
    } finally {
      setSaving(false)
    }
  }

  async function reset() {
    setSaving(true)
    setError(null)
    setStatus(null)
    try {
      const values = await resetEnhanceSettings()
      setModel(values.model)
      setPrompt(values.prompt)
      setStatus('Reset to defaults')
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not reset settings')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="flex flex-col gap-[var(--space-2)]" onSubmit={save}>
      <label className="flex flex-col gap-[var(--space-1)] text-xs" style={{ color: 'var(--ink-muted)' }}>
        Enhance model
        {models ? (
          <select
            className={inputClass}
            style={fieldStyle}
            value={model}
            onChange={(event) => edit(setModel, event.target.value)}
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
            className={inputClass}
            style={fieldStyle}
            value={model}
            onChange={(event) => edit(setModel, event.target.value)}
            placeholder="provider/model"
          />
        )}
      </label>

      <label className="flex flex-col gap-[var(--space-1)] text-xs" style={{ color: 'var(--ink-muted)' }}>
        Enhance instruction
        <textarea
          className={inputClass}
          style={fieldStyle}
          rows={4}
          value={prompt}
          onChange={(event) => edit(setPrompt, event.target.value)}
        />
      </label>

      <div className="flex items-center gap-[var(--space-2)]">
        <button
          type="submit"
          disabled={saving}
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs disabled:opacity-50"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          onClick={reset}
          disabled={saving}
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs disabled:opacity-50"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
        >
          Reset to defaults
        </button>
        {status && (
          <span role="status" className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            {status}
          </span>
        )}
        {error && (
          <span role="alert" className="text-xs" style={{ color: 'var(--accent)' }}>
            {error}
          </span>
        )}
      </div>
    </form>
  )
}
