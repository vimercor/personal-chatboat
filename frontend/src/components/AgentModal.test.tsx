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
  memory_key: 'helper-key',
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

  it('test_model_select_lists_provider_models_and_keeps_current', async () => {
    const modelsMod = await import('../api/models')
    vi.spyOn(modelsMod, 'listModels').mockResolvedValue([
      { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek-V4-Pro', providerID: 'deepseek', modelID: 'deepseek-v4-pro', status: 'active', variants: [] },
      { id: 'deepseek/deepseek-flash', name: 'DeepSeek-V4.1-Flash', providerID: 'deepseek', modelID: 'deepseek-flash', status: 'active', variants: [] },
    ])
    setup() // editing `agent`, whose model (openai/gpt-4o-mini) is NOT in the catalog
    const select = (await screen.findByRole('combobox', {
      name: /model/i,
    })) as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('openai/gpt-4o-mini'))
    // Current model preserved as an option; catalog entries present.
    const options = Array.from(select.options).map((o) => o.value)
    expect(options).toContain('openai/gpt-4o-mini')
    expect(options).toContain('deepseek/deepseek-v4-pro')
    vi.restoreAllMocks()
  })

  it('test_model_catalog_failure_falls_back_to_text_input', async () => {
    const modelsMod = await import('../api/models')
    vi.spyOn(modelsMod, 'listModels').mockRejectedValue(new Error('down'))
    setup({}, { withAgent: false })
    await waitFor(() => {
      const field = screen.getByLabelText(/model/i) as HTMLInputElement
      expect(field.tagName).toBe('INPUT')
      expect(field.placeholder).toBe('provider/model')
    })
    vi.restoreAllMocks()
  })

  it('shows a live agent card preview that updates as the form changes', async () => {
    const modelsMod = await import('../api/models')
    vi.spyOn(modelsMod, 'listModels').mockRejectedValue(new Error('down'))
    setup()

    const preview = screen.getByTestId('agent-preview')
    expect(preview.textContent).toContain('Helper')
    expect(preview.textContent).toContain('openai/gpt-4o-mini')
    expect(preview.textContent).toContain('openai')
    expect(preview.textContent).toContain('helper-key')
    expect(preview.textContent).toContain('0.7')

    const nameField = screen.getByLabelText(/name/i)
    await userEvent.clear(nameField)
    await userEvent.type(nameField, 'Scout')
    const modelField = screen.getByLabelText(/model/i)
    await userEvent.clear(modelField)
    await userEvent.type(modelField, 'deepseek/deepseek-v4.1-flash')
    const tempField = screen.getByLabelText(/temperature/i)
    await userEvent.clear(tempField)
    await userEvent.type(tempField, '1.2')

    expect(preview.textContent).toContain('Scout')
    expect(preview.textContent).toContain('deepseek/deepseek-v4.1-flash')
    expect(preview.textContent).toContain('deepseek')
    expect(preview.textContent).toContain('1.2')
    expect(preview.textContent).not.toContain('openai')
    vi.restoreAllMocks()
  })

  it('test_empty_model_blocked_client_side_without_post', async () => {
    const props = setup({}, { withAgent: false })
    await userEvent.type(screen.getByLabelText(/name/i), 'NoModel')
    await userEvent.type(screen.getByLabelText(/system prompt/i), 'x')
    await userEvent.click(screen.getByRole('button', { name: /save/i }))
    expect(await screen.findByText(/model is required/i)).toBeTruthy()
    expect(props.onSave).not.toHaveBeenCalled()
  })
})
