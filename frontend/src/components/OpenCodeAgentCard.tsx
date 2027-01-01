/** Summary card for an OpenCode agent, matching the chat agent card visual language. */
import type { OpenCodeAgent } from '../api/opencode'

function initialOf(name: string): string {
  return name.trim().charAt(0).toUpperCase()
}

function providerOf(model: string): string | null {
  if (!model.includes('/')) return null
  const provider = model.split('/')[0].trim()
  return provider || null
}

export function OpenCodeAgentCard({ agent }: { agent: OpenCodeAgent }) {
  const model = agent.model.trim()
  const provider = providerOf(model)
  const description = agent.description.trim()

  return (
    <span
      data-testid="opencode-agent-card"
      className="flex w-full min-w-0 items-center gap-[var(--space-3)] rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)]"
      style={{
        borderColor: 'var(--edge)',
        backgroundColor: 'var(--surface)',
      }}
    >
      <span
        aria-hidden="true"
        data-testid="opencode-agent-avatar"
        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-base font-semibold"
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
            className="truncate text-sm font-medium"
            style={{ color: 'var(--ink)' }}
          >
            {agent.name}
          </span>
          {provider && (
            <span
              data-testid="opencode-agent-provider-pill"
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
            className="truncate font-mono text-xs"
            style={{ color: 'var(--ink-faint)' }}
          >
            {model}
          </span>
        )}
        {description && (
          <span
            className="truncate text-xs"
            style={{ color: 'var(--ink-muted)' }}
          >
            {description}
          </span>
        )}
        {(agent.steps != null || agent.variant) && (
          <span className="mt-[var(--space-1)] flex flex-wrap items-center gap-x-[var(--space-3)] gap-y-[var(--space-1)] text-xs">
            {agent.steps != null && (
              <span style={{ color: 'var(--ink-muted)' }}>
                steps {agent.steps}
              </span>
            )}
            {agent.variant && (
              <span style={{ color: 'var(--ink-muted)' }}>
                variant {agent.variant}
              </span>
            )}
          </span>
        )}
      </span>
    </span>
  )
}
