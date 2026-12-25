import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ActivityDrawer } from './ActivityDrawer'
import type { SubagentRun, ToolCall } from '../types'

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

const subagent: SubagentRun = {
  id: 'ses_c',
  agent: 'general',
  title: 'List valid model IDs',
  status: 'running',
  startedAt: Date.now() - 42_000,
  calls: [{ id: 'c1', name: 'grep', status: 'success' }],
}

describe('ActivityDrawer subagents', () => {
  it('test_drawer_renders_for_subagents_without_any_tool_calls', () => {
    render(<ActivityDrawer calls={[]} subagents={[subagent]} />)
    expect(screen.getByRole('button', { name: /activity/i })).toBeTruthy()
  })

  it('test_summary_counts_subagents', async () => {
    const user = userEvent.setup()
    render(<ActivityDrawer calls={calls} subagents={[subagent]} />)
    const button = screen.getByRole('button', { name: /activity/i })
    expect(button.textContent).toContain('1 subagent')
    expect(button.textContent).toContain('2 tool calls')

    await user.click(button)
    expect(screen.getByText(/general · List valid model IDs · running · 0:4/)).toBeTruthy()
    expect(screen.getByText('grep · success')).toBeTruthy()
  })

  it('test_card_falls_back_to_placeholder_when_session_metadata_is_missing', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[]}
        subagents={[{ ...subagent, agent: 'subagent', title: '' }]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    // Scoped to the panel: the summary bar also says "1 subagent · running".
    const panel = document.getElementById('activity-panel') as HTMLElement
    expect(within(panel).getByText(/subagent · running/)).toBeTruthy()
    expect(screen.queryByText(/undefined/)).toBeNull()
  })

  it('test_matched_task_call_is_hidden_behind_its_card', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[
          {
            id: 't1',
            name: 'task',
            status: 'running',
            input: { subagent_type: 'general', description: 'List valid model IDs' },
          },
        ]}
        subagents={[subagent]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    expect(screen.queryByText(/task · running/)).toBeNull()
    expect(screen.getByText(/general · List valid model IDs/)).toBeTruthy()
  })

  it('test_unmatched_task_call_renders_a_label_not_raw_json', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[
          {
            id: 't1',
            name: 'subagent',
            status: 'running',
            input: { agent: 'oracle', description: 'Review the diff' },
          },
        ]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    expect(screen.getByText('oracle · Review the diff · running')).toBeTruthy()
    expect(screen.queryByText(/"description": "Review the diff"/)).toBeNull()
  })

  it('test_live_region_announces_each_subagent_start_once', () => {
    const { rerender } = render(<ActivityDrawer calls={[]} subagents={[subagent]} />)
    const status = screen.getByRole('status')
    expect(status.textContent).toContain('Started general subagent: List valid model IDs')

    rerender(<ActivityDrawer calls={[]} subagents={[subagent]} />)
    expect(screen.getByRole('status').textContent).toBe(
      'Started general subagent: List valid model IDs',
    )
  })

  it('test_reduced_motion_shows_a_static_start_time_not_a_frozen_zero', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: true })),
    })
    try {
      const user = userEvent.setup()
      render(<ActivityDrawer calls={[]} subagents={[subagent]} />)
      await user.click(screen.getByRole('button', { name: /activity/i }))
      const panel = document.getElementById('activity-panel') as HTMLElement
      const card = within(panel).getByText(/general · List valid model IDs · running · /)
      const start = new Date(subagent.startedAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
      expect(card.textContent).toContain(start)
      expect(card.textContent).not.toContain('0:00')
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia
    }
  })
})
