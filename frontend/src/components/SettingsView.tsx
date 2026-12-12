/** Settings: local chats, agents, and OpenCode workspace roots. */
import { groupThreads } from '../lib/dates'
import type { FontSize } from '../lib/fontSize'
import type { ThemeId } from '../lib/themes'
import type { OpenCodeConfig } from '../api/opencode'
import type { Agent, Thread } from '../types'
import { AppearanceSettings } from './AppearanceSettings'
import { CompactionModelSettings } from './CompactionModelSettings'
import { EnhanceSettings } from './EnhanceSettings'
import { OpenCodeAgentPanel } from './OpenCodeAgentPanel'
import { SessionRow } from './SessionRow'
import { WorkspaceRootsSettings } from './WorkspaceRootsSettings'

export interface SettingsViewProps {
  agents: Agent[]
  localThreads: Thread[]
  config: OpenCodeConfig | null
  onNewChat: () => void
  onNewAgent: () => void
  onEditAgent: (agent: Agent) => void
  onDeleteAgent: (agent: Agent) => void | Promise<void>
  onSelectThread: (threadId: number) => void
  onRenameThread: (threadId: number, title: string) => void | Promise<void>
  onDeleteThread: (threadId: number) => void | Promise<void>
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
    <section
      className="rounded-[var(--radius-md)] border p-[var(--space-3)]"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <div className="mb-[var(--space-2)] flex items-center justify-between gap-[var(--space-2)]">
        <h2 className="text-xs font-medium uppercase tracking-wide" style={{ color: 'var(--ink-faint)' }}>
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  )
}

export function SettingsView({
  agents,
  localThreads,
  config,
  onNewChat,
  onNewAgent,
  onEditAgent,
  onDeleteAgent,
  onSelectThread,
  onRenameThread,
  onDeleteThread,
  theme,
  onThemeChange,
  themeError,
  fontSize,
  onFontSizeChange,
}: SettingsViewProps) {
  const groups = groupThreads(localThreads)

  return (
    <main className="flex flex-1 flex-col overflow-y-auto bg-[var(--bg)]">
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-[var(--space-4)] px-[var(--space-4)] py-[var(--space-6)]">
        <h1 className="text-base font-medium" style={{ color: 'var(--ink)' }}>
          Settings
        </h1>

        <Section title="Appearance">
          <AppearanceSettings
            theme={theme}
            onChange={onThemeChange}
            fontSize={fontSize}
            onFontSizeChange={onFontSizeChange}
            error={themeError}
          />
        </Section>

        <Section
          title="Local chats"
          action={
            <button
              type="button"
              className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
              style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
              onClick={onNewChat}
            >
              + New chat
            </button>
          }
        >
          {groups.length === 0 && (
            <p className="text-sm" style={{ color: 'var(--ink-faint)' }}>
              No local chats yet.
            </p>
          )}
          {groups.map((group) => (
            <div key={group.label} className="mb-[var(--space-2)]">
              <h3 className="mb-[var(--space-1)] text-xs" style={{ color: 'var(--ink-faint)' }}>
                {group.label}
              </h3>
              <ul>
                {group.threads.map((thread) => (
                  <SessionRow
                    key={thread.id}
                    thread={thread}
                    onSelect={onSelectThread}
                    onRename={onRenameThread}
                    onDelete={onDeleteThread}
                  />
                ))}
              </ul>
            </div>
          ))}
        </Section>

        <Section
          title="Agents"
          action={
            <button
              type="button"
              className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-xs"
              style={{ borderColor: 'var(--edge)', color: 'var(--ink)' }}
              onClick={onNewAgent}
            >
              + New agent
            </button>
          }
        >
          <ul>
            {agents.map((agent) => (
              <li
                key={agent.id}
                className="group flex items-center gap-[var(--space-2)] py-[var(--space-1)]"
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
      </div>
    </main>
  )
}
