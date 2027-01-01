/** Summary card for a chat agent: avatar, name, model, and metadata. */
import type { Agent } from '../types'

export type AgentCardVariant = 'full' | 'compact'

function initialOf(name: string): string {
  return name.trim().charAt(0).toUpperCase()
}

function providerOf(model: string): string | null {
  if (!model.includes('/')) return null
  const provider = model.split('/')[0].trim()
  return provider || null
}

function formatTemperature(value: number): string {
  return Number.isFinite(value) ? String(value) : '—'
}

export function AgentCard({
  agent,
  variant = 'full',
}: {
  agent: Agent
  variant?: AgentCardVariant
}) {
  const compact = variant === 'compact'
  const model = agent.model.trim()
  const provider = providerOf(model)
  const memoryKey = agent.memory_key?.trim() ?? ''

  return (
    <span
      data-variant={variant}
      className={
        compact
          ? 'flex w-full min-w-0 items-center gap-[var(--space-2)]'
          : 'flex w-full min-w-0 items-center gap-[var(--space-3)] rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)]'
      }
      style={
        compact
          ? undefined
          : { borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }
      }
    >
      <span
        aria-hidden="true"
        data-testid="agent-avatar"
        className={
          'flex shrink-0 items-center justify-center rounded-full font-semibold ' +
          (compact ? 'h-7 w-7 text-xs' : 'h-10 w-10 text-base')
        }
        style={{
          backgroundColor: 'var(--accent-soft)',
          color: 'var(--accent)',
        }}
      >
        {initialOf(agent.name)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex min-w-0 items-center gap-[var(--space-2)]">
          <span
            className={
              'truncate text-sm ' + (compact ? '' : 'font-medium')
            }
            style={{ color: 'var(--ink)' }}
          >
            {agent.name}
          </span>
          {provider && (
            <span
              data-testid="agent-provider-pill"
              className="shrink-0 rounded-full border px-[var(--space-2)] py-[0.05rem] text-[0.65rem] leading-tight"
              style={{
                borderColor: 'var(--edge)',
                backgroundColor: 'var(--sidebar)',
                color: 'var(--ink-muted)',
              }}
            >
              {provider}
            </span>
          )}
        </span>
        {model && (
          <span
            className={
              'truncate font-mono ' +
              (compact ? 'text-[0.7rem]' : 'text-xs')
            }
            style={{ color: 'var(--ink-faint)' }}
          >
            {model}
          </span>
        )}
        {!compact && (
          <span className="mt-[var(--space-1)] flex flex-wrap items-center gap-x-[var(--space-3)] gap-y-[var(--space-1)] text-xs">
            <span style={{ color: 'var(--ink-muted)' }}>
              temperature {formatTemperature(agent.temperature)}
            </span>
            {memoryKey && (
              <span
                className="min-w-0 truncate"
                style={{ color: 'var(--ink-muted)' }}
              >
                memory key{' '}
                <code className="font-mono" style={{ color: 'var(--ink)' }}>
                  {memoryKey}
                </code>
              </span>
            )}
          </span>
        )}
      </span>
    </span>
  )
}
