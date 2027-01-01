import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../api/settings', () => ({
  getSuggestionsModel: vi.fn(),
  updateSuggestionsModel: vi.fn(),
}))

vi.mock('../api/models', () => ({
  listModels: vi.fn(),
}))

import { SuggestionsModelSettings } from './SuggestionsModelSettings'
import {
  getSuggestionsModel,
  updateSuggestionsModel,
} from '../api/settings'
import { listModels } from '../api/models'

const models = [
  { id: 'openai/gpt-4', name: 'GPT-4', providerID: 'openai', modelID: 'gpt-4', status: 'active', variants: [] },
]

beforeEach(() => {
  cleanup()
  vi.mocked(getSuggestionsModel).mockReset()
  vi.mocked(updateSuggestionsModel).mockReset()
  vi.mocked(listModels).mockReset()
  vi.mocked(getSuggestionsModel).mockResolvedValue({ model: '' })
  vi.mocked(listModels).mockResolvedValue([])
})

describe('SuggestionsModelSettings', () => {
  it('loads the saved model into the dropdown', async () => {
    vi.mocked(getSuggestionsModel).mockResolvedValue({ model: 'openai/gpt-4' })
    vi.mocked(listModels).mockResolvedValue(models)

    render(<SuggestionsModelSettings />)

    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    expect(select.value).toBe('openai/gpt-4')
  })

  it('loads empty string as the Auto option', async () => {
    vi.mocked(listModels).mockResolvedValue(models)

    render(<SuggestionsModelSettings />)

    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    expect(select.value).toBe('')
    expect(select.selectedOptions[0]?.textContent).toBe(
      'Auto (agent model, else compaction model)',
    )
  })

  it('includes a saved model that is missing from the catalog', async () => {
    vi.mocked(getSuggestionsModel).mockResolvedValue({ model: 'custom/model' })
    vi.mocked(listModels).mockResolvedValue(models)

    render(<SuggestionsModelSettings />)

    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    expect(select.value).toBe('custom/model')
    expect(
      screen.getByRole('option', { name: 'custom/model' }),
    ).toBeTruthy()
  })

  it('falls back to text input when model catalog is unavailable', async () => {
    vi.mocked(listModels).mockRejectedValue(new Error('down'))

    render(<SuggestionsModelSettings />)

    const input = await screen.findByPlaceholderText(/provider\/model/)
    expect(input).toBeTruthy()
  })

  it('saves the model and shows Saved', async () => {
    vi.mocked(listModels).mockResolvedValue(models)
    vi.mocked(updateSuggestionsModel).mockResolvedValue({ model: 'openai/gpt-4' })
    const user = userEvent.setup()

    render(<SuggestionsModelSettings />)

    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    await user.selectOptions(select, 'openai/gpt-4')
    await user.click(screen.getByRole('button', { name: /save/i }))

    expect(updateSuggestionsModel).toHaveBeenCalledWith('openai/gpt-4')
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('saves an empty selection as Auto', async () => {
    vi.mocked(getSuggestionsModel).mockResolvedValue({ model: 'openai/gpt-4' })
    vi.mocked(listModels).mockResolvedValue(models)
    vi.mocked(updateSuggestionsModel).mockResolvedValue({ model: '' })
    const user = userEvent.setup()

    render(<SuggestionsModelSettings />)

    const select = (await screen.findByRole('combobox')) as HTMLSelectElement
    expect(select.value).toBe('openai/gpt-4')
    await user.selectOptions(select, '')
    await user.click(screen.getByRole('button', { name: /save/i }))

    expect(updateSuggestionsModel).toHaveBeenCalledWith('')
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('shows the error when saving fails', async () => {
    vi.mocked(listModels).mockResolvedValue(models)
    vi.mocked(updateSuggestionsModel).mockRejectedValue(
      new Error('model must be a provider/model ID'),
    )
    const user = userEvent.setup()

    render(<SuggestionsModelSettings />)

    await screen.findByRole('combobox')
    await user.click(screen.getByRole('button', { name: /save/i }))

    expect(
      await screen.findByText('model must be a provider/model ID'),
    ).toBeTruthy()
  })

  it('shows a load error when fetch fails', async () => {
    vi.mocked(listModels).mockResolvedValue(models)
    vi.mocked(getSuggestionsModel).mockRejectedValue(
      new Error('Could not load settings'),
    )

    render(<SuggestionsModelSettings />)

    expect(
      await screen.findByText('Could not load settings'),
    ).toBeTruthy()
  })
})
