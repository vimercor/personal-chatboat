import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ActivityDrawer } from './ActivityDrawer'
import { matchedCallIds } from '../lib/subagentView'
import type { SubagentRun, ToolCall } from '../types'

vi.mock('../lib/subagentView', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/subagentView')>()
  return {
    ...actual,
    matchedCallIds: vi.fn(actual.matchedCallIds),
  }
})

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

  it('renders a terminal block for a settled shell call', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[
          {
            id: 't1',
            name: 'bash',
            status: 'success',
            input: { command: 'npm test' },
            output: '10 passed',
          },
        ]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    await user.click(screen.getByText('bash · success'))
    expect(screen.getByText('$ npm test')).toBeTruthy()
    expect(screen.getByText('10 passed')).toBeTruthy()
    expect(screen.queryByText(/"command": "npm test"/)).toBeNull()
    expect(document.querySelector('[data-testid="terminal-block"]')).toBeTruthy()
  })

  it('renders failed shell errors in the danger colour', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[
          {
            id: 't1',
            name: 'BASH',
            status: 'failed',
            input: { cmd: 'make' },
            error: 'make: *** [all] Error 2',
          },
        ]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    await user.click(screen.getByText('BASH · failed'))
    expect(screen.getByText('$ make')).toBeTruthy()
    const error = screen.getByText('make: *** [all] Error 2')
    expect(error.style.color).toBe('var(--danger)')
  })

  it('keeps the old rendering for non-shell calls and failed errors', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[
          {
            id: 'g1',
            name: 'glob',
            status: 'failed',
            input: { pattern: '**/*.ts' },
            error: 'permission denied',
          },
        ]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    await user.click(screen.getByText('glob · failed'))
    expect(screen.getByText(/"pattern": "\*\*\/\*\.ts"/)).toBeTruthy()
    const error = screen.getByText('permission denied')
    expect(error.style.color).toBe('var(--danger)')
    expect(document.querySelector('[data-testid="terminal-block"]')).toBeNull()
  })

  it('falls back to the old rendering when a shell call has no string command', async () => {
    const user = userEvent.setup()
    render(
      <ActivityDrawer
        calls={[
          {
            id: 'b1',
            name: 'bash',
            status: 'success',
            input: { foo: 'bar' },
            output: 'raw',
          },
        ]}
      />,
    )
    await user.click(screen.getByRole('button', { name: /activity/i }))
    await user.click(screen.getByText('bash · success'))
    expect(screen.getByText(/"foo": "bar"/)).toBeTruthy()
    expect(screen.getByText('raw')).toBeTruthy()
    expect(document.querySelector('[data-testid="terminal-block"]')).toBeNull()
  })

  it('caps the expanded activity panel with internal scrolling', async () => {
    const user = userEvent.setup()
    render(<ActivityDrawer calls={calls} />)

    await user.click(screen.getByRole('button', { name: /activity/i }))
    const panel = document.getElementById('activity-panel') as HTMLElement
    expect(panel.className).toContain('max-h-[30dvh]')
    expect(panel.className).toContain('overflow-y-auto')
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

  it('test_memo_skips_matching_when_calls_and_subagents_are_unchanged', () => {
    vi.mocked(matchedCallIds).mockClear()
    const stableCalls = calls
    const stableSubagents = [subagent]
    const { rerender } = render(
      <ActivityDrawer calls={stableCalls} subagents={stableSubagents} />,
    )
    expect(matchedCallIds).toHaveBeenCalledTimes(1)

    rerender(
      <ActivityDrawer
        calls={stableCalls}
        subagents={stableSubagents}
        workspace="/repo"
      />,
    )
    expect(matchedCallIds).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: /activity/i }).textContent).toContain(
      '2 tool calls',
    )

    const updatedCalls: ToolCall[] = [
      ...stableCalls,
      { id: 't3', name: 'glob', status: 'success' },
    ]
    rerender(
      <ActivityDrawer
        calls={updatedCalls}
        subagents={stableSubagents}
        workspace="/repo"
      />,
    )
    expect(matchedCallIds).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('button', { name: /activity/i }).textContent).toContain(
      '3 tool calls',
    )
  })

  it('test_unchanged_call_payloads_are_not_reformatted_on_parent_render', async () => {
    const user = userEvent.setup()
    const payload = { path: 'src/a.ts' }
    const stableCalls: ToolCall[] = [
      { id: 'p1', name: 'read', status: 'success', input: payload },
    ]
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      const { rerender } = render(
        <ActivityDrawer calls={stableCalls} workspace="/one" />,
      )
      await user.click(screen.getByRole('button', { name: /activity/i }))
      const payloadCalls = () =>
        stringify.mock.calls.filter(([value]) => value === payload).length
      const initial = payloadCalls()
      expect(initial).toBeGreaterThan(0)

      rerender(<ActivityDrawer calls={stableCalls} workspace="/two" />)

      expect(payloadCalls()).toBe(initial)
    } finally {
      stringify.mockRestore()
    }
  })
})

const subagent: SubagentRun = {
  id: 'ses_c',
  agent: 'general',
  title: 'List valid model IDs',
  model: 'opencode/deepseek',
  status: 'running',
  startedAt: Date.now() - 42_000,
  calls: [{ id: 'c1', name: 'grep', status: 'success' }],
}

describe('ActivityDrawer subagents', () => {
  it('test_subagents_render_outside_the_collapsed_tool_drawer', () => {
    render(<ActivityDrawer calls={calls} subagents={[subagent]} />)

    // The subagent list is visible without expanding the tool drawer.
    expect(screen.getByText('general · List valid model IDs')).toBeTruthy()
    expect(screen.getByText('opencode/deepseek')).toBeTruthy()
    expect(screen.getByText(/running · 0:4[0-9]/)).toBeTruthy()

    const button = screen.getByRole('button', { name: /activity/i })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.getElementById('activity-panel')).toBeNull()
    // The summary bar no longer counts subagents.
    expect(button.textContent).toContain('2 tool calls')
    expect(button.textContent).not.toMatch(/subagent/i)
  })

  it('test_expanding_drawer_lists_only_non_subagent_calls', async () => {
    const user = userEvent.setup()
    render(<ActivityDrawer calls={calls} subagents={[subagent]} />)

    await user.click(screen.getByRole('button', { name: /activity/i }))
    const panel = document.getElementById('activity-panel') as HTMLElement
    expect(within(panel).getByText('read · success')).toBeTruthy()
    expect(within(panel).queryByText('general · List valid model IDs')).toBeNull()
    expect(within(panel).queryByText('grep · success')).toBeNull()
  })

  it('test_subagents_without_calls_render_without_an_activity_button', () => {
    render(<ActivityDrawer calls={[]} subagents={[subagent]} />)
    expect(screen.getByText('general · List valid model IDs')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /activity/i })).toBeNull()
  })

  it('test_matched_task_call_is_hidden_and_not_counted', async () => {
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
          { id: 't2', name: 'read', status: 'success' },
        ]}
        subagents={[subagent]}
      />,
    )
    const button = screen.getByRole('button', { name: /activity/i })
    expect(button.textContent).toContain('1 tool call')
    expect(button.textContent).not.toContain('2 tool calls')

    await user.click(button)
    const panel = document.getElementById('activity-panel') as HTMLElement
    expect(within(panel).queryByText(/task · running/)).toBeNull()
    expect(within(panel).getByText(/read · success/)).toBeTruthy()
    expect(screen.getByText('general · List valid model IDs')).toBeTruthy()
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
    const { rerender } = render(<ActivityDrawer calls={[]} subagents={[]} />)
    rerender(<ActivityDrawer calls={[]} subagents={[subagent]} />)
    const status = screen.getByRole('status')
    expect(status.textContent).toContain('Started general subagent: List valid model IDs')

    rerender(<ActivityDrawer calls={[]} subagents={[subagent]} />)
    expect(screen.getByRole('status').textContent).toBe(
      'Started general subagent: List valid model IDs',
    )
  })

  it('test_hydrated_runs_are_not_announced_but_new_running_runs_are', () => {
    const persisted: SubagentRun = {
      ...subagent,
      id: 'ses_p',
      agent: 'librarian',
      title: 'Persisted work',
      status: 'success',
      endedAt: subagent.startedAt + 5_000,
    }
    const hydratedRunning: SubagentRun = {
      ...subagent,
      id: 'ses_h',
      title: 'Hydrated running',
    }
    const { rerender } = render(
      <ActivityDrawer calls={[]} subagents={[persisted, hydratedRunning]} />,
    )
    expect(screen.getByRole('status').textContent).toBe('')

    const fresh: SubagentRun = {
      ...subagent,
      id: 'ses_new',
      agent: 'general',
      title: 'Brand new',
    }
    const completedNew: SubagentRun = {
      ...persisted,
      id: 'ses_newer',
      title: 'New completed',
    }
    rerender(
      <ActivityDrawer calls={[]} subagents={[persisted, hydratedRunning, fresh]} />,
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Started general subagent: Brand new',
    )

    rerender(
      <ActivityDrawer
        calls={[]}
        subagents={[persisted, hydratedRunning, fresh, completedNew]}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Started general subagent: Brand new',
    )
  })

  it('test_switching_thread_resets_expanded_and_treats_runs_as_hydrated', async () => {
    const user = userEvent.setup()
    const { rerender } = render(
      <ActivityDrawer threadId={1} calls={calls} subagents={[subagent]} />,
    )
    expect(screen.getByRole('status').textContent).toBe('')
    await user.click(screen.getByRole('button', { name: /activity/i }))
    expect(document.getElementById('activity-panel')).not.toBeNull()

    const otherThreadRun: SubagentRun = {
      ...subagent,
      id: 'ses_other',
      title: 'Other thread run',
      status: 'success',
      endedAt: Date.now(),
    }
    rerender(
      <ActivityDrawer
        threadId={2}
        calls={calls}
        subagents={[otherThreadRun]}
      />,
    )
    expect(
      screen.getByRole('button', { name: /activity/i }).getAttribute('aria-expanded'),
    ).toBe('false')
    expect(document.getElementById('activity-panel')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('')

    const freshOther: SubagentRun = {
      ...subagent,
      id: 'ses_other_new',
      title: 'Other thread new',
    }
    rerender(
      <ActivityDrawer
        threadId={2}
        calls={calls}
        subagents={[otherThreadRun, freshOther]}
      />,
    )
    expect(screen.getByRole('status').textContent).toBe(
      'Started general subagent: Other thread new',
    )
  })
})
