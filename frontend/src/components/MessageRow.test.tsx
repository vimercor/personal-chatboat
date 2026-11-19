/** Tests for MessageRow: markdown rendering and hover redo on assistant messages. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MessageRow } from './MessageRow'
import type { Message } from '../types'

function msg(partial: Partial<Message> = {}): Message {
  return {
    id: 1,
    thread_id: 1,
    role: 'assistant',
    content: 'Hello',
    status: 'complete',
    created_at: '2026-01-01T00:00:00Z',
    ...partial,
  }
}

beforeEach(() => cleanup())

describe('MessageRow', () => {
  it('renders markdown content in assistant messages', () => {
    render(
      <MessageRow message={msg({ content: 'Bold **text** here' })} canRedo={false} />,
    )
    expect(screen.getByText('text')).toBeTruthy()
    expect(screen.getByText((_, el) => el?.tagName === 'STRONG')).toBeTruthy()
  })

  it('shows the redo button only for redoable assistant messages and calls onRedo', async () => {
    const onRedo = vi.fn()
    const { rerender } = render(<MessageRow message={msg()} onRedo={onRedo} canRedo />)
    const button = screen.getByRole('button', { name: /redo/i })
    await userEvent.click(button)
    expect(onRedo).toHaveBeenCalledOnce()

    // Non-redoable: button is absent (user message or not last)
    rerender(<MessageRow message={msg()} onRedo={onRedo} canRedo={false} />)
    expect(screen.queryByRole('button', { name: /redo/i })).toBeNull()
    rerender(
      <MessageRow message={msg({ role: 'user' })} onRedo={onRedo} canRedo />,
    )
    expect(screen.queryByRole('button', { name: /redo/i })).toBeNull()
  })
})
