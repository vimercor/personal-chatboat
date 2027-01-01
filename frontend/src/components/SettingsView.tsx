/** Settings: appearance, agents, provider, and OpenCode workspace roots. */
import type { FontSize } from '../lib/fontSize'
import type { ThemeId } from '../lib/themes'
import type { OpenCodeConfig } from '../api/opencode'
import type { Agent } from '../types'
import { AppearanceSettings } from './AppearanceSettings'
import { CompactionModelSettings } from './CompactionModelSettings'
import { EnhanceSettings } from './EnhanceSettings'
import { OpenCodeAgentPanel } from './OpenCodeAgentPanel'
import { ProviderSettings } from './ProviderSettings'
import { SuggestionsModelSettings } from './SuggestionsModelSettings'
import { WorkspaceRootsSettings } from './WorkspaceRootsSettings'
import { Breadcrumb } from './Breadcrumb'
import { PlusIcon } from './icons'

export interface SettingsViewProps {
  agents: Agent[]
  config: OpenCodeConfig | null
  onNewAgent: () => void
  onEditAgent: (agent: Agent) => void
  onDeleteAgent: (agent: Agent) => void | Promise<void>
  theme: ThemeId
  onThemeChange: (id: ThemeId) => void
  themeError?: string | null
  fontSize?: FontSize
  onFontSizeChange?: (id: FontSize) => void
  /** Navigates back to Home from the Settings breadcrumb. */
  onHome?: () => void
}

function Section({
  title,
  action,
  children,
}: {
  title: string
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-[var(--space-2)] border-b border-[var(--edge)] pb-[var(--space-4)] last:border-b-0 last:pb-0">
      <div className="flex items-center justify-between gap-[var(--space-2)]">
        <h2 className="section-label">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

export function SettingsView({
  agents,
  config,
  onNewAgent,
  onEditAgent,
  onDeleteAgent,
  theme,
  onThemeChange,
  themeError,
  fontSize,
  onFontSizeChange,
  onHome,
}: SettingsViewProps) {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto flex w-full max-w-[945px] flex-col gap-[var(--space-4)] px-[var(--space-6)] py-[var(--space-6)] max-md:px-[var(--space-3)]">
        <Breadcrumb
          items={[{ label: 'Home', onClick: onHome }, { label: 'Settings' }]}
        />

        <Section title="Appearance">
          <AppearanceSettings
            theme={theme}
            onChange={onThemeChange}
            fontSize={fontSize}
            onFontSizeChange={onFontSizeChange}
            error={themeError}
          />
        </Section>

        <Section title="Provider">
          <ProviderSettings />
        </Section>

        <Section
          title="Agents"
          action={
            <button
              type="button"
              className="shell-button"
              onClick={onNewAgent}
            >
              <PlusIcon />
              <span>New agent</span>
            </button>
          }
        >
          <ul>
            {agents.map((agent) => (
              <li
                key={agent.id}
                className="list-row group flex items-center gap-[var(--space-2)] px-[var(--space-2)] py-[var(--space-2)]"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm" style={{ color: 'var(--ink)' }}>
                    {agent.name}
                  </p>
                  <p className="truncate text-xs" style={{ color: 'var(--ink-faint)' }}>
                    {agent.model}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label={`Edit agent ${agent.name}`}
                  className="rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                  onClick={() => onEditAgent(agent)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  aria-label={`Delete agent ${agent.name}`}
                  className="rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                  onClick={() => {
                    if (window.confirm(`Delete agent "${agent.name}"?`)) {
                      void onDeleteAgent(agent)
                    }
                  }}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="OpenCode workspace">
          <dl className="grid grid-cols-[max-content_1fr] gap-x-[var(--space-3)] gap-y-[var(--space-1)] text-sm">
            <dt style={{ color: 'var(--ink-muted)' }}>Default</dt>
            <dd className="truncate" style={{ color: 'var(--ink)' }}>
              {config?.default_workspace ?? config?.workspace ?? '—'}
            </dd>
            <dt style={{ color: 'var(--ink-muted)' }}>Allowed roots</dt>
            <dd className="min-w-0" style={{ color: 'var(--ink)' }}>
              {config?.allowed_roots && config.allowed_roots.length > 0 ? (
                <ul>
                  {config.allowed_roots.map((root) => (
                    <li key={root} className="truncate">
                      {root}
                    </li>
                  ))}
                </ul>
              ) : (
                '—'
              )}
            </dd>
          </dl>
        </Section>

        <Section title="Workspace folders">
          <WorkspaceRootsSettings />
        </Section>

        <Section title="OpenCode agents">
          <OpenCodeAgentPanel />
        </Section>

        <Section title="Enhance">
          <EnhanceSettings />
        </Section>

        <Section title="Compaction">
          <CompactionModelSettings />
        </Section>

        <Section title="Follow-up suggestions">
          <SuggestionsModelSettings />
        </Section>
      </div>
    </main>
  )
}
