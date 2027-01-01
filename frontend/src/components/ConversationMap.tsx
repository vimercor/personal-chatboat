/** Fixed turn rail beside the transcript; jumps to a user turn. */
import { useState } from 'react'
import type { TurnEntry } from '../lib/conversationMap'

export interface ConversationMapProps {
  turns: TurnEntry[]
  activeMessageId: number | null
  onJump: (messageId: number) => void
}

interface TurnTickProps {
  turn: TurnEntry
  active: boolean
  onJump: (messageId: number) => void
}

function TurnTick({ turn, active, onJump }: TurnTickProps) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const open = hovered || focused
  return (
    <div
      className="relative flex items-center justify-end"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocused(false)
        }
      }}
    >
      <button
        type="button"
        aria-label={`Jump to turn ${turn.index}: ${turn.preview}`}
        aria-current={active ? 'true' : undefined}
        title={`Turn ${turn.index}: ${turn.preview}`}
        data-active={active ? 'true' : undefined}
        onClick={() => onJump(turn.messageId)}
        className="group flex cursor-pointer items-center justify-end rounded-[var(--radius-sm)] p-[2px] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
      >
        <span
          aria-hidden="true"
          className={
            'conversation-map-tick block h-[3px] rounded-full transition-all group-hover:w-6 group-focus-visible:w-6 ' +
            (active ? 'w-6' : 'w-4')
          }
          style={{
            backgroundColor: active ? 'var(--accent)' : 'var(--edge)',
          }}
        />
      </button>
      {open && (
        <div className="absolute top-1/2 right-full z-20 -translate-y-1/2 pr-[var(--space-2)]">
          <div
            data-testid={`turn-popover-${turn.index}`}
            tabIndex={0}
            className="max-h-[280px] w-max max-w-[280px] overflow-y-auto rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-xs break-words whitespace-pre-wrap focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
            style={{
              backgroundColor: 'var(--surface)',
              borderColor: 'var(--edge)',
              color: 'var(--ink)',
              boxShadow: '0 4px 12px var(--shadow)',
            }}
          >
            <div
              className="mb-[var(--space-1)] font-medium"
              style={{ color: 'var(--ink-muted)' }}
            >
              Turn {turn.index}
            </div>
            <div>{turn.text}</div>
          </div>
        </div>
      )}
    </div>
  )
}

export function ConversationMap({
  turns,
  activeMessageId,
  onJump,
}: ConversationMapProps) {
  if (turns.length < 2) return null
  return (
    <nav
      aria-label="Conversation map"
      data-testid="conversation-map"
      className="absolute top-1/2 right-[var(--space-6)] z-10 hidden -translate-y-1/2 flex-col items-end gap-[var(--space-1)] md:flex"
    >
      {turns.map((turn) => (
        <TurnTick
          key={turn.messageId}
          turn={turn}
          active={turn.messageId === activeMessageId}
          onJump={onJump}
        />
      ))}
    </nav>
  )
}
