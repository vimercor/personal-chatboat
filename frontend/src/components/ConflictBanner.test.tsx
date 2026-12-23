import { describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ConflictBanner } from './ConflictBanner'
import type { ConflictState } from '../api/opencode'
// The source guard: a banner may only use theme tokens, never raw colours.
import source from './ConflictBanner.tsx?raw'

const HEX = /#[0-9a-fA-F]{3,8}\b/
const RGB = /\brgba?\(/

const normal: ConflictState = {
  path: 'src/a.py',
  revision: 'r2',
  content: 'other\n',
  size: 6,
  binary: false,
  too_large: false,
  deleted: false,
}

describe('ConflictBanner', () => {
  it('offers both choices for a normal conflict', async () => {
    cleanup()
    const onKeepMine = vi.fn()
    const onReloadTheir = vi.fn()
    render(
      <ConflictBanner
        conflict={normal}
        canKeepMine
        keepMineReason={null}
        onKeepMine={onKeepMine}
        onReloadTheir={onReloadTheir}
      />,
    )
    const user = userEvent.setup()
    const banner = screen.getByRole('status')
    // The sentence is built from the conflict's fields, never the error's
    // hardcoded "file changed on disk".
    expect(banner.textContent).toContain(normal.path)
    expect(banner.textContent).toContain('changed on disk')
    expect(banner.textContent).not.toContain('file changed on disk')
    // Nothing is refused, so no explanation is rendered.
    expect(banner.textContent).not.toContain('cannot be saved')

    await user.click(screen.getByRole('button', { name: 'Keep mine' }))
    await user.click(
      screen.getByRole('button', { name: 'Reload their version' }),
    )
    expect(onKeepMine).toHaveBeenCalledTimes(1)
    expect(onReloadTheir).toHaveBeenCalledTimes(1)
  })

  it('offers only Keep mine when the file was deleted', () => {
    cleanup()
    render(
      <ConflictBanner
        conflict={{
          ...normal,
          revision: null,
          content: null,
          size: 0,
          deleted: true,
        }}
        canKeepMine
        keepMineReason={null}
        onKeepMine={vi.fn()}
        onReloadTheir={vi.fn()}
      />,
    )
    const banner = screen.getByRole('status')
    expect(banner.textContent).toContain(normal.path)
    expect(banner.textContent).toContain('deleted')
    const keep = screen.getByRole('button', { name: 'Keep mine' })
    expect((keep as HTMLButtonElement).disabled).toBe(false)
    expect(
      screen.queryByRole('button', { name: 'Reload their version' }),
    ).toBeNull()
  })

  it('disables Keep mine with a reason when the file is no longer text', () => {
    cleanup()
    const onKeepMine = vi.fn()
    render(
      <ConflictBanner
        conflict={{ ...normal, content: '', binary: true }}
        canKeepMine={false}
        keepMineReason="binary"
        onKeepMine={onKeepMine}
        onReloadTheir={vi.fn()}
      />,
    )
    const banner = screen.getByRole('status')
    // Saying why is what keeps the refusal from being a silent dead end.
    expect(banner.textContent).toContain('no longer text')
    expect(banner.textContent).toContain('cannot be saved here')
    const keep = screen.getByRole('button', { name: 'Keep mine' })
    expect((keep as HTMLButtonElement).disabled).toBe(true)
    expect(keep.getAttribute('title')).toBe('binary')
    // Nothing to read back either.
    expect(
      screen.queryByRole('button', { name: 'Reload their version' }),
    ).toBeNull()
  })

  it('does not offer to reload a file too large to read', () => {
    cleanup()
    render(
      <ConflictBanner
        conflict={{ ...normal, content: '', too_large: true }}
        canKeepMine={false}
        keepMineReason="too_large"
        onKeepMine={vi.fn()}
        onReloadTheir={vi.fn()}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('cannot be saved')
    expect(
      screen.queryByRole('button', { name: 'Reload their version' }),
    ).toBeNull()
    expect(
      (
        screen.getByRole('button', {
          name: 'Keep mine',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true)
  })

  it('uses tokens, not raw colours', () => {
    expect(source).toContain('var(--danger-soft)')
    expect(source).toContain('var(--danger)')
    expect(source).not.toMatch(HEX)
    expect(source).not.toMatch(RGB)
  })
})
