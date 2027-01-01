/** Edit the chatbot's own OpenCode agents: prompt, model, variant, rules. */
import { useEffect, useMemo, useState } from 'react'
import {
  getOpenCodeAgents,
  getOpenCodeModels,
  resetOpenCodeAgent,
  updateOpenCodeAgent,
} from '../api/opencode'
import type { OpenCodeAgent, OpenCodeModel, PermissionRule } from '../api/opencode'
import { OpenCodeAgentCard } from './OpenCodeAgentCard'

const inputClass =
  'w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm'
const fieldStyle = {
  borderColor: 'var(--edge)',
  backgroundColor: 'var(--bg)',
  color: 'var(--ink)',
} as const

export function OpenCodeAgentPanel() {
  const [agents, setAgents] = useState<OpenCodeAgent[]>([])
  const [models, setModels] = useState<OpenCodeModel[]>([])
  const [loading, setLoading] = useState(true)
  const [draft, setDraft] = useState<OpenCodeAgent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    void Promise.all([getOpenCodeAgents(), getOpenCodeModels()])
      .then(([agentList, modelList]) => {
        if (cancelled) return
        setAgents(agentList.agents)
        setModels(modelList.models)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load agents')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const variants = useMemo(
    () => models.find((item) => item.id === draft?.model)?.variants ?? [],
    [draft?.model, models],
  )

  function patch(changes: Partial<OpenCodeAgent>) {
    setDraft((current) => (current ? { ...current, ...changes } : current))
    setStatus(null)
  }

  function editAgent(agent: OpenCodeAgent) {
    setDraft(agent)
    setStatus(null)
    setError(null)
  }

  function backToList() {
    setDraft(null)
    setStatus(null)
    setError(null)
  }

  function updateRule(index: number, changes: Partial<PermissionRule>) {
    if (!draft) return
    const permissions = draft.permissions.map((rule, i) =>
      i === index ? { ...rule, ...changes } : rule,
    )
    patch({ permissions })
  }

  function addRule() {
    if (!draft) return
    patch({
      permissions: [
        ...draft.permissions,
        { action: '*', resource: '*', effect: 'allow' },
      ],
    })
  }

  function removeRule(index: number) {
    if (!draft) return
    patch({ permissions: draft.permissions.filter((_, i) => i !== index) })
  }

  async function reset() {
    if (!draft) return
    if (!window.confirm(`Reset ${draft.name} from its OpenCode source agent?`)) return
    setSaving(true)
    setError(null)
    setStatus(null)
    try {
      const restored = await resetOpenCodeAgent(draft.name)
      setAgents((current) =>
        current.map((agent) => (agent.name === restored.name ? restored : agent)),
      )
      setDraft(restored)
      setStatus('Reset from source')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed')
    } finally {
      setSaving(false)
    }
  }

  async function save() {
    if (!draft) return
    setSaving(true)
    setError(null)
    setStatus(null)
    try {
      const saved = await updateOpenCodeAgent(draft.name, {
        description: draft.description,
        system: draft.system,
        model: draft.model,
        variant: draft.variant,
        permissions: draft.permissions,
        steps: draft.steps,
      })
      setAgents((current) =>
        current.map((agent) => (agent.name === saved.name ? saved : agent)),
      )
      setDraft(saved)
      setStatus('Saved')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <p className="text-sm" style={{ color: 'var(--ink-faint)' }}>
        Loading agents…
      </p>
    )
  }

  if (agents.length === 0) {
    return (
      <p
        role={error ? 'alert' : undefined}
        className="text-sm"
        style={{ color: error ? 'var(--accent)' : 'var(--ink-faint)' }}
      >
        {error ?? 'No OpenCode agents yet. Run the seed script to create them.'}
      </p>
    )
  }

  if (!draft) {
    return (
      <ul>
        {agents.map((agent) => (
          <li
            key={agent.name}
            className="list-row group flex items-center gap-[var(--space-2)] px-[var(--space-2)] py-[var(--space-2)]"
          >
            <div className="min-w-0 flex-1">
              <OpenCodeAgentCard agent={agent} />
            </div>
            <button
              type="button"
              aria-label={`Edit OpenCode agent ${agent.name}`}
              className="rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs"
              style={{ color: 'var(--ink-muted)' }}
              onClick={() => editAgent(agent)}
            >
              Edit
            </button>
          </li>
        ))}
      </ul>
    )
  }

  return (
    <div className="flex flex-col gap-[var(--space-2)]">
      <div className="flex items-center justify-between gap-[var(--space-2)]">
        <span
          className="truncate text-sm font-medium"
          style={{ color: 'var(--ink)' }}
        >
          {draft.name}
        </span>
        <button type="button" className="shell-button" onClick={backToList}>
          Back
        </button>
      </div>

      <label className="flex flex-col gap-[var(--space-1)] text-sm" style={{ color: 'var(--ink)' }}>
            Description
            <input
              aria-label="Agent description"
              className={inputClass}
              style={fieldStyle}
              value={draft.description}
              onChange={(event) => patch({ description: event.target.value })}
            />
          </label>

          <div className="flex flex-wrap gap-[var(--space-2)]">
            <label className="flex flex-1 flex-col gap-[var(--space-1)] text-sm" style={{ color: 'var(--ink)' }}>
              Model
              <select
                aria-label="Agent model"
                className={inputClass}
                style={fieldStyle}
                value={draft.model}
                onChange={(event) => patch({ model: event.target.value, variant: null })}
              >
                {!models.some((item) => item.id === draft.model) && (
                  <option value={draft.model}>{draft.model}</option>
                )}
                {models.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.providerID})
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-[var(--space-1)] text-sm" style={{ color: 'var(--ink)' }}>
              Variant
              <select
                aria-label="Agent variant"
                className={inputClass}
                style={fieldStyle}
                value={draft.variant ?? ''}
                disabled={variants.length === 0}
                onChange={(event) => patch({ variant: event.target.value || null })}
              >
                <option value="">Default</option>
                {variants.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-[var(--space-1)] text-sm" style={{ color: 'var(--ink)' }}>
              Steps
              <input
                aria-label="Agent steps"
                type="number"
                min={1}
                className={inputClass}
                style={fieldStyle}
                value={draft.steps ?? ''}
                onChange={(event) =>
                  patch({ steps: event.target.value ? Number(event.target.value) : null })
                }
              />
            </label>
          </div>

          <label className="flex flex-col gap-[var(--space-1)] text-sm" style={{ color: 'var(--ink)' }}>
            System prompt
            <textarea
              aria-label="Agent system prompt"
              className={`${inputClass} resize-y`}
              style={fieldStyle}
              rows={10}
              value={draft.system}
              onChange={(event) => patch({ system: event.target.value })}
            />
          </label>

          <div>
            <div className="mb-[var(--space-1)] flex items-center justify-between">
              <span className="text-sm" style={{ color: 'var(--ink)' }}>
                Permissions
              </span>
              <button
                type="button"
                className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
                style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
                onClick={addRule}
              >
                + Add rule
              </button>
            </div>
            <ul className="flex flex-col gap-[var(--space-1)]">
              {draft.permissions.map((rule, index) => (
                <li key={index} className="flex flex-wrap items-center gap-[var(--space-1)]">
                  <input
                    aria-label={`Rule ${index + 1} action`}
                    className={`${inputClass} max-w-[140px]`}
                    style={fieldStyle}
                    value={rule.action}
                    onChange={(event) => updateRule(index, { action: event.target.value })}
                  />
                  <input
                    aria-label={`Rule ${index + 1} resource`}
                    className={`${inputClass} flex-1`}
                    style={fieldStyle}
                    value={rule.resource}
                    onChange={(event) => updateRule(index, { resource: event.target.value })}
                  />
                  <select
                    aria-label={`Rule ${index + 1} effect`}
                    className={inputClass}
                    style={fieldStyle}
                    value={rule.effect}
                    onChange={(event) =>
                      updateRule(index, {
                        effect: event.target.value as PermissionRule['effect'],
                      })
                    }
                  >
                    <option value="allow">allow</option>
                    <option value="ask">ask</option>
                    <option value="deny">deny</option>
                  </select>
                  <button
                    type="button"
                    aria-label={`Remove rule ${index + 1}`}
                    className="px-[var(--space-1)] text-xs"
                    style={{ color: 'var(--ink-muted)' }}
                    onClick={() => removeRule(index)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {error && (
            <p role="alert" className="text-sm" style={{ color: 'var(--accent)' }}>
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-[var(--space-2)]">
            {status && (
              <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                {status}
              </span>
            )}
            <button
              type="button"
              disabled={saving}
              className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm disabled:opacity-50"
              style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
              onClick={() => void reset()}
            >
              Reset from source
            </button>
            <button
              type="button"
              disabled={saving}
              className="rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-1)] text-sm font-medium disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
              onClick={() => void save()}
            >
              {saving ? 'Saving…' : 'Save agent'}
            </button>
          </div>
    </div>
  )
}
