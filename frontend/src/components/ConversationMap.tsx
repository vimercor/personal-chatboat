/** Fixed turn rail beside the transcript; jumps to a user turn. */
import type { TurnEntry } from '../lib/conversationMap'

export interface ConversationMapProps {
  turns: TurnEntry[]
  activeMessageId: number | null
  onJump: (messageId: number) => void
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
      className="absolute top-1/2 right-[var(--space-2)] z-10 hidden -translate-y-1/2 flex-col items-end gap-[var(--space-1)] md:flex"
    >
      {turns.map((turn) => {
        const active = turn.messageId === activeMessageId
        return (
          <button
            key={turn.messageId}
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
                'conversation-map-tick block h-0.5 rounded-full transition-all group-hover:w-5 group-focus-visible:w-5 ' +
                (active ? 'w-5' : 'w-3')
              }
              style={{
                backgroundColor: active ? 'var(--accent)' : 'var(--edge)',
              }}
            />
          </button>
        )
      })}
    </nav>
  )
}
