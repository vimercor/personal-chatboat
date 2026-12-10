import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShortcutsDialog } from './ShortcutsDialog'

afterEach(cleanup)

describe('ShortcutsDialog', () => {
  it('lists the bindings and closes', async () => {
    const onClose = vi.fn()
    render(<ShortcutsDialog onClose={onClose} />)

    expect(
      screen.getByRole('dialog', { name: 'Keyboard shortcuts' }),
    ).toBeTruthy()
    expect(screen.getByText(/Mod\+K/)).toBeTruthy()
    expect(screen.getByText(/Alt\+N/)).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('closes on Escape', () => {
    const onClose = vi.fn()
    render(<ShortcutsDialog onClose={onClose} />)

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(onClose).toHaveBeenCalledOnce()
  })
})
