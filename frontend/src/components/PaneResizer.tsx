/** Drag handle between the chat and the code pane. */
import {
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'

export interface PaneResizerProps {
  width: number
  min: number
  max: number
  /** Side of the divider the code pane is on. */
  side: 'left' | 'right'
  onChange: (width: number) => void
  onReset: () => void
}

/** Arrow-key step in pixels. */
const STEP = 16

interface DragState {
  startX: number
  startWidth: number
  pointerId: number
  captured: boolean
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

export function PaneResizer({
  width,
  min,
  max,
  side,
  onChange,
  onReset,
}: PaneResizerProps) {
  const drag = useRef<DragState | null>(null)

  function widthAt(clientX: number): number {
    const state = drag.current
    if (state === null) return width
    const delta = state.startX - clientX
    const grown = side === 'right' ? state.startWidth + delta : state.startWidth - delta
    return clamp(grown, min, max)
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    event.preventDefault()
    const target = event.currentTarget
    const captured = typeof target.setPointerCapture === 'function'
    if (captured) target.setPointerCapture(event.pointerId)
    drag.current = {
      startX: event.clientX,
      startWidth: width,
      pointerId: event.pointerId,
      captured,
    }
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (drag.current === null) return
    onChange(widthAt(event.clientX))
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const state = drag.current
    if (state === null) return
    drag.current = null
    const target = event.currentTarget
    if (state.captured && typeof target.releasePointerCapture === 'function') {
      target.releasePointerCapture(state.pointerId)
    }
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    // Keys move the divider, so the width moves the other way when the
    // code pane sits on the left.
    const divider = event.key === 'ArrowLeft' ? -STEP : STEP
    const grown = side === 'right' ? width - divider : width + divider
    onChange(clamp(grown, min, max))
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize code pane"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      aria-valuetext={`${width} pixels`}
      tabIndex={0}
      title="Drag to resize; double-click to reset"
      className="w-[6px] flex-none cursor-col-resize touch-none"
      style={{ backgroundColor: 'var(--edge)' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  )
}
