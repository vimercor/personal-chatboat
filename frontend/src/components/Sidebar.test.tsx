import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Sidebar } from './Sidebar'
import type { Agent, Thread } from '../types'

const agents: Agent[] = [
  {
    id: 1,
    name: 'Helper',
    system_prompt: 'be helpful',
    model: 'gpt-x',
    temperature: 0.7,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 2,
    name: 'Critic',
    system_prompt: 'be critical',
    model: 'gpt-x',
    temperature: 0.3,
    created_at: '2026-01-02T00:00:00Z',
  },
]

function thread(id: number, createdAt: string): Thread {
  return { id, agent_id: 1, title: `Thread ${id}`, created_at: createdAt }
}

function setup(overrides: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const props = {
    threads: [] as Thread[],
    activeThreadId: null,
    agents,
    onSelectThread: vi.fn(),
    onNewThread: vi.fn(),
    onNewAgent: vi.fn(),
    onEditAgent: vi.fn(),
    ...overrides,
  }
  render(<Sidebar {...props} />)
  return props
}

beforeEach(() => {
  cleanup()
})

describe('Sidebar', () => {
  it('test_agent_chip_starts_new_thread_with_chosen_agent', async () => {
    const props = setup()
    // The Agents section doubles as the agent picker: clicking an agent
    // starts a NEW thread with that agent.
    await userEvent.click(screen.getByRole('button', { name: 'Critic' }))
    expect(props.onNewThread).toHaveBeenCalledWith(agents[1])
  })

  it('test_groups_threads_by_date', () => {
    const today = new Date()
    const yesterday = new Date(today)
    yesterday.setDate(today.getDate() - 1)
    const eightDaysAgo = new Date(today)
    eightDaysAgo.setDate(today.getDate() - 3)
    const old = new Date(today)
    old.setDate(today.getDate() - 40)
    setup({
      threads: [
        thread(1, today.toISOString()),
        thread(2, yesterday.toISOString()),
        thread(3, eightDaysAgo.toISOString()),
        thread(4, old.toISOString()),
      ],
    })
    expect(screen.getByText('Today')).toBeTruthy()
    expect(screen.getByText('Yesterday')).toBeTruthy()
    expect(screen.getByText('Previous 7 days')).toBeTruthy()
    expect(screen.getByText('Older')).toBeTruthy()
    expect(screen.getByText('Thread 1')).toBeTruthy()
    expect(screen.getByText('Thread 4')).toBeTruthy()
  })

  it('test_new_agent_button_and_thread_selection', async () => {
    const props = setup({ threads: [thread(1, new Date().toISOString())] })
    await userEvent.click(screen.getByText('Thread 1'))
    expect(props.onSelectThread).toHaveBeenCalledWith(1)
    await userEvent.click(screen.getByRole('button', { name: /new agent/i }))
    expect(props.onNewAgent).toHaveBeenCalled()
  })

  it('test_edit_agent_opens_modal', async () => {
    const props = setup()
    // The agents section also offers an edit affordance per agent.
    const editButtons = screen.getAllByRole('button', {
      name: /edit agent /i,
    })
    await userEvent.click(editButtons[0])
    expect(props.onEditAgent).toHaveBeenCalledWith(agents[0])
  })
})
