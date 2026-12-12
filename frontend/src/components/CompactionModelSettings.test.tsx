import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../api/settings', () => ({
  getCompactionModel: vi.fn(),
  updateCompactionModel: vi.fn(),
}))

vi.mock('../api/models', () => ({
  listModels: vi.fn(),
}))

import { CompactionModelSettings } from './CompactionModelSettings'
import {
  getCompactionModel,
  updateCompactionModel,
} from '../api/settings'
import { listModels } from '../api/models'

beforeEach(() => {
  cleanup()
  vi.mocked(getCompactionModel).mockReset()
  vi.mocked(updateCompactionModel).mockReset()
  vi.mocked(listModels).mockReset()
  vi.mocked(getCompactionModel).mockResolvedValue({ model: '' })
  vi.mocked(listModels).mockResolvedValue([])
})

describe('CompactionModelSettings', () => {
  it('loads the saved model into the dropdown', async () => {
    vi.mocked(getCompactionModel).mockResolvedValue({ model: 'openai/gpt-4' })
    vi.mocked(listModels).mockResolvedValue([
      { id: 'openai/gpt-4', name: 'GPT-4', providerID: 'openai', modelID: 'gpt-4', status: 'active', variants: [] },
    ])

    render(<CompactionModelSettings />)

    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    expect(select.value).toBe('openai/gpt-4')
  })

  it('loads empty string as "use session default"', async () => {
    vi.mocked(listModels).mockResolvedValue([
      { id: 'openai/gpt-4', name: 'GPT-4', providerID: 'openai', modelID: 'gpt-4', status: 'active', variants: [] },
    ])

    render(<CompactionModelSettings />)

    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    expect(select.value).toBe('')
  })

  it('falls back to text input when model catalog is unavailable', async () => {
    vi.mocked(listModels).mockRejectedValue(new Error('down'))

    render(<CompactionModelSettings />)

    const input = await screen.findByPlaceholderText(/provider\/model/)
    expect(input).toBeTruthy()
  })

  it('saves the model and shows Saved', async () => {
    vi.mocked(listModels).mockResolvedValue([
      { id: 'openai/gpt-4', name: 'GPT-4', providerID: 'openai', modelID: 'gpt-4', status: 'active', variants: [] },
    ])
    vi.mocked(updateCompactionModel).mockResolvedValue({ model: 'openai/gpt-4' })
    const user = userEvent.setup()

    render(<CompactionModelSettings />)

    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    await user.selectOptions(select, 'openai/gpt-4')
    await user.click(screen.getByRole('button', { name: /save/i }))

    expect(updateCompactionModel).toHaveBeenCalledWith('openai/gpt-4')
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('shows the error when saving fails', async () => {
    vi.mocked(listModels).mockResolvedValue([
      { id: 'openai/gpt-4', name: 'GPT-4', providerID: 'openai', modelID: 'gpt-4', status: 'active', variants: [] },
    ])
    vi.mocked(updateCompactionModel).mockRejectedValue(
      new Error('model must be a provider/model ID'),
    )
    const user = userEvent.setup()

    render(<CompactionModelSettings />)

    await screen.findByRole('combobox')
    await user.click(screen.getByRole('button', { name: /save/i }))

    expect(
      await screen.findByText('model must be a provider/model ID'),
    ).toBeTruthy()
  })

  it('shows a load error when fetch fails', async () => {
    vi.mocked(listModels).mockResolvedValue([
      { id: 'openai/gpt-4', name: 'GPT-4', providerID: 'openai', modelID: 'gpt-4', status: 'active', variants: [] },
    ])
    vi.mocked(getCompactionModel).mockRejectedValue(
      new Error('Could not load settings'),
    )

    render(<CompactionModelSettings />)

    expect(
      await screen.findByText('Could not load settings'),
    ).toBeTruthy()
  })
})
