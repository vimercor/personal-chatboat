/** Smoke test: the composed app renders sidebar, chat view, and composer together. */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import App from './App'
import type { Agent, Message, Thread } from './types'

// jsdom has no scrollIntoView (ChatView auto-scrolls on message changes).
Element.prototype.scrollIntoView = vi.fn()

vi.mock('./api/agents', () => ({
  listAgents: vi.fn(),
  createAgent: vi.fn(),
  updateAgent: vi.fn(),
  deleteAgent: vi.fn(),
}))
vi.mock('./api/threads', () => ({
  listThreads: vi.fn(),
  createThread: vi.fn(),
  getMessages: vi.fn(),
}))
vi.mock('./api/chat', () => ({
  streamChat: vi.fn(),
  redo: vi.fn(),
  enhancePrompt: vi.fn(),
}))

const agent: Agent = {
  id: 1,
  name: 'Assistant',
  system_prompt: 'You are helpful.',
  model: 'openai/gpt-4o-mini',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}
const thread: Thread = {
  id: 10,
  agent_id: 1,
  title: 'First thread',
  created_at: '2026-01-01T00:00:00Z',
}
const message: Message = {
  id: 100,
  thread_id: 10,
  role: 'assistant',
  content: 'Hello from the chat view',
  status: 'complete',
  created_at: '2026-01-01T00:00:01Z',
}

describe('App', () => {
  it('renders sidebar, chat view, and composer together', async () => {
    const { listAgents } = await import('./api/agents')
    const { listThreads, getMessages } = await import('./api/threads')
    vi.mocked(listAgents).mockResolvedValue([agent])
    vi.mocked(listThreads).mockResolvedValue([thread])
    vi.mocked(getMessages).mockResolvedValue([message])

    render(<App />)

    const sidebar = await screen.findByLabelText('Sidebar')
    expect(sidebar).toBeTruthy()
    expect(screen.getByText('First thread')).toBeTruthy()
    // Chat view renders the seeded message.
    await screen.findByText('Hello from the chat view')
    // Composer is present below the chat view.
    expect(screen.getByPlaceholderText('Ask anything…')).toBeTruthy()
    expect(screen.getByRole('button', { name: /send/i })).toBeTruthy()
    await waitFor(() => {
      expect(vi.mocked(getMessages)).toHaveBeenCalled()
    })
  })
})
