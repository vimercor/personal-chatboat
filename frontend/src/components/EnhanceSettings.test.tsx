import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../api/settings', () => ({
  getEnhanceSettings: vi.fn(),
  updateEnhanceSettings: vi.fn(),
}))

import { EnhanceSettings } from './EnhanceSettings'
import { getEnhanceSettings, updateEnhanceSettings } from '../api/settings'

beforeEach(() => {
  cleanup()
  vi.mocked(getEnhanceSettings).mockReset()
  vi.mocked(updateEnhanceSettings).mockReset()
  vi.mocked(getEnhanceSettings).mockResolvedValue({
    model: 'test/model',
    prompt: 'Rewrite this:',
  })
})

describe('EnhanceSettings', () => {
  it('loads the saved values into the fields', async () => {
    render(<EnhanceSettings />)

    expect(await screen.findByDisplayValue('test/model')).toBeTruthy()
    expect(screen.getByDisplayValue('Rewrite this:')).toBeTruthy()
  })

  it('saves edited values and shows Saved', async () => {
    vi.mocked(updateEnhanceSettings).mockResolvedValue({
      model: 'test/other',
      prompt: 'Rewrite differently:',
    })
    const user = userEvent.setup()
    render(<EnhanceSettings />)

    const model = await screen.findByLabelText('Enhance model')
    const prompt = screen.getByLabelText('Enhance instruction')
    await user.clear(model)
    await user.type(model, 'test/other')
    await user.clear(prompt)
    await user.type(prompt, 'Rewrite differently:')
    await user.click(screen.getByRole('button', { name: /save/i }))

    expect(updateEnhanceSettings).toHaveBeenCalledWith({
      model: 'test/other',
      prompt: 'Rewrite differently:',
    })
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('shows the error when saving fails', async () => {
    vi.mocked(updateEnhanceSettings).mockRejectedValue(
      new Error('model must be a provider/model ID'),
    )
    const user = userEvent.setup()
    render(<EnhanceSettings />)

    await screen.findByDisplayValue('test/model')
    await user.click(screen.getByRole('button', { name: /save/i }))

    expect(
      await screen.findByText('model must be a provider/model ID'),
    ).toBeTruthy()
  })
})
