import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, cleanup, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SubagentList } from './SubagentList'
import type { SubagentRun } from '../types'

const running: SubagentRun = {
  id: 'ses_r',
  agent: 'general',
  title: 'List valid model IDs',
  model: 'opencode/deepseek',
  status: 'running',
  startedAt: Date.now() - 42_000,
  calls: [
    {
      id: 'c1',
      name: 'grep',
      status: 'success',
      input: { pattern: 'x' },
      output: 'match',
    },
    {
      id: 'c2',
      name: 'edit',
      status: 'failed',
      error: 'boom',
    },
  ],
}

const done: SubagentRun = {
  id: 'ses_d',
  agent: 'librarian',
  title: 'Research docs',
  model: 'openai/gpt-4o-mini',
  status: 'success',
  startedAt: 1_000,
  endedAt: 66_000,
  calls: [],
}

const failed: SubagentRun = {
  id: 'ses_f',
  agent: 'oracle',
  title: 'Review diff',
  status: 'failed',
  startedAt: 1_000,
  endedAt: 5_000,
  calls: [],
}

const interrupted: SubagentRun = {
  id: 'ses_i',
  agent: 'general',
  title: 'Interrupted task',
  status: 'interrupted',
  startedAt: 1_000,
  endedAt: 9_000,
  calls: [],
}

beforeEach(cleanup)
afterEach(() => {
  vi.useRealTimers()
})

describe('SubagentList', () => {
  it('test_empty_list_renders_nothing', () => {
    const { container } = render(<SubagentList subagents={[]} />)
    expect(container.firstChild).toBeNull()
  })

  it('test_running_card_shows_static_indicator_model_status_and_elapsed', () => {
    const { container } = render(<SubagentList subagents={[running]} />)

    expect(screen.getByText('general · List valid model IDs')).toBeTruthy()
    expect(screen.getByText('opencode/deepseek')).toBeTruthy()
    expect(screen.getByText(/running · 0:4[0-9]/)).toBeTruthy()
    // The user asked for a static indicator: no spinning animation anywhere.
    expect(container.querySelector('.animate-spin')).toBeNull()
  })

  it('test_ended_cards_show_glyph_status_label_and_duration', () => {
    render(<SubagentList subagents={[done, failed, interrupted]} />)

    expect(screen.getAllByRole('listitem')).toHaveLength(3)

    const doneCard = screen.getByText('librarian · Research docs').closest('li') as HTMLElement
    expect(within(doneCard).getByText('✓')).toBeTruthy()
    expect(within(doneCard).getByText(/done · 1:05/)).toBeTruthy()

    const failedCard = screen.getByText('oracle · Review diff').closest('li') as HTMLElement
    expect(within(failedCard).getByText('✕')).toBeTruthy()
    expect(within(failedCard).getByText(/failed · 0:04/)).toBeTruthy()

    const interruptedCard = screen
      .getByText('general · Interrupted task')
      .closest('li') as HTMLElement
    expect(within(interruptedCard).getByText('—')).toBeTruthy()
    expect(within(interruptedCard).getByText(/interrupted · 0:08/)).toBeTruthy()
  })

  it('test_card_mentions_hidden_older_calls_when_calls_total_is_larger', async () => {
    const user = userEvent.setup()
    const capped: SubagentRun = {
      ...running,
      status: 'success',
      endedAt: 50_000,
      callsTotal: 25,
    }
    render(<SubagentList subagents={[capped]} />)

    await user.click(screen.getByText('general · List valid model IDs'))
    expect(screen.getByText('Showing latest 2 of 25 tool calls')).toBeTruthy()
  })

  it('test_expanding_a_card_shows_nested_tool_calls_and_payloads', async () => {
    const user = userEvent.setup()
    render(<SubagentList subagents={[running]} />)

    const card = screen
      .getByText('general · List valid model IDs')
      .closest('details') as HTMLElement
    await user.click(screen.getByText('general · List valid model IDs'))

    expect(within(card).getByText('grep · success')).toBeTruthy()
    expect(within(card).getByText('edit · failed')).toBeTruthy()

    await user.click(within(card).getByText('grep · success'))
    expect(within(card).getByText('match')).toBeTruthy()
    expect(within(card).getByText(/"pattern": "x"/)).toBeTruthy()

    await user.click(within(card).getByText('edit · failed'))
    expect(within(card).getByText('boom')).toBeTruthy()
  })

  it('test_running_elapsed_updates_each_second', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:10.000Z'))
    render(
      <SubagentList
        subagents={[
          {
            ...running,
            startedAt: Date.parse('2026-01-01T00:00:05.000Z'),
          },
        ]}
      />,
    )
    expect(screen.getByText(/running · 0:05/)).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(1_000)
    })
    expect(screen.getByText(/running · 0:06/)).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(3_000)
    })
    expect(screen.getByText(/running · 0:09/)).toBeTruthy()
  })

  it('test_reduced_motion_shows_static_elapsed_without_ticking', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:10.000Z'))
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: true })),
    })
    try {
      render(
        <SubagentList
          subagents={[
            {
              ...running,
              startedAt: Date.parse('2026-01-01T00:00:05.000Z'),
            },
          ]}
        />,
      )
      expect(screen.getByText(/running · 0:05/)).toBeTruthy()

      act(() => {
        vi.advanceTimersByTime(5_000)
      })
      expect(screen.getByText(/running · 0:05/)).toBeTruthy()
      expect(screen.queryByText(/running · 0:10/)).toBeNull()
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia
    }
  })

  it('test_missing_agent_and_title_fall_back_to_placeholder', () => {
    render(<SubagentList subagents={[{ ...running, agent: '', title: '' }]} />)
    expect(screen.getByText('subagent')).toBeTruthy()
    expect(screen.queryByText(/undefined/)).toBeNull()
  })

  it('test_header_summarizes_tasks_and_running_count', () => {
    render(<SubagentList subagents={[running, done, failed]} />)

    const header = screen.getByRole('button', { name: /subagents/i })
    expect(header.textContent).toBe('Subagents · 3 tasks · 1 running')
    expect(header.getAttribute('aria-expanded')).toBe('true')
  })

  it('test_collapsing_the_block_hides_cards_and_keeps_the_summary', async () => {
    const user = userEvent.setup()
    render(<SubagentList subagents={[running, done]} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(2)

    const header = screen.getByRole('button', { name: /subagents/i })
    await user.click(header)

    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
    // The one-line summary stays so tasks remain trackable while folded.
    expect(screen.getByText('Subagents · 2 tasks · 1 running')).toBeTruthy()

    await user.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
  })

  it('test_caps_the_expanded_list_with_internal_scrolling', () => {
    render(<SubagentList subagents={[running, done]} />)

    const list = screen.getByRole('list', { name: 'Subagents' })
    expect(list.className).toContain('max-h-[35vh]')
    expect(list.className).toContain('overflow-y-auto')
  })

  it('test_memo_skips_render_and_payload_formatting_when_subagents_are_unchanged', () => {
    let statusReads = 0
    const payload = { nested: { big: 'value' } }
    const run: SubagentRun = {
      ...done,
      calls: [{ id: 'c1', name: 'read', status: 'success', output: payload }],
    }
    Object.defineProperty(run, 'status', {
      configurable: true,
      enumerable: true,
      get() {
        statusReads += 1
        return 'success' as const
      },
    })
    const subagents = [run]
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      const { rerender } = render(<SubagentList subagents={subagents} />)
      expect(screen.getByText('librarian · Research docs')).toBeTruthy()
      const payloadCalls = () =>
        stringify.mock.calls.filter(([value]) => value === payload).length
      const initialReads = statusReads
      const initialStringifies = payloadCalls()
      expect(initialStringifies).toBe(1)

      rerender(<SubagentList subagents={subagents} />)

      expect(statusReads).toBe(initialReads)
      expect(payloadCalls()).toBe(initialStringifies)
    } finally {
      stringify.mockRestore()
    }
  })

  it('test_elapsed_tick_does_not_reformat_unchanged_call_payloads', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:10.000Z'))
    const payload = { pattern: 'tick' }
    const run: SubagentRun = {
      ...running,
      startedAt: Date.parse('2026-01-01T00:00:05.000Z'),
      calls: [{ id: 'c1', name: 'grep', status: 'success', input: payload }],
    }
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      render(<SubagentList subagents={[run]} />)
      const payloadCalls = () =>
        stringify.mock.calls.filter(([value]) => value === payload).length
      expect(payloadCalls()).toBe(1)

      act(() => {
        vi.advanceTimersByTime(1_000)
      })

      expect(screen.getByText(/running · 0:06/)).toBeTruthy()
      expect(payloadCalls()).toBe(1)
    } finally {
      stringify.mockRestore()
    }
  })

  it('test_changed_subagent_call_output_updates_rendered_text', () => {
    const first: SubagentRun = {
      ...done,
      calls: [{ id: 'c1', name: 'read', status: 'success', output: 'first output' }],
    }
    const { rerender } = render(<SubagentList subagents={[first]} />)
    expect(screen.getByText('first output')).toBeTruthy()

    const updated: SubagentRun = {
      ...first,
      calls: [{ id: 'c1', name: 'read', status: 'success', output: 'second output' }],
    }
    rerender(<SubagentList subagents={[updated]} />)

    expect(screen.getByText('second output')).toBeTruthy()
    expect(screen.queryByText('first output')).toBeNull()
  })
})
