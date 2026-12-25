import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../api/settings', () => ({
  getProvider: vi.fn(),
  saveProviderKey: vi.fn(),
  removeProviderKey: vi.fn(),
}))

import { ProviderSettings } from './ProviderSettings'
import { getProvider, removeProviderKey, saveProviderKey } from '../api/settings'

const OPENROUTER = 'https://openrouter.ai/api/v1'

beforeEach(() => {
  cleanup()
  vi.mocked(getProvider).mockReset()
  vi.mocked(saveProviderKey).mockReset()
  vi.mocked(removeProviderKey).mockReset()
  vi.mocked(getProvider).mockResolvedValue({
    base_url: OPENROUTER,
    configured: false,
    hint: '••••',
  })
})

describe('ProviderSettings', () => {
  it('shows the base URL and not-configured state', async () => {
    render(<ProviderSettings />)

    expect(await screen.findByText(OPENROUTER)).toBeTruthy()
    expect(screen.getByText(/not configured/i)).toBeTruthy()
  })

  it('shows the masked hint when a key is configured', async () => {
    vi.mocked(getProvider).mockResolvedValue({
      base_url: OPENROUTER,
      configured: true,
      hint: '…efgh',
    })
    render(<ProviderSettings />)

    expect(await screen.findByText(/…efgh/)).toBeTruthy()
  })

  it('saves a typed key and reports success', async () => {
    vi.mocked(saveProviderKey).mockResolvedValue({
      base_url: OPENROUTER,
      configured: true,
      hint: '…efgh',
    })
    const user = userEvent.setup()
    render(<ProviderSettings />)

    await screen.findByText(OPENROUTER)
    await user.type(screen.getByLabelText(/api key/i), 'sk-or-v1-abcdefgh')
    await user.click(screen.getByRole('button', { name: /save & test/i }))

    expect(saveProviderKey).toHaveBeenCalledWith('sk-or-v1-abcdefgh')
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it('warns when the engine did not reload after a save', async () => {
    vi.mocked(saveProviderKey).mockResolvedValue({
      base_url: OPENROUTER,
      configured: true,
      hint: '…efgh',
      opencode_reloaded: false,
    })
    const user = userEvent.setup()
    render(<ProviderSettings />)

    await screen.findByText(OPENROUTER)
    await user.type(screen.getByLabelText(/api key/i), 'sk-or-v1-abcdefgh')
    await user.click(screen.getByRole('button', { name: /save & test/i }))

    const status = await screen.findByRole('status')
    expect(status.textContent).toContain('OpenCode did not reload')
    // A bare "Saved" would hide why the next chat is about to fail.
    expect(screen.queryByText('Saved')).toBeNull()
  })

  it('shows the provider error verbatim when saving fails', async () => {
    vi.mocked(saveProviderKey).mockRejectedValue(
      new Error(
        "The provider's TLS certificate is not valid yet, so your system clock is behind. Fix: run `sudo timedatectl set-ntp true`, then retry.",
      ),
    )
    const user = userEvent.setup()
    render(<ProviderSettings />)

    await screen.findByText(OPENROUTER)
    await user.type(screen.getByLabelText(/api key/i), 'sk-or-v1-abcdefgh')
    await user.click(screen.getByRole('button', { name: /save & test/i }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('your system clock is behind')
  })

  it('removes the key and returns to not configured', async () => {
    vi.mocked(getProvider).mockResolvedValue({
      base_url: OPENROUTER,
      configured: true,
      hint: '…efgh',
    })
    vi.mocked(removeProviderKey).mockResolvedValue({
      base_url: OPENROUTER,
      configured: false,
      hint: '••••',
    })
    const user = userEvent.setup()
    render(<ProviderSettings />)

    await screen.findByText(/…efgh/)
    await user.click(screen.getByRole('button', { name: /remove key/i }))

    expect(removeProviderKey).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/not configured/i)).toBeTruthy()
  })
})
