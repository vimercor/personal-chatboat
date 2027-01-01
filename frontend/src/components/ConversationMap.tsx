/** Fixed turn rail beside the transcript; jumps to a user turn. */
import { useEffect, useRef, useState } from 'react'
import type { TurnEntry } from '../lib/conversationMap'
import { prefersReducedMotion } from '../lib/reducedMotion'

/** Whether a tick is fully visible or has no measurable layout (jsdom). */
function tickWithinRail(nav: HTMLElement, tick: HTMLElement): boolean {
  if (
    typeof nav.getBoundingClientRect !== 'function' ||
    typeof tick.getBoundingClientRect !== 'function'
  ) {
    return true
  }
  const navRect = nav.getBoundingClientRect()
  const tickRect = tick.getBoundingClientRect()
  if (!navRect || !tickRect) return true
  const hasLayout = Boolean(
    navRect.width ||
      navRect.height ||
      navRect.top ||
      navRect.bottom ||
      tickRect.width ||
      tickRect.height ||
      tickRect.top ||
      tickRect.bottom,
  )
  if (!hasLayout) return true
  return tickRect.top >= navRect.top && tickRect.bottom <= navRect.bottom
}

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
      className="pointer-events-auto relative flex items-center justify-end"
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
        data-turn-message-id={turn.messageId}
        onClick={() => onJump(turn.messageId)}
        className="group pointer-events-auto flex cursor-pointer items-center justify-end rounded-[var(--radius-sm)] p-[2px] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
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
        <div className="pointer-events-auto absolute top-1/2 right-full z-20 -translate-y-1/2 pr-[var(--space-2)]">
          <div
            data-testid={`turn-popover-${turn.index}`}
            tabIndex={0}
            className="pointer-events-auto max-h-[280px] w-max max-w-[280px] overflow-y-auto rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-xs break-words whitespace-pre-wrap focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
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
  const navRef = useRef<HTMLElement>(null)
  const previousRef = useRef<{
    activeMessageId: number | null
    turns: TurnEntry[]
  } | null>(null)
  const manyTurns = turns.length > 24

  useEffect(() => {
    const previous = previousRef.current
    previousRef.current = { activeMessageId, turns }
    if (!previous) return
    if (
      previous.activeMessageId === activeMessageId &&
      previous.turns === turns
    ) {
      return
    }
    const nav = navRef.current
    if (activeMessageId == null || !nav) return
    const target = nav.querySelector<HTMLElement>(
      `[data-turn-message-id="${activeMessageId}"]`,
    )
    if (!target || tickWithinRail(nav, target)) return
    target.scrollIntoView?.({
      block: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    })
  }, [activeMessageId, turns])

  if (turns.length < 2) return null
  return (
    <nav
      ref={navRef}
      aria-label="Conversation map"
      data-testid="conversation-map"
      className={
        'pointer-events-none absolute top-1/2 right-[var(--space-6)] z-10 hidden max-h-[min(70vh,calc(100dvh-12rem))] -translate-y-1/2 flex-col items-end overflow-x-hidden overflow-y-auto pl-[300px] md:flex ' +
        (manyTurns ? 'gap-[2px]' : 'gap-[var(--space-1)]')
      }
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
