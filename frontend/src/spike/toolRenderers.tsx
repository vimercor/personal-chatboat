import { useState } from 'react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import type {
  FormAnswer,
  FormRequest,
  PermissionDecision,
  PermissionRequest,
} from '../types'
import { FormBar } from '../components/FormBar'
import { PermissionBar } from '../components/PermissionBar'

/** Render an arbitrary tool payload: strings verbatim, everything else JSON. */
function stringify(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

/**
 * Collapsible card for one tool call. The header always shows the tool name
 * and its live state; args and result are revealed on click so long tool
 * payloads do not dominate the transcript.
 */
export function ToolCallRenderer(props: ToolCallMessagePartProps) {
  const [open, setOpen] = useState(false)
  const hasResult = props.result !== undefined
  const isRunning =
    props.status?.type === 'running' || (!hasResult && !props.isError)
  const hasArgs =
    props.args !== undefined && Object.keys(props.args as object).length > 0

  return (
    <div
      data-testid="tool-call"
      className="my-1 rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span aria-hidden="true" style={{ color: 'var(--ink-muted)' }}>
          {open ? '▾' : '▸'}
        </span>
        <span style={{ fontWeight: 600, color: 'var(--ink)' }}>
          {props.toolName}
        </span>
        {isRunning && (
          <span className="text-xs" style={{ color: 'var(--accent)' }}>
            running…
          </span>
        )}
        {props.isError && (
          <span className="text-xs" style={{ color: 'var(--danger)' }}>
            Failed
          </span>
        )}
      </button>
      {open && (
        <div className="mt-1 flex flex-col gap-1">
          {hasArgs && (
            <pre
              className="overflow-auto text-xs"
              style={{ color: 'var(--ink-muted)' }}
            >
              {stringify(props.args)}
            </pre>
          )}
          {hasResult && (
            <pre
              className="overflow-auto text-xs"
              style={{ color: 'var(--ink-muted)' }}
            >
              {stringify(props.result)}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * Permission approvals rendered inside the assistant-ui thread. Delegates to
 * the existing PermissionBar so approve/reject semantics stay identical to
 * the legacy ChatView path.
 */
export function PermissionRenderer({
  permissions,
  onReply,
}: {
  permissions: PermissionRequest[]
  onReply: (requestId: string, decision: PermissionDecision) => void
}) {
  return <PermissionBar permissions={permissions} onReply={onReply} />
}

/**
 * Structured form requests rendered inside the assistant-ui thread. Delegates
 * to the existing FormBar so field types and validation stay identical to the
 * legacy ChatView path.
 */
export function FormRenderer({
  forms,
  onSubmit,
  onCancel,
}: {
  forms: FormRequest[]
  onSubmit: (formId: string, answer: FormAnswer) => void
  onCancel: (formId: string) => void
}) {
  return <FormBar forms={forms} onSubmit={onSubmit} onCancel={onCancel} />
}
