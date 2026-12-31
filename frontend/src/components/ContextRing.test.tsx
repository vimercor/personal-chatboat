import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ContextRing } from './ContextRing'

beforeEach(cleanup)

function openPanel() {
  return userEvent.click(screen.getByRole('button', { name: 'Context usage' }))
}

describe('ContextRing', () => {
  it('renders ring button and opens panel with used/limit and percentage', async () => {
    render(<ContextRing used={12000} limit={100000} />)

    const trigger = screen.getByRole('button', { name: 'Context usage' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('region', { name: 'Context breakdown' })).toBeNull()

    await userEvent.click(trigger)

    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const panel = screen.getByRole('region', { name: 'Context breakdown' })
    expect(panel.textContent).toContain('Context')
    expect(panel.textContent).toContain('12.0k / 100.0k')
    expect(panel.textContent).toContain('12%')
    expect(panel.textContent).toContain('Headroom')
    expect(panel.textContent).toContain('88.0k')
  })

  it('hides percentage and headroom when limit is null; still shows Compact when onCompact', async () => {
    const onCompact = vi.fn()
    render(<ContextRing used={12000} limit={null} onCompact={onCompact} />)

    const trigger = screen.getByRole('button', { name: 'Context usage' })
    expect(trigger.textContent).not.toContain('%')

    await userEvent.click(trigger)

    const panel = screen.getByRole('region', { name: 'Context breakdown' })
    expect(panel.textContent).not.toContain('%')
    expect(panel.textContent).not.toContain('Headroom')
    expect(panel.textContent).not.toContain('/')
    expect(panel.textContent).toContain('12.0k')
    expect(screen.getByRole('button', { name: 'Compact conversation' })).toBeTruthy()
  })

  it('shows 0% only when the limit is valid', async () => {
    render(<ContextRing used={0} limit={100000} />)
    const trigger = screen.getByRole('button', { name: 'Context usage' })
    expect(trigger.textContent).toContain('0%')

    cleanup()
    render(<ContextRing used={0} limit={0} />)
    expect(screen.getByRole('button', { name: 'Context usage' }).textContent).not.toContain('%')
  })

  it('calls onCompact, respects compactDisabled and shows Compacting…', async () => {
    const onCompact = vi.fn()
    const { rerender } = render(<ContextRing used={12000} limit={100000} onCompact={onCompact} />)
    await openPanel()

    await userEvent.click(screen.getByRole('button', { name: 'Compact conversation' }))
    expect(onCompact).toHaveBeenCalledTimes(1)

    rerender(
      <ContextRing used={12000} limit={100000} onCompact={onCompact} compactDisabled />,
    )
    const disabled = screen.getByRole('button', { name: 'Compact conversation' })
    expect((disabled as HTMLButtonElement).disabled).toBe(true)
    await userEvent.click(disabled)
    expect(onCompact).toHaveBeenCalledTimes(1)

    rerender(
      <ContextRing used={12000} limit={100000} onCompact={onCompact} compacting />,
    )
    const compacting = screen.getByRole('button', { name: 'Compact conversation' })
    expect(compacting.textContent).toContain('Compacting…')
  })

  it('omits the Compact button when onCompact is not provided', async () => {
    render(<ContextRing used={12000} limit={100000} />)
    await openPanel()
    expect(screen.queryByRole('button', { name: 'Compact conversation' })).toBeNull()
  })

  it('applies the danger token above 85% and not below', async () => {
    const { container, rerender } = render(<ContextRing used={86000} limit={100000} />)
    expect(container.innerHTML).toContain('var(--danger)')

    rerender(<ContextRing used={80000} limit={100000} />)
    expect(container.innerHTML).not.toContain('var(--danger)')

    rerender(<ContextRing used={85000} limit={100000} />)
    expect(container.innerHTML).not.toContain('var(--danger)')
  })

  it('renders segment legend labels and token values', async () => {
    render(
      <ContextRing
        used={1500}
        limit={10000}
        segments={[
          { label: 'System', tokens: 500 },
          { label: 'Tools', tokens: 250 },
          { label: 'Messages', tokens: 750 },
        ]}
      />,
    )
    await openPanel()

    const panel = screen.getByRole('region', { name: 'Context breakdown' })
    expect(panel.textContent).toContain('System')
    expect(panel.textContent).toContain('500')
    expect(panel.textContent).toContain('Tools')
    expect(panel.textContent).toContain('250')
    expect(panel.textContent).toContain('Messages')
    expect(panel.textContent).toContain('750')
  })

  it('shows Compacted without a percentage or arc and explains the next reply updates usage', async () => {
    const onCompact = vi.fn()
    render(<ContextRing used={12000} limit={100000} compacted onCompact={onCompact} />)
    const trigger = screen.getByRole('button', { name: 'Context usage' })
    expect(trigger.textContent).toContain('Compacted')
    expect(trigger.textContent).not.toContain('%')
    await userEvent.click(trigger)
    const panel = screen.getByRole('region', { name: 'Context breakdown' })
    expect(panel.textContent).toContain('Compacted')
    expect(panel.textContent).toContain('next reply')
    expect(panel.textContent).not.toContain('Headroom')
    expect(screen.getByRole('button', { name: 'Compact conversation' })).toBeTruthy()
  })

  it('uses the danger token on compacted trigger only when not danger', async () => {
    const { container } = render(
      <ContextRing used={99000} limit={100000} compacted />,
    )
    expect(container.innerHTML).not.toContain('var(--danger)')
  })

  it('closes on Escape and click-outside', async () => {
    render(<ContextRing used={12000} limit={100000} />)
    await openPanel()
    expect(screen.getByRole('region', { name: 'Context breakdown' })).toBeTruthy()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('region', { name: 'Context breakdown' })).toBeNull()

    await openPanel()
    await userEvent.click(document.body)
    expect(screen.queryByRole('region', { name: 'Context breakdown' })).toBeNull()
  })
})
