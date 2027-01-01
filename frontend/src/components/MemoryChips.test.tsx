import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryChips } from './MemoryChips'
import type { MemoryEntry } from '../api/memory'

const entries: MemoryEntry[] = [
  {
    scope: 'agent',
    file: 'USER.md',
    index: 0,
    text: 'Prefers concise answers',
  },
  {
    scope: 'project',
    file: 'PROJECT.md',
    index: 0,
    text: 'Uses pnpm',
  },
]

beforeEach(cleanup)

describe('MemoryChips', () => {
  it('renders nothing when there are no entries', () => {
    const { container } = render(
      <MemoryChips entries={[]} onRemove={vi.fn()} />,
    )
    expect(container.firstChild).toBeNull()
    expect(screen.queryByText('Memory')).toBeNull()
  })

  it('shows the label, scope badges, full-text title and remove buttons', () => {
    render(<MemoryChips entries={entries} onRemove={vi.fn()} />)

    const strip = screen.getByRole('region', { name: 'Memory' })
    expect(within(strip).getByText('agent')).toBeTruthy()
    expect(within(strip).getByText('project')).toBeTruthy()

    const text = within(strip).getByText('Prefers concise answers')
    expect(text.getAttribute('title')).toBe('Prefers concise answers')
    expect(text.className).toContain('truncate')

    const remove = within(strip).getByRole('button', {
      name: 'Remove memory entry: Prefers concise answers',
    })
    expect(remove.textContent).toBe('×')
  })

  it('keeps the full long text in the title and remove label', () => {
    const long =
      'Always explain trade-offs before recommending a library, and avoid adding new dependencies without asking.'
    render(
      <MemoryChips
        entries={[{ scope: 'agent', file: 'MEMORY.md', index: 3, text: long }]}
        onRemove={vi.fn()}
      />,
    )

    expect(screen.getByText(long).getAttribute('title')).toBe(long)
    expect(
      screen.getByRole('button', { name: `Remove memory entry: ${long}` }),
    ).toBeTruthy()
  })

  it('shows six chips then a +N more toggle that expands and collapses the rest', async () => {
    const many: MemoryEntry[] = Array.from({ length: 8 }, (_, index) => ({
      scope: 'agent',
      file: 'MEMORY.md',
      index,
      text: `Entry ${index + 1}`,
    }))
    const user = userEvent.setup()
    render(<MemoryChips entries={many} onRemove={vi.fn()} />)

    expect(screen.getByText('Entry 6')).toBeTruthy()
    expect(screen.queryByText('Entry 7')).toBeNull()
    expect(screen.queryByText('Entry 8')).toBeNull()

    const toggle = screen.getByRole('button', { name: '+2 more' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    await user.click(toggle)
    expect(screen.getByText('Entry 7')).toBeTruthy()
    expect(screen.getByText('Entry 8')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '+2 more' })).toBeNull()
    const collapse = screen.getByRole('button', { name: /show less/i })
    expect(collapse.getAttribute('aria-expanded')).toBe('true')

    await user.click(collapse)
    expect(screen.queryByText('Entry 7')).toBeNull()
    expect(screen.getByRole('button', { name: '+2 more' })).toBeTruthy()
  })

  it('gives remove and expand buttons a visible focus ring', () => {
    const many: MemoryEntry[] = Array.from({ length: 7 }, (_, index) => ({
      scope: 'agent',
      file: 'MEMORY.md',
      index,
      text: `Entry ${index + 1}`,
    }))
    render(<MemoryChips entries={many} onRemove={vi.fn()} />)

    const remove = screen.getByRole('button', {
      name: 'Remove memory entry: Entry 1',
    })
    const toggle = screen.getByRole('button', { name: '+1 more' })
    for (const button of [remove, toggle]) {
      expect(button.className).toContain('focus-visible:outline-2')
      expect(button.className).toContain('focus-visible:outline-offset-2')
      expect(button.className).toContain('focus-visible:outline-[var(--accent)]')
      expect(button.className).not.toContain('focus-visible:outline-none')
    }
  })

  it('calls onRemove with the clicked entry', async () => {
    const onRemove = vi.fn()
    const user = userEvent.setup()
    render(<MemoryChips entries={entries} onRemove={onRemove} />)

    await user.click(
      screen.getByRole('button', { name: 'Remove memory entry: Uses pnpm' }),
    )
    expect(onRemove).toHaveBeenCalledWith(entries[1])
  })

  it('caps the memory strip with internal scrolling', () => {
    render(<MemoryChips entries={entries} onRemove={vi.fn()} />)

    const strip = screen.getByRole('region', { name: 'Memory' })
    expect(strip.className).toContain('max-h-[20dvh]')
    expect(strip.className).toContain('overflow-y-auto')
  })
})
