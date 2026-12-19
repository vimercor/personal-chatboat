import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ActivityDrawer } from './ActivityDrawer'
import type { ToolCall } from '../types'

const calls: ToolCall[] = [
  {
    id: 't1',
    name: 'read',
    status: 'success',
    input: { path: 'src/a.ts' },
    output: 'file contents',
  },
  {
    id: 't2',
    name: 'bash',
    status: 'running',
    input: { command: 'npm test' },
  },
]

beforeEach(cleanup)

describe('ActivityDrawer', () => {
  it('test_no_calls_renders_nothing', () => {
    render(<ActivityDrawer calls={[]} />)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('test_collapsed_summary_counts_calls_and_flags_running', () => {
    render(<ActivityDrawer calls={calls} />)

    const button = screen.getByRole('button', { name: /activity/i })
    expect(button.textContent).toContain('Activity')
    expect(button.textContent).toContain('2 tool calls')
    expect(button.textContent).toContain('running')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.getAttribute('aria-controls')).toBe('activity-panel')
    expect(document.getElementById('activity-panel')).toBeNull()
  })

  it('test_click_expands_panel_then_click_again_collapses', async () => {
    const user = userEvent.setup()
    render(<ActivityDrawer calls={calls} />)

    const button = screen.getByRole('button', { name: /activity/i })
    await user.click(button)

    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(document.getElementById('activity-panel')).not.toBeNull()
    expect(screen.getByText('read · success')).toBeTruthy()
    expect(screen.getByText('bash · running')).toBeTruthy()

    // Each call keeps its own collapsible card; expanding reveals its payload.
    await user.click(screen.getByText('read · success'))
    expect(screen.getByText('file contents')).toBeTruthy()
    expect(screen.getByText(/"path": "src\/a\.ts"/)).toBeTruthy()

    await user.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById('activity-panel')).toBeNull()
  })

  it('offers to open a file from a tool call', async () => {
    const onOpenFile = vi.fn()
    const user = userEvent.setup()
    render(<ActivityDrawer calls={calls} onOpenFile={onOpenFile} />)
    await user.click(screen.getByRole('button', { name: /activity/i }))
    await user.click(screen.getByRole('button', { name: 'Open src/a.ts' }))
    expect(onOpenFile).toHaveBeenCalledWith('src/a.ts')
  })

  it('maps absolute tool paths into the workspace before opening', async () => {
    const onOpenFile = vi.fn()
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[
          {
            id: 't3',
            name: 'edit',
            status: 'success',
            input: { path: '/repo/src/b.ts', oldString: 'a', newString: 'b' },
          },
        ]}
        workspace="/repo"
        onOpenFile={onOpenFile}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    await user.click(screen.getByRole('button', { name: 'Open src/b.ts' }))
    expect(onOpenFile).toHaveBeenCalledWith('src/b.ts')
  })

  it('test_clearing_calls_resets_to_collapsed', async () => {
    const user = userEvent.setup()
    const { rerender } = render(<ActivityDrawer calls={calls} />)

    await user.click(screen.getByRole('button', { name: /activity/i }))
    expect(document.getElementById('activity-panel')).not.toBeNull()

    rerender(<ActivityDrawer calls={[]} />)
    expect(screen.queryByRole('button')).toBeNull()

    rerender(<ActivityDrawer calls={calls} />)
    expect(screen.getByRole('button', { name: /activity/i }).getAttribute('aria-expanded')).toBe(
      'false',
    )
    expect(document.getElementById('activity-panel')).toBeNull()
  })
})
