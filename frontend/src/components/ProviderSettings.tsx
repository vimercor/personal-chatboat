/** View and replace the provider API key used for chat and Enhance. */
import { useEffect, useState } from 'react'
import { getProvider, removeProviderKey, saveProviderKey } from '../api/settings'
import type { ProviderStatus } from '../api/settings'

const inputClass =
  'w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm'
const fieldStyle = {
  borderColor: 'var(--edge)',
  backgroundColor: 'var(--bg)',
  color: 'var(--ink)',
} as const

export function ProviderSettings() {
  const [status, setStatus] = useState<ProviderStatus | null>(null)
  const [key, setKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [warning, setWarning] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const reloadWarning = (what: string) =>
    `${what}, but OpenCode did not reload. Retry in a moment; if it persists ` +
    'run `systemctl --user restart opencode.service`.'

  useEffect(() => {
    let cancelled = false
    void getProvider()
      .then((value) => {
        if (!cancelled) setStatus(value)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load provider')
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function save(event: React.FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    setWarning(null)
    try {
      const value = await saveProviderKey(key.trim())
      setStatus(value)
      setKey('')
      if (value.opencode_reloaded === false) {
        setWarning(reloadWarning('Key saved'))
      } else {
        setNotice('Saved')
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save the key')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    setError(null)
    setNotice(null)
    setWarning(null)
    try {
      const value = await removeProviderKey()
      setStatus(value)
      if (value.opencode_reloaded === false) {
        setWarning(reloadWarning('Key cleared'))
      } else {
        setNotice('Key removed')
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not remove the key')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="flex flex-col gap-[var(--space-2)]" onSubmit={save}>
      <dl className="grid grid-cols-[max-content_1fr] gap-x-[var(--space-3)] gap-y-[var(--space-1)] text-sm">
        <dt style={{ color: 'var(--ink-muted)' }}>Base URL</dt>
        <dd className="truncate" style={{ color: 'var(--ink)' }}>
          {status?.base_url ?? '—'}
        </dd>
        <dt style={{ color: 'var(--ink-muted)' }}>Status</dt>
        <dd style={{ color: 'var(--ink)' }}>
          {status === null
            ? 'Loading…'
            : status.configured
              ? `Configured (${status.hint})`
              : 'Not configured'}
        </dd>
      </dl>

      <label
        className="flex flex-col gap-[var(--space-1)] text-xs"
        style={{ color: 'var(--ink-muted)' }}
      >
        API key
        <input
          className={inputClass}
          style={fieldStyle}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(event) => {
            setKey(event.target.value)
            setNotice(null)
            setError(null)
            setWarning(null)
          }}
          placeholder="Paste the provider API key"
        />
      </label>

      <div className="flex items-center gap-[var(--space-2)]">
        <button
          type="submit"
          disabled={busy || key.trim().length === 0}
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs disabled:opacity-50"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
        >
          {busy ? 'Testing…' : 'Save & test'}
        </button>
        <button
          type="button"
          onClick={remove}
          disabled={busy || !status?.configured}
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs disabled:opacity-50"
          style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
        >
          Remove key
        </button>
        {notice && (
          <span role="status" className="text-xs" style={{ color: 'var(--ink-muted)' }}>
            {notice}
          </span>
        )}
        {warning && (
          <span role="status" className="text-xs" style={{ color: 'var(--accent)' }}>
            {warning}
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
