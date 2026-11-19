import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Composer } from './Composer'
import { enhancePrompt } from '../api/chat'
import type { Agent } from '../types'

vi.mock('../api/chat', () => ({
  enhancePrompt: vi.fn(),
}))

const agent: Agent = {
  id: 1,
  name: 'Helper',
  system_prompt: 'be helpful',
  model: 'gpt-x',
  temperature: 0.7,
  created_at: '2026-01-01T00:00:00Z',
}

function setup(overrides: Partial<Parameters<typeof Composer>[0]> = {}) {
  const props = {
    draft: '',
    onDraftChange: vi.fn(),
    onSend: vi.fn(),
    onEnhance: vi.fn(),
    agent,
    onAgentClick: vi.fn(),
    disabled: false,
    ...overrides,
  }
  render(<Composer {...props} />)
  return props
}

beforeEach(() => {
  cleanup()
  vi.mocked(enhancePrompt).mockReset()
})

describe('Composer', () => {
  it('test_enhance_replaces_draft', async () => {
    vi.mocked(enhancePrompt).mockResolvedValue('Better prompt')
    const props = setup({ draft: 'my prompt' })
    await userEvent.click(screen.getByRole('button', { name: /enhance/i }))
    await waitFor(() =>
      expect(props.onDraftChange).toHaveBeenCalledWith('Better prompt'),
    )
    expect(props.onSend).not.toHaveBeenCalled()
  })

  it('test_enhance_disabled_when_empty_and_while_pending', async () => {
    vi.mocked(enhancePrompt).mockImplementation(
      () => new Promise(() => undefined),
    )
    const props = {
      draft: '',
      onDraftChange: vi.fn(),
      onSend: vi.fn(),
      onEnhance: vi.fn(),
      agent,
      onAgentClick: vi.fn(),
      disabled: false,
    }
    const { rerender } = render(<Composer {...props} />)
    const enhance = screen.getByRole('button', {
      name: /enhance/i,
    }) as HTMLButtonElement
    expect(enhance.disabled).toBe(true)

    rerender(<Composer {...props} draft="hello" />)
    expect(enhance.disabled).toBe(false)
    await userEvent.click(enhance)
    await waitFor(() => expect(enhancePrompt).toHaveBeenCalled())
    expect(enhance.disabled).toBe(true)
    expect(props.onSend).not.toHaveBeenCalled()
  })

  it('test_enhance_does_not_double_post', async () => {
    vi.mocked(enhancePrompt).mockResolvedValue('Improved')
    const props = setup({ draft: 'draft text' })
    await userEvent.click(screen.getByRole('button', { name: /enhance/i }))
    await waitFor(() =>
      expect(props.onDraftChange).toHaveBeenCalledWith('Improved'),
    )
    expect(props.onSend).not.toHaveBeenCalled()
  })

  it('test_enhance_error_shown_inline', async () => {
    vi.mocked(enhancePrompt).mockRejectedValue(
      Object.assign(new Error('Enhance failed'), { detail: 'Enhance failed' }),
    )
    setup({ draft: 'some text' })
    await userEvent.click(screen.getByRole('button', { name: /enhance/i }))
    expect(await screen.findByText('Enhance failed')).toBeTruthy()
  })

  it('test_enhance_undo_restores_original', async () => {
    vi.mocked(enhancePrompt).mockResolvedValue('Improved')
    const props = setup({ draft: 'original words' })
    await userEvent.click(screen.getByRole('button', { name: /enhance/i }))
    await waitFor(() =>
      expect(props.onDraftChange).toHaveBeenCalledWith('Improved'),
    )
    await userEvent.click(screen.getByRole('button', { name: /undo/i }))
    expect(props.onDraftChange).toHaveBeenLastCalledWith('original words')
  })

  it('test_enhance_skipped_when_draft_changed_mid_flight', async () => {
    let resolveEnhance: (value: string) => void = () => undefined
    vi.mocked(enhancePrompt).mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveEnhance = resolve
        }),
    )
    const props = {
      draft: 'draft A',
      onDraftChange: vi.fn(),
      onSend: vi.fn(),
      onEnhance: vi.fn(),
      agent,
      onAgentClick: vi.fn(),
      disabled: false,
    }
    const { rerender } = render(<Composer {...props} />)
    await userEvent.click(screen.getByRole('button', { name: /enhance/i }))
    await waitFor(() => expect(enhancePrompt).toHaveBeenCalled())
    // User keeps typing while the enhance request is pending.
    rerender(<Composer {...props} draft="draft A plus the user's new edits" />)
    resolveEnhance('Rewritten draft A')
    await waitFor(() =>
      expect(
        screen.getByText('Draft changed while enhancing — enhance not applied'),
      ).toBeTruthy(),
    )
    expect(props.onDraftChange).not.toHaveBeenCalledWith('Rewritten draft A')
  })

  it('test_send_calls_on_send', async () => {
    const props = setup({ draft: 'hello there' })
    await userEvent.click(screen.getByRole('button', { name: /send/i }))
    expect(props.onSend).toHaveBeenCalledWith('hello there')
    expect(props.onDraftChange).toHaveBeenCalledWith('')
  })
})
