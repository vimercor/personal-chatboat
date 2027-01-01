/** Tabbed settings content: grouped sidebar tabs with inline agent editing. */
import { useState } from 'react'
import type { FontSize } from '../lib/fontSize'
import type { ThemeId } from '../lib/themes'
import type { OpenCodeConfig } from '../api/opencode'
import type { Agent } from '../types'
import { AppearanceSettings } from './AppearanceSettings'
import { AgentCard } from './AgentCard'
import { AgentForm, type AgentInput } from './AgentForm'
import { CompactionModelSettings } from './CompactionModelSettings'
import { EnhanceSettings } from './EnhanceSettings'
import { OpenCodeAgentPanel } from './OpenCodeAgentPanel'
import { ProviderSettings } from './ProviderSettings'
import { SuggestionsModelSettings } from './SuggestionsModelSettings'
import { WorkspaceRootsSettings } from './WorkspaceRootsSettings'
import { PlusIcon } from './icons'

export type SettingsTab = 'general' | 'agents' | 'workspace' | 'models'

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'agents', label: 'Agents' },
  { id: 'workspace', label: 'Workspace' },
  { id: 'models', label: 'Models' },
]

export interface SettingsViewProps {
  agents: Agent[]
  config: OpenCodeConfig | null
  onCreateAgent: (input: AgentInput) => void | Promise<void>
  onUpdateAgent: (agent: Agent, input: AgentInput) => void | Promise<void>
  onDeleteAgent: (agent: Agent) => void | Promise<void>
  theme: ThemeId
  onThemeChange: (id: ThemeId) => void
  themeError?: string | null
  fontSize?: FontSize
  onFontSizeChange?: (id: FontSize) => void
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
  onCreateAgent,
  onUpdateAgent,
  onDeleteAgent,
  theme,
  onThemeChange,
  themeError,
  fontSize,
  onFontSizeChange,
}: SettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>('general')
  const [editing, setEditing] = useState<{ agent: Agent | null } | null>(null)

  function selectTab(next: SettingsTab) {
    setTab(next)
    setEditing(null)
  }

  async function handleDeleteFromList(agent: Agent) {
    if (!window.confirm(`Delete agent "${agent.name}"?`)) return
    try {
      await onDeleteAgent(agent)
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Delete failed')
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col md:flex-row">
      <nav
        aria-label="Settings sections"
        className="flex shrink-0 gap-[var(--space-1)] overflow-x-auto border-b border-[var(--edge)] p-[var(--space-2)] md:w-48 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r"
      >
        {TABS.map((item) => {
          const active = item.id === tab
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              className="shrink-0 rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--ink-muted)',
              }}
              onClick={() => selectTab(item.id)}
            >
              {item.label}
            </button>
          )
        })}
      </nav>

      <div
        data-testid="settings-content"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex w-full flex-col gap-[var(--space-4)] px-[var(--space-5)] py-[var(--space-5)] max-md:px-[var(--space-3)]">
          {tab === 'general' && (
            <>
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
            </>
          )}

          {tab === 'agents' && (
            <>
              <Section
                title={
                  editing
                    ? editing.agent
                      ? 'Edit agent'
                      : 'New agent'
                    : 'Agents'
                }
                action={
                  editing ? (
                    <button
                      type="button"
                      className="shell-button"
                      onClick={() => setEditing(null)}
                    >
                      Back
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="shell-button"
                      onClick={() => setEditing({ agent: null })}
                    >
                      <PlusIcon />
                      <span>New agent</span>
                    </button>
                  )
                }
              >
                {editing ? (
                  <AgentForm
                    key={editing.agent?.id ?? 'new'}
                    agent={editing.agent}
                    onSave={(input) =>
                      editing.agent
                        ? onUpdateAgent(editing.agent, input)
                        : onCreateAgent(input)
                    }
                    onDelete={
                      editing.agent
                        ? () => onDeleteAgent(editing.agent as Agent)
                        : undefined
                    }
                    onClose={() => setEditing(null)}
                  />
                ) : (
                  <ul>
                    {agents.map((agent) => (
                      <li
                        key={agent.id}
                        className="list-row group flex items-center gap-[var(--space-2)] px-[var(--space-2)] py-[var(--space-2)]"
                      >
                        <div className="min-w-0 flex-1">
                          <AgentCard agent={agent} variant="full" />
                        </div>
                        <button
                          type="button"
                          aria-label={`Edit agent ${agent.name}`}
                          className="rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs"
                          style={{ color: 'var(--ink-muted)' }}
                          onClick={() => setEditing({ agent })}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          aria-label={`Delete agent ${agent.name}`}
                          className="rounded-[var(--radius-sm)] px-[var(--space-1)] text-xs"
                          style={{ color: 'var(--ink-muted)' }}
                          onClick={() => void handleDeleteFromList(agent)}
                        >
                          Delete
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Section>

              <Section title="OpenCode agents">
                <OpenCodeAgentPanel />
              </Section>
            </>
          )}

          {tab === 'workspace' && (
            <>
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
            </>
          )}

          {tab === 'models' && (
            <>
              <Section title="Enhance">
                <EnhanceSettings />
              </Section>

              <Section title="Compaction">
                <CompactionModelSettings />
              </Section>

              <Section title="Follow-up suggestions">
                <SuggestionsModelSettings />
              </Section>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
