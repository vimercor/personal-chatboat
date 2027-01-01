import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AgentForm } from './AgentForm'
import { ApiError } from '../api/client'
import type { Agent } from '../types'

vi.mock('../api/models', () => ({
  listModels: vi.fn().mockRejectedValue(new Error('down')),
}))

const agent: Agent = {
  id: 1,
  name: 'Helper',
  system_prompt: 'be helpful',
  model: 'openai/gpt-4o-mini',
  temperature: 0.7,
  memory_key: 'helper-key',
  created_at: '2026-01-01T00:00:00Z',
}

function setup(
  overrides: Partial<Parameters<typeof AgentForm>[0]> = {},
) {
  const props: Parameters<typeof AgentForm>[0] = {
    agent: null,
    onSave: vi.fn().mockResolvedValue(undefined),
    onClose: vi.fn(),
    ...overrides,
  }
  render(<AgentForm {...props} />)
  return props
}

beforeEach(cleanup)

describe('AgentForm', () => {
  it('requires a name before saving', async () => {
    const props = setup()

    await userEvent.type(screen.getByLabelText(/model/i), 'openai/gpt-4o-mini')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Name is required.')).toBeTruthy()
    expect(props.onSave).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
  })

  it('only offers delete in edit mode and closes after a successful delete', async () => {
    const onDelete = vi.fn().mockResolvedValue(undefined)
    const props = setup({ agent, onDelete })

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(onDelete).toHaveBeenCalledOnce())
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('shows delete errors inline and stays open', async () => {
    const onDelete = vi
      .fn()
      .mockRejectedValue(new ApiError(409, 'Agent is in use'))
    const props = setup({ agent, onDelete })

    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))

    expect(await screen.findByText('Agent is in use')).toBeTruthy()
    expect(props.onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })
})
