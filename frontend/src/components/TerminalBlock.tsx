/** Inset terminal card for a shell tool call's command and output. */
export function TerminalBlock({
  command,
  output,
  error,
  status,
}: {
  command: string
  output?: string
  error?: string
  status?: string
}) {
  return (
    <div
      data-testid="terminal-block"
      data-status={status}
      className="flex min-w-0 flex-col gap-[var(--space-2)] rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)]"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <code
        className="block whitespace-pre-wrap break-words font-mono text-xs leading-relaxed"
        style={{ color: 'var(--ink)' }}
      >
        $ {command}
      </code>
      {output !== undefined && output !== '' && (
        <pre
          className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed"
          style={{ color: 'var(--ink-muted)' }}
        >
          {output}
        </pre>
      )}
      {error !== undefined && error !== '' && (
        <pre
          className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed"
          style={{ color: 'var(--danger)' }}
        >
          {error}
        </pre>
      )}
    </div>
  )
}
