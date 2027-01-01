import { useRef } from 'react'
import type { Agent } from '../types'
import { useDialogFocus } from '../hooks/useDialogFocus'
import { AgentForm, type AgentInput } from './AgentForm'

export interface AgentModalProps {
  /** Existing agent to edit, or null to create a new one. */
  agent: Agent | null
  /** Called with the form values on save. */
  onSave: (input: AgentInput) => void | Promise<void>
  /** Called when the user deletes the agent (edit mode only). */
  onDelete: () => void | Promise<void>
  onClose: () => void
}

/**
 * Create/edit dialog for agents. Used for the first-run/no-agents flow; the
 * Settings modal edits agents inline with the same AgentForm.
 */
export function AgentModal({
  agent,
  onSave,
  onDelete,
  onClose,
}: AgentModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef, true, onClose)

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
        <AgentForm
          agent={agent}
          onSave={onSave}
          onDelete={agent ? onDelete : undefined}
          onClose={onClose}
        />
      </div>
    </div>
  )
}
