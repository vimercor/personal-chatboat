import { useRef, type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDialogFocus } from './useDialogFocus'
import { resetDialogStack } from '../lib/dialogStack'

function Dialog({
  onClose,
  children,
}: {
  onClose: () => void
  children?: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useDialogFocus(ref, true, onClose)
  return (
    <div ref={ref} role="dialog">
      <button type="button">first</button>
      <button type="button">last</button>
      {children}
    </div>
  )
}

afterEach(() => {
  cleanup()
  resetDialogStack()
})

describe('useDialogFocus', () => {
  it('focuses the first control on mount', () => {
    render(<Dialog onClose={vi.fn()} />)
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'first' }),
    )
  })

  it('wraps Tab and Shift+Tab', () => {
    render(<Dialog onClose={vi.fn()} />)
    const first = screen.getByRole('button', { name: 'first' })
    const last = screen.getByRole('button', { name: 'last' })

    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(document.activeElement).toBe(first)

    first.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(last)
  })

  it('closes only the top dialog on Escape', () => {
    const parentClose = vi.fn()
    const childClose = vi.fn()
    const { rerender } = render(<Dialog onClose={parentClose} />)
    rerender(
      <Dialog onClose={parentClose}>
        <Dialog onClose={childClose} />
      </Dialog>,
    )

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(childClose).toHaveBeenCalledOnce()
    expect(parentClose).not.toHaveBeenCalled()

    rerender(<Dialog onClose={parentClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(parentClose).toHaveBeenCalledOnce()
  })

  it('restores focus when the dialog closes', () => {
    function Harness({ open }: { open: boolean }) {
      return (
        <>
          <button type="button">outside</button>
          {open && <Dialog onClose={vi.fn()} />}
        </>
      )
    }
    const { rerender } = render(<Harness open={false} />)
    const outside = screen.getByRole('button', { name: 'outside' })
    outside.focus()

    rerender(<Harness open />)
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'first' }),
    )

    rerender(<Harness open={false} />)
    expect(document.activeElement).toBe(outside)
  })
})
