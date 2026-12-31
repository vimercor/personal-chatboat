import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useState } from 'react'
import { render, screen, waitFor, cleanup, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Composer } from './Composer'
import { enhancePrompt } from '../api/chat'
import { writePrompts } from '../lib/promptLibrary'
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

  it('returns focus to the composer after clicking Send', async () => {
    setup({ draft: 'hello' })
    const box = screen.getByRole('textbox', { name: 'Message draft' })
    await userEvent.click(screen.getByRole('button', { name: /^send$/i }))

    expect(document.activeElement).toBe(box)
  })

  it('returns focus to the composer after Enter', () => {
    setup({ draft: 'hello' })
    const box = screen.getByRole('textbox', { name: 'Message draft' })
    screen.getByRole('button', { name: /^send$/i }).focus()

    fireEvent.keyDown(box, { key: 'Enter' })

    expect(document.activeElement).toBe(box)
  })

  it('shows compact button inside the context panel when onCompact is provided', async () => {
    setup({ onCompact: vi.fn() })
    expect(screen.queryByRole('button', { name: 'Compact conversation' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Context usage' }))
    expect(screen.getByRole('button', { name: 'Compact conversation' })).toBeTruthy()
  })

  it('hides compact button when onCompact is undefined', async () => {
    setup({ contextUsage: { used: 12000, limit: 100000 } })
    await userEvent.click(screen.getByRole('button', { name: 'Context usage' }))
    expect(screen.queryByRole('button', { name: 'Compact conversation' })).toBeNull()
  })

  it('calls onCompact when compact button is clicked', async () => {
    const onCompact = vi.fn()
    setup({ onCompact })
    await userEvent.click(screen.getByRole('button', { name: 'Context usage' }))
    await userEvent.click(screen.getByRole('button', { name: 'Compact conversation' }))
    expect(onCompact).toHaveBeenCalled()
  })

  it('disables compact button when compactDisabled is true', async () => {
    setup({ onCompact: vi.fn(), compactDisabled: true })
    await userEvent.click(screen.getByRole('button', { name: 'Context usage' }))
    expect((screen.getByRole('button', { name: 'Compact conversation' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows Compacting… label when compacting is true', async () => {
    setup({ onCompact: vi.fn(), compacting: true })
    await userEvent.click(screen.getByRole('button', { name: 'Context usage' }))
    expect(screen.getByRole('button', { name: 'Compact conversation' }).textContent).toBe('Compacting…')
  })

  it('keeps Enhance and Send in the right rail and Compact inside the context panel', async () => {
    setup({ draft: 'hello', onCompact: vi.fn() })
    expect(screen.getByRole('button', { name: /Enhance/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Send/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Compact/ })).toBeNull()
    const rightRail = document.querySelector(
      '[data-composer-right-rail]',
    ) as HTMLElement
    expect(rightRail).toBeTruthy()
    expect(
      rightRail.contains(screen.getByRole('button', { name: /Enhance/ })),
    ).toBe(true)
    expect(
      rightRail.contains(screen.getByRole('button', { name: /Send/ })),
    ).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: 'Context usage' }))
    expect(screen.getByRole('button', { name: /Compact/ })).toBeTruthy()
    const shell = document.querySelector('[data-composer-shell]') as HTMLElement
    expect(shell).toBeTruthy()
    expect(shell.style.borderColor).toBe('')
    expect(shell.className).toContain('border-[var(--edge)]')
    expect(shell.className).toContain('focus-within:border-[var(--accent)]')
  })

  it('passes contextUsage to the context ring', () => {
    setup({ contextUsage: { used: 12000, limit: 100000 } })
    const trigger = screen.getByRole('button', { name: 'Context usage' })
    expect(trigger.textContent).toContain('12%')
  })

  it('forwards compacted context usage to the context ring', async () => {
    setup({
      contextUsage: { used: 12000, limit: 100000, compacted: true },
    })
    const trigger = screen.getByRole('button', { name: 'Context usage' })
    expect(trigger.textContent).toContain('Compacted')
    expect(trigger.textContent).not.toContain('%')
  })

  it('shows Stop instead of Send while streaming and calls onStop', async () => {
    const onStop = vi.fn()
    setup({ draft: 'hello', streaming: true, onStop })
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
    const stop = screen.getByRole('button', { name: 'Stop generating' })
    await userEvent.click(stop)
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('renders a circular Send button with aria-label Send when not streaming', () => {
    setup({ draft: 'hello' })
    const send = screen.getByRole('button', { name: 'Send' })
    expect(send.className).toContain('rounded-full')
  })

  it('shows the draft restored note and hides it on Dismiss', async () => {
    setup({ draft: 'recovered text', restoredDraft: 'recovered text' })
    expect(screen.getByText('Draft restored')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Draft restored')).toBeNull()
  })

  it('does not show the draft restored note when restoredDraft is empty', () => {
    setup({ restoredDraft: '' })
    expect(screen.queryByText('Draft restored')).toBeNull()
  })

  it('re-shows the draft restored note when the restored draft changes after Dismiss', async () => {
    const props = {
      draft: 'first draft',
      onDraftChange: vi.fn(),
      onSend: vi.fn(),
      onEnhance: vi.fn(),
      agent,
      onAgentClick: vi.fn(),
      disabled: false,
      restoredDraft: 'first draft',
    }
    const { rerender } = render(<Composer {...props} />)
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByText('Draft restored')).toBeNull()

    rerender(
      <Composer
        {...props}
        draft="second draft"
        restoredDraft="second draft"
      />,
    )
    expect(screen.getByText('Draft restored')).toBeTruthy()
  })

  it('focuses the textarea only when focusRequest changes, not on mount', () => {
    const props = {
      draft: 'hello',
      onDraftChange: vi.fn(),
      onSend: vi.fn(),
      onEnhance: vi.fn(),
      agent,
      onAgentClick: vi.fn(),
      disabled: false,
    }
    const { rerender } = render(<Composer {...props} focusRequest={3} />)
    const box = screen.getByRole('textbox', {
      name: 'Message draft',
    }) as HTMLTextAreaElement
    expect(document.activeElement).not.toBe(box)

    rerender(<Composer {...props} focusRequest={4} />)
    expect(document.activeElement).toBe(box)
  })

  it('starts the textarea at one row and auto-grows up to 200px', () => {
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
    const box = screen.getByRole('textbox', {
      name: 'Message draft',
    }) as HTMLTextAreaElement
    expect(box.rows).toBe(1)
    let scrollHeight = 80
    Object.defineProperty(box, 'scrollHeight', {
      configurable: true,
      get: () => scrollHeight,
    })

    rerender(<Composer {...props} draft="one line" />)
    expect(box.style.height).toBe('80px')

    scrollHeight = 320
    rerender(<Composer {...props} draft={'line\n'.repeat(30)} />)
    expect(box.style.height).toBe('200px')
  })

  it('renders the toolbar below the textarea', () => {
    setup({ toolbar: <div data-testid="persona-toolbar">toolbar</div> })
    const textarea = screen.getByRole('textbox', { name: 'Message draft' })
    const toolbar = screen.getByTestId('persona-toolbar')
    expect(
      textarea.compareDocumentPosition(toolbar) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })
})

function PickerHarness({
  onSearchFiles,
  onSend,
}: {
  onSearchFiles: (query: string) => Promise<string[]>
  onSend: (text: string) => void
}) {
  const [draft, setDraft] = useState('')
  return (
    <Composer
      draft={draft}
      onDraftChange={setDraft}
      onSend={onSend}
      agent={agent}
      onAgentClick={() => undefined}
      disabled={false}
      onSearchFiles={onSearchFiles}
    />
  )
}

describe('Composer at-file picker', () => {
  const files = ['README.md', 'src/app.tsx']

  it('test_at_picker_enter_inserts_path_without_sending', async () => {
    const onSearchFiles = vi.fn().mockResolvedValue(files)
    const onSend = vi.fn()
    render(<PickerHarness onSearchFiles={onSearchFiles} onSend={onSend} />)
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, 'look at @REA')
    expect(await screen.findByText('README.md')).toBeTruthy()
    await userEvent.keyboard('{Enter}')
    expect((textarea as HTMLTextAreaElement).value).toBe('look at @README.md ')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('test_at_picker_escape_closes_and_keeps_draft', async () => {
    const onSearchFiles = vi.fn().mockResolvedValue(files)
    render(<PickerHarness onSearchFiles={onSearchFiles} onSend={vi.fn()} />)
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, 'look at @REA')
    expect(await screen.findByText('README.md')).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByText('README.md')).toBeNull()
    expect((textarea as HTMLTextAreaElement).value).toBe('look at @REA')
  })

  it('test_at_picker_click_inserts_path', async () => {
    const onSearchFiles = vi.fn().mockResolvedValue(files)
    render(<PickerHarness onSearchFiles={onSearchFiles} onSend={vi.fn()} />)
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, 'see @')
    await userEvent.click(await screen.findByText('README.md'))
    expect((textarea as HTMLTextAreaElement).value).toBe('see @README.md ')
  })

  it('shows an empty state when the workspace search returns no files', async () => {
    render(
      <PickerHarness
        onSearchFiles={vi.fn().mockResolvedValue([])}
        onSend={vi.fn()}
      />,
    )
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, 'see @')
    expect(await screen.findByText('No workspace files found')).toBeTruthy()
    expect(screen.queryByRole('option')).toBeNull()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByText('No workspace files found')).toBeNull()
    expect((textarea as HTMLTextAreaElement).value).toBe('see @')
  })
})

const slashItems = [
  { kind: 'command' as const, name: 'init', description: 'Initialize project' },
  { kind: 'skill' as const, name: 'review', description: 'Review code' },
]

function SlashHarness({
  onSend,
  initialDraft = '',
  items = slashItems,
}: {
  onSend: (text: string) => void
  initialDraft?: string
  items?: typeof slashItems
}) {
  const [draft, setDraft] = useState(initialDraft)
  return (
    <Composer
      draft={draft}
      onDraftChange={setDraft}
      onSend={onSend}
      agent={agent}
      onAgentClick={() => undefined}
      disabled={false}
      slashItems={items}
    />
  )
}

function HistoryHarness({
  history,
  items,
}: {
  history: string[]
  items?: typeof slashItems
}) {
  const [draft, setDraft] = useState('')
  return (
    <Composer
      draft={draft}
      onDraftChange={setDraft}
      onSend={() => undefined}
      agent={agent}
      onAgentClick={() => undefined}
      disabled={false}
      slashItems={items}
      inputHistory={history}
    />
  )
}

describe('Composer input history', () => {
  it('recalls previous drafts with ArrowUp and restores the saved draft with ArrowDown', async () => {
    render(<HistoryHarness history={['first', 'second']} />)
    const textarea = screen.getByLabelText('Message draft') as HTMLTextAreaElement
    await userEvent.type(textarea, 'draft')
    await userEvent.keyboard('{ArrowUp}')
    expect(textarea.value).toBe('second')
    await userEvent.keyboard('{ArrowUp}')
    expect(textarea.value).toBe('first')
    await userEvent.keyboard('{ArrowDown}')
    expect(textarea.value).toBe('second')
    await userEvent.keyboard('{ArrowDown}')
    expect(textarea.value).toBe('draft')
  })

  it('does not recall history when the caret is not on the first line and resets after typing', async () => {
    render(<HistoryHarness history={['older']} />)
    const textarea = screen.getByLabelText('Message draft') as HTMLTextAreaElement
    await userEvent.type(textarea, 'line1{Shift>}{Enter}{/Shift}line2')
    await userEvent.keyboard('{ArrowUp}')
    expect(textarea.value).toBe('line1\nline2')
    await userEvent.clear(textarea)
    await userEvent.keyboard('{ArrowUp}')
    expect(textarea.value).toBe('older')
    await userEvent.type(textarea, '!')
    expect(textarea.value).toBe('older!')
    await userEvent.keyboard('{ArrowUp}')
    expect(textarea.value).toBe('older')
    await userEvent.keyboard('{ArrowDown}')
    expect(textarea.value).toBe('older!')
  })

  it('resets history browsing when selecting a slash item after recalling a draft', async () => {
    render(<HistoryHarness history={['older', '/init']} items={slashItems} />)
    const textarea = screen.getByLabelText('Message draft') as HTMLTextAreaElement
    await userEvent.type(textarea, 'draft')
    await userEvent.keyboard('{ArrowUp}')
    expect(textarea.value).toBe('/init')
    await screen.findByRole('listbox', { name: 'Slash commands' })
    fireEvent.click(screen.getByRole('option', { name: /\/init/ }))
    expect(textarea.value).toBe('/init ')
    await userEvent.keyboard('{ArrowDown}')
    expect(textarea.value).toBe('/init ')
  })

  it('lets the slash menu take precedence over history navigation', async () => {
    render(<HistoryHarness history={['older']} items={slashItems} />)
    const textarea = screen.getByLabelText('Message draft') as HTMLTextAreaElement
    await userEvent.type(textarea, '/')
    await screen.findByRole('listbox', { name: 'Slash commands' })
    await userEvent.keyboard('{ArrowDown}')
    expect(textarea.value).toBe('/')
  })
})

describe('Composer slash menu', () => {
  it('typing /in shows commands and Enter inserts the command without sending', async () => {
    const onSend = vi.fn()
    render(<SlashHarness onSend={onSend} />)
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, '/in')

    const listbox = await screen.findByRole('listbox', { name: 'Slash commands' })
    expect(within(listbox).getByText('/init')).toBeTruthy()
    expect(within(listbox).queryByText('/review')).toBeNull()

    await userEvent.keyboard('{Enter}')
    expect((textarea as HTMLTextAreaElement).value).toBe('/init ')
    expect(onSend).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(textarea)
    expect(screen.queryByRole('listbox', { name: 'Slash commands' })).toBeNull()
  })

  it('selecting a skill inserts /skill-id into the draft so text can follow', async () => {
    const onSend = vi.fn()
    render(<SlashHarness onSend={onSend} />)
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, '/rev')
    await userEvent.click(await screen.findByText('/review'))
    expect((textarea as HTMLTextAreaElement).value).toBe('/review ')
    expect(onSend).not.toHaveBeenCalled()
    await userEvent.type(textarea, 'check this')
    expect((textarea as HTMLTextAreaElement).value).toBe('/review check this')
  })

  it('separates commands and skills with headings and navigates across groups', async () => {
    render(<SlashHarness onSend={vi.fn()} />)
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, '/')
    const listbox = await screen.findByRole('listbox', {
      name: 'Slash commands',
    })
    expect(within(listbox).getByRole('heading', { name: 'Commands' })).toBeTruthy()
    expect(within(listbox).getByRole('heading', { name: 'Skills' })).toBeTruthy()
    await userEvent.keyboard('{ArrowDown}')
    await userEvent.keyboard('{Enter}')
    expect((textarea as HTMLTextAreaElement).value).toBe('/review ')
  })

  it('scrolls the active slash and mention option into view', async () => {
    const scrollIntoView = vi.fn()
    const original = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scrollIntoView
    try {
      render(<SlashHarness onSend={vi.fn()} />)
      const textarea = screen.getByLabelText('Message draft')
      await userEvent.type(textarea, '/')
      await userEvent.keyboard('{ArrowDown}')
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
      scrollIntoView.mockClear()
      cleanup()
      render(
        <PickerHarness
          onSearchFiles={vi.fn().mockResolvedValue(['a.ts', 'b.ts'])}
          onSend={vi.fn()}
        />,
      )
      const picker = screen.getByLabelText('Message draft')
      await userEvent.type(picker, '@')
      await screen.findByText('a.ts')
      await userEvent.keyboard('{ArrowDown}')
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    } finally {
      HTMLElement.prototype.scrollIntoView = original
    }
  })

  it('ArrowDown and Tab navigate and select the highlighted row', async () => {
    const onSend = vi.fn()
    render(<SlashHarness onSend={onSend} />)
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, '/')
    await screen.findByRole('listbox', { name: 'Slash commands' })

    await userEvent.keyboard('{ArrowDown}')
    await userEvent.keyboard('{ArrowUp}')
    await userEvent.keyboard('{Tab}')
    expect((textarea as HTMLTextAreaElement).value).toBe('/init ')
  })

  it('does not open for slash inside prose or paths and sends them as text', async () => {
    for (const text of ['and/or', 'src/a/b']) {
      const onSend = vi.fn()
      cleanup()
      render(<SlashHarness onSend={onSend} />)
      const textarea = screen.getByLabelText('Message draft')
      await userEvent.type(textarea, text)
      expect(screen.queryByRole('listbox', { name: 'Slash commands' })).toBeNull()
      await userEvent.keyboard('{Enter}')
      expect(onSend).toHaveBeenCalledWith(text)
    }
  })

  it('Escape closes the slash menu and preserves the draft', async () => {
    const onSend = vi.fn()
    render(<SlashHarness onSend={onSend} />)
    const textarea = screen.getByLabelText('Message draft')
    await userEvent.type(textarea, '/in')
    await screen.findByRole('listbox', { name: 'Slash commands' })

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: 'Slash commands' })).toBeNull()
    expect((textarea as HTMLTextAreaElement).value).toBe('/in')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('does not open when no slash items are supplied', async () => {
    setup({ draft: '/' })
    expect(screen.queryByRole('listbox', { name: 'Slash commands' })).toBeNull()
  })
})

function PromptHarness({
  initialDraft = '',
  onSend = vi.fn(),
}: {
  initialDraft?: string
  onSend?: (text: string) => void
}) {
  const [draft, setDraft] = useState(initialDraft)
  return (
    <Composer
      draft={draft}
      onDraftChange={setDraft}
      onSend={onSend}
      agent={agent}
      onAgentClick={() => undefined}
      disabled={false}
    />
  )
}

describe('Composer prompt library', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('saves the current draft as a prompt and inserts it later', async () => {
    render(<PromptHarness initialDraft="Explain this code" />)
    await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
    await userEvent.type(screen.getByLabelText('Prompt title'), 'Explain')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('button', { name: 'Explain' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Explain' }))
    expect(
      (screen.getByLabelText('Message draft') as HTMLTextAreaElement).value,
    ).toBe('Explain this code\n\nExplain this code')
    expect(screen.queryByLabelText('Prompt title')).toBeNull()
  })

  it('disables Save when the title or draft is blank', async () => {
    render(<PromptHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
    const save = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('Prompt title'), 'Empty')
    expect(save.disabled).toBe(true)
    cleanup()
    render(<PromptHarness initialDraft="Some text" />)
    await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
    const save2 = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement
    expect(save2.disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('Prompt title'), 'Some')
    expect(save2.disabled).toBe(false)
  })

  it('asks for variables before inserting and inserts nothing until all are filled', async () => {
    writePrompts([{ id: 'p1', title: 'Fix bug', body: 'Fix {{file}} in {{repo}}' }])
    const onSend = vi.fn()
    render(<PromptHarness onSend={onSend} />)
    await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
    await userEvent.click(screen.getByRole('button', { name: 'Fix bug' }))
    const insert = screen.getByRole('button', {
      name: 'Insert prompt',
    }) as HTMLButtonElement
    expect(insert.disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('Value for file'), 'app.ts')
    expect(insert.disabled).toBe(true)
    await userEvent.type(screen.getByLabelText('Value for repo'), 'chatbot')
    expect(insert.disabled).toBe(false)
    await userEvent.click(insert)
    expect(
      (screen.getByLabelText('Message draft') as HTMLTextAreaElement).value,
    ).toBe('Fix app.ts in chatbot')
    expect(onSend).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByLabelText('Message draft'))
    expect(screen.queryByRole('button', { name: 'Insert prompt' })).toBeNull()
  })

  it('returns to the list from the variable form with Cancel', async () => {
    writePrompts([{ id: 'p1', title: 'Fix bug', body: 'Fix {{file}}' }])
    render(<PromptHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
    await userEvent.click(screen.getByRole('button', { name: 'Fix bug' }))
    expect(screen.getByLabelText('Value for file')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Value for file')).toBeNull()
    expect(screen.getByRole('button', { name: 'Fix bug' })).toBeTruthy()
  })

  it('edits and deletes saved prompts and closes on Escape', async () => {
    writePrompts([{ id: 'p1', title: 'Old', body: 'Old body' }])
    render(<PromptHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit prompt Old' }))
    const title = screen.getByLabelText('Prompt title') as HTMLInputElement
    expect(title.value).toBe('Old')
    expect((screen.getByLabelText('Prompt body') as HTMLTextAreaElement).value).toBe(
      'Old body',
    )
    await userEvent.clear(title)
    await userEvent.type(title, 'New')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByRole('button', { name: 'New' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Delete prompt New' }))
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByLabelText('Prompt title')).toBeNull()
  })

  it('closes the prompt menu on outside click', async () => {
    render(<PromptHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'Prompts' }))
    expect(screen.getByLabelText('Prompt title')).toBeTruthy()
    await userEvent.click(document.body)
    expect(screen.queryByLabelText('Prompt title')).toBeNull()
  })
})
