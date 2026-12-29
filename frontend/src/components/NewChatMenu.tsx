/**
 * The "New chat" trigger: creates a chat with the only agent, or asks which
 * agent to start with when there is more than one.
 *
 * The choice happens at creation only. A thread's agent never changes, so its
 * briefing and memory scope are fixed from the first message (R44).
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Agent } from '../types'

export interface NewChatMenuProps {
  /** Chat agents: the internal OpenCode agent is never offered here. */
  agents: Agent[]
  /** Creates the thread; no agent means "the app should make one first". */
  onNewChat: (agent?: Agent) => void
  /** Trigger styling, supplied by the caller because rail rows differ from header buttons. */
  triggerClassName?: string
  triggerStyle?: CSSProperties
  /** Trigger contents; defaults to "+ New chat". */
  children?: ReactNode
  /** Rail menus open downward; the property exists for callers that need it. */
  placement?: 'bottom' | 'top'
}

export function NewChatMenu({
  agents,
  onNewChat,
  triggerClassName,
  triggerStyle,
  children,
  placement = 'bottom',
}: NewChatMenuProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onOutside(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const label = children ?? '+ New chat'

  function start(agent?: Agent) {
    setOpen(false)
    onNewChat(agent)
  }

  // Nothing to choose between: keep the one-click behaviour.
  if (agents.length <= 1) {
    return (
      <button
        type="button"
        className={triggerClassName}
        style={triggerStyle}
        onClick={() => start(agents[0])}
      >
        {label}
      </button>
    )
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        className={triggerClassName}
        style={triggerStyle}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
      </button>
      {open && (
        <div
          role="menu"
          aria-label="New chat with"
          className={
            'absolute left-0 z-20 min-w-[11rem] rounded-[var(--radius-md)] border p-[var(--space-1)] ' +
            (placement === 'top' ? 'bottom-full' : 'top-full')
          }
          style={{
            backgroundColor: 'var(--surface)',
            borderColor: 'var(--edge)',
            boxShadow: '0 8px 24px var(--shadow)',
          }}
        >
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              role="menuitem"
              className="block w-full rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left"
              onClick={() => start(agent)}
            >
              <span className="block truncate text-sm" style={{ color: 'var(--ink)' }}>
                {agent.name}
              </span>
              <span
                className="block truncate text-xs"
                style={{ color: 'var(--ink-faint)' }}
              >
                {agent.model}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
