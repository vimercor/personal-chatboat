import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AgentModal } from './AgentModal'
import { ApiError } from '../api/client'
import type { Agent } from '../types'

const agent: Agent = {
  id: 1,
  name: 'Helper',
  system_prompt: 'be helpful',
  model: 'openai/gpt-4o-mini',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}

function setup(
  overrides: Partial<Parameters<typeof AgentModal>[0]> = {},
  { withAgent = true }: { withAgent?: boolean } = {},
) {
  const props = {
    agent: withAgent ? agent : null,
    onSave: vi.fn(),
    onDelete: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  }
  render(<AgentModal {...props} />)
  return props
}

/** usage: setup({}, { withAgent: false }) */

beforeEach(() => {
  cleanup()
})

describe('AgentModal', () => {
  it('test_agent_modal_saves_system_prompt', async () => {
    const props = setup()
    const promptField = screen.getByLabelText(/system prompt/i)
    await userEvent.clear(promptField)
    await userEvent.type(promptField, 'answer tersely')
    await userEvent.click(screen.getByRole('button', { name: /save/i }))
    await waitFor(() =>
      expect(props.onSave).toHaveBeenCalledWith(
        expect.objectContaining({ system_prompt: 'answer tersely' }),
      ),
    )
  })

  it('test_agent_modal_shows_delete_error_when_in_use', async () => {
    const props = setup()
    vi.mocked(props.onDelete).mockRejectedValue(
      new ApiError(409, 'Agent is in use by existing threads'),
    )
    await userEvent.click(screen.getByRole('button', { name: /delete/i }))
    expect(await screen.findByText('Agent is in use by existing threads')).toBeTruthy()
    // The agent stays editable; the modal did not close.
    expect(props.onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /save/i })).toBeTruthy()
  })

  it('test_create_mode_starts_blank', async () => {
    setup({}, { withAgent: false })
    expect((screen.getByLabelText(/name/i) as HTMLInputElement).value).toBe('')
    await userEvent.type(screen.getByLabelText(/name/i), 'Scout')
    await userEvent.type(screen.getByLabelText(/model/i), 'openai/gpt-4o-mini')
    await userEvent.type(screen.getByLabelText(/system prompt/i), 'explore')
    await userEvent.click(screen.getByRole('button', { name: /save/i }))
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /save/i })).toBeTruthy(),
    )
    expect(screen.queryByRole('button', { name: /delete/i })).toBeNull()
  })
})
