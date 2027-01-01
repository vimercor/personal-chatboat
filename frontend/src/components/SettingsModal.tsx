/** Settings dialog: grouped tabs over the current view with inline agent editing. */
import { useRef } from 'react'
import type { FontSize } from '../lib/fontSize'
import type { ThemeId } from '../lib/themes'
import type { OpenCodeConfig } from '../api/opencode'
import type { Agent } from '../types'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { SettingsView } from './SettingsView'
import type { AgentInput } from './AgentForm'

export interface SettingsModalProps {
  /** Whether the dialog is open; defaults to true when conditionally rendered. */
  open?: boolean
  onClose: () => void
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

export function SettingsModal({
  open = true,
  onClose,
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
}: SettingsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, open, onClose)

  if (!open) return null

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
        aria-label="Settings"
        className="flex h-[80vh] max-h-[80vh] w-full max-w-[960px] flex-col overflow-hidden rounded-[var(--radius-lg)] border"
        style={{
          backgroundColor: 'var(--surface)',
          borderColor: 'var(--edge)',
          color: 'var(--ink)',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="flex shrink-0 items-center justify-between border-b px-[var(--space-4)] py-[var(--space-3)]"
          style={{ borderColor: 'var(--edge)' }}
        >
          <h2 className="text-base font-medium">Settings</h2>
          <button
            type="button"
            aria-label="Close settings"
            className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-sm"
            style={{ color: 'var(--ink-muted)' }}
            onClick={onClose}
          >
            Close
          </button>
        </div>
        <SettingsView
          agents={agents}
          config={config}
          onCreateAgent={onCreateAgent}
          onUpdateAgent={onUpdateAgent}
          onDeleteAgent={onDeleteAgent}
          theme={theme}
          onThemeChange={onThemeChange}
          themeError={themeError}
          fontSize={fontSize}
          onFontSizeChange={onFontSizeChange}
        />
      </div>
    </div>
  )
}
