import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CodeTabs } from './CodeTabs'

const noop = () => {}

beforeEach(cleanup)

describe('CodeTabs', () => {
  it('selects and closes tabs', async () => {
    const onSelect = vi.fn()
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(
      <CodeTabs
        open={['a.ts', 'b.ts']}
        active="a.ts"
        onSelect={onSelect}
        onClose={onClose}
      />,
    )
    expect(
      screen.getByRole('tab', { name: 'a.ts' }).getAttribute('aria-selected'),
    ).toBe('true')
    expect(
      screen.getByRole('tab', { name: 'b.ts' }).getAttribute('aria-selected'),
    ).toBe('false')
    await user.click(screen.getByRole('tab', { name: 'b.ts' }))
    expect(onSelect).toHaveBeenCalledWith('b.ts')
    await user.click(screen.getByRole('button', { name: 'Close b.ts' }))
    expect(onClose).toHaveBeenCalledWith('b.ts')
  })

  it('marks a dirty tab', () => {
    render(
      <CodeTabs
        open={['a.py', 'b.ts']}
        active="a.py"
        onSelect={noop}
        onClose={noop}
        dirty={new Set(['a.py'])}
      />,
    )
    // The dot is inside an `aria-hidden` span, so the name stays the basename.
    expect(screen.getByRole('tab', { name: 'a.py' }).textContent).toContain('●')
    expect(screen.getByRole('tab', { name: 'b.ts' }).textContent).not.toContain(
      '●',
    )
  })
})
