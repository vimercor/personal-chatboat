/** Tests for MessageRow: markdown rendering and hover redo on assistant messages. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { readFileSync } from 'node:fs'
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

beforeEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('MessageRow', () => {
  it('renders markdown content in assistant messages', () => {
    render(
      <MessageRow message={msg({ content: 'Bold **text** here' })} canRedo={false} />,
    )
    expect(screen.getByText('text')).toBeTruthy()
    expect(screen.getByText((_, el) => el?.tagName === 'STRONG')).toBeTruthy()
  })

  it('wraps wide markdown tables in a horizontal scroll container', () => {
    render(
      <MessageRow
        message={msg({
          content: '| a | b |\n|---|---|\n| longtokenwithoutbreaks | x |',
        })}
        canRedo={false}
      />,
    )

    const table = screen.getByRole('table')
    expect(table.parentElement?.classList.contains('markdown-table-scroll')).toBe(true)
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

  it('test_edit_is_available_from_the_message_menu', async () => {
    render(
      <MessageRow
        message={msg({ role: 'user', content: 'original text' })}
        canRedo={false}
        canEdit
        onEdit={vi.fn()}
      />,
    )
    await userEvent.click(
      screen.getByRole('button', { name: 'Message actions' }),
    )
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }))
    expect(screen.getByRole('textbox', { name: 'Edit message' })).toBeTruthy()
  })

  it('test_edit_button_opens_inline_editor_and_resends', async () => {
    const onEdit = vi.fn()
    const user = userEvent.setup()
    render(
      <MessageRow message={msg({ role: 'user', content: 'original text' })} canRedo={false} canEdit onEdit={onEdit} />,
    )
    await user.click(screen.getByRole('button', { name: /edit message/i }))
    const editor = screen.getByLabelText('Edit message') as HTMLTextAreaElement
    expect(editor.value).toBe('original text')
    await user.clear(editor)
    await user.type(editor, 'revised text')
    await user.click(screen.getByRole('button', { name: /save & resend/i }))
    expect(onEdit).toHaveBeenCalledExactlyOnceWith('revised text')
    // Editor closed, bubble shows original (list updates after refetch).
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('test_edit_shows_notice_and_resends_without_confirm', async () => {
    const onEdit = vi.fn()
    const confirmSpy = vi.spyOn(window, 'confirm')
    const user = userEvent.setup()
    render(
      <MessageRow
        message={msg({ role: 'user', content: 'original text' })}
        canRedo={false}
        canEdit
        onEdit={onEdit}
        editWarning="1 later reply will be replaced."
      />,
    )
    expect(screen.queryByTestId('edit-notice')).toBeNull()
    await user.click(screen.getByRole('button', { name: /edit message/i }))
    const notice = screen.getByRole('note')
    expect(notice.getAttribute('data-testid')).toBe('edit-notice')
    expect(notice.textContent).toBe('1 later reply will be replaced.')

    await user.click(screen.getByRole('button', { name: /save & resend/i }))
    expect(onEdit).toHaveBeenCalledExactlyOnceWith('original text')
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('test_edit_cancel_discards_changes', async () => {
    const onEdit = vi.fn()
    const user = userEvent.setup()
    render(
      <MessageRow message={msg({ role: 'user', content: 'keep me' })} canRedo={false} canEdit onEdit={onEdit} />,
    )
    await user.click(screen.getByRole('button', { name: /edit message/i }))
    await user.type(screen.getByLabelText('Edit message'), ' more')
    await user.click(screen.getByRole('button', { name: /cancel/i }))
    expect(onEdit).not.toHaveBeenCalled()
    expect(screen.getByText('keep me')).toBeTruthy()
  })

  it('test_edit_save_disabled_when_empty', async () => {
    const onEdit = vi.fn()
    const user = userEvent.setup()
    render(
      <MessageRow message={msg({ role: 'user', content: 'hello' })} canRedo={false} canEdit onEdit={onEdit} />,
    )
    await user.click(screen.getByRole('button', { name: /edit message/i }))
    const editor = screen.getByLabelText('Edit message') as HTMLTextAreaElement
    await user.clear(editor)
    expect(
      (screen.getByRole('button', { name: /save & resend/i }) as HTMLButtonElement).disabled,
    ).toBe(true)
    await user.click(screen.getByRole('button', { name: /save & resend/i }))
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('test_three_dot_menu_copy_reply_delete', async () => {
    const user = userEvent.setup()
    // Copy: clipboard write is environment-provided; assert the UI feedback.
    const copyRow = render(
      <MessageRow message={msg({ content: 'menu body' })} canRedo={false} />,
    )
    await user.click(screen.getByRole('button', { name: 'Message actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Copy' }))
    expect(await screen.findByText('Copied!')).toBeTruthy()
    copyRow.unmount()

    // Reply
    const onReply = vi.fn()
    const replyRow = render(
      <MessageRow
        message={msg({ content: 'menu body' })}
        canRedo={false}
        onReply={onReply}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Message actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Reply' }))
    expect(onReply).toHaveBeenCalledWith('menu body')
    expect(screen.queryByRole('menu')).toBeNull()
    replyRow.unmount()

    // Delete (confirm accepted)
    const onDeleteMessage = vi.fn()
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(
      <MessageRow
        message={msg({ content: 'menu body' })}
        canRedo={false}
        onDeleteMessage={onDeleteMessage}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Message actions' }))
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(confirmSpy).toHaveBeenCalledOnce()
    expect(onDeleteMessage).toHaveBeenCalledOnce()
    confirmSpy.mockRestore()
  })

  it('test_menu_hidden_while_streaming', () => {
    render(
      <MessageRow
        message={msg({ status: 'streaming', content: 'partial' })}
        canRedo={false}
        onReply={vi.fn()}
        onDeleteMessage={vi.fn()}
      />,
    )
    expect(screen.queryByRole('button', { name: 'Message actions' })).toBeNull()
  })

  it('test_role_badge_shows_you_and_agent_initial_with_rail', () => {
    const { rerender } = render(
      <MessageRow message={msg({ role: 'user', content: 'mine' })} canRedo={false} />,
    )
    const userBadge = document.querySelector('.msg-role-badge[data-role="user"]')
    expect(userBadge?.textContent).toBe('You')
    expect(document.querySelector('.msg-bubble-user')).toBeTruthy()

    rerender(
      <MessageRow
        message={msg({ role: 'assistant', content: 'reply' })}
        agentName="Critic"
        canRedo={false}
      />,
    )
    const assistantBadge = document.querySelector('.msg-role-badge[data-role="assistant"]')
    expect(assistantBadge?.textContent).toBe('C')
    expect(document.querySelector('.msg-bubble-assistant')).toBeTruthy()

    // No agent name → fallback sign.
    rerender(<MessageRow message={msg({ role: 'assistant', content: 'reply' })} canRedo={false} />)
    expect(
      document.querySelector('.msg-role-badge[data-role="assistant"]')?.textContent,
    ).toBe('✦')
  })

  it('test_code_block_renders_toolbar_with_language_and_copy', async () => {
    const user = userEvent.setup()
    const md = [
      'Before the block.',
      '',
      '```python',
      'print("hi")',
      '```',
    ].join('\n')
    render(<MessageRow message={msg({ content: md })} canRedo={false} />)
    const toolbar = document.querySelector('.codeblock-toolbar')
    expect(toolbar).toBeTruthy()
    expect(document.querySelector('.codeblock-lang')?.textContent).toBe('python')
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    expect(await screen.findByText('Copied!')).toBeTruthy()
    // Raw code only: no fences in the rendered pre.
    expect(document.querySelector('.codeblock pre')?.textContent).toContain('print("hi")')
    expect(document.querySelector('.codeblock pre')?.textContent).not.toContain('```')
  })

  it('highlights a known code language with theme classes', () => {
    const md = [
      '```python',
      'def greet():',
      '    return "hi"',
      '```',
    ].join('\n')
    render(<MessageRow message={msg({ content: md })} canRedo={false} />)

    expect(document.querySelector('.codeblock .hljs-keyword')?.textContent).toBe(
      'def',
    )
    expect(document.querySelector('.codeblock .hljs-string')).toBeTruthy()
  })

  it('defers code highlighting while streaming and highlights after completion', () => {
    const md = ['```python', 'def greet():', '    return "hi"', '```'].join('\n')
    const { container, rerender } = render(
      <MessageRow
        message={msg({ content: md, status: 'streaming' })}
        canRedo={false}
      />,
    )
    expect(container.querySelector('.codeblock .hljs')).toBeNull()
    expect(container.querySelector('.codeblock pre')?.textContent).toContain(
      'def greet():',
    )
    expect(container.querySelector('.codeblock pre')?.textContent).not.toContain(
      '```',
    )

    rerender(
      <MessageRow
        message={msg({ content: md, status: 'complete' })}
        canRedo={false}
      />,
    )
    expect(container.querySelector('.codeblock .hljs-keyword')?.textContent).toBe(
      'def',
    )
    expect(container.querySelector('.codeblock .hljs-string')).toBeTruthy()
  })

  it('renders an unknown language as plain escaped code', () => {
    const md = ['```weird', 'alpha <beta>', '```'].join('\n')
    render(<MessageRow message={msg({ content: md })} canRedo={false} />)

    expect(document.querySelector('.codeblock pre')?.textContent).toContain(
      'alpha <beta>',
    )
    expect(document.querySelector('.codeblock .hljs-keyword')).toBeNull()
    expect(document.querySelector('.codeblock .hljs-string')).toBeNull()
  })

  it('opens the message menu after a touch long-press', () => {
    vi.useFakeTimers()
    render(<MessageRow message={msg()} canRedo={false} onDeleteMessage={vi.fn()} />)
    const row = document.querySelector('.msg-row') as HTMLElement

    fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 10, clientY: 10 })
    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(screen.getByRole('menu')).toBeTruthy()
    vi.useRealTimers()
  })

  it('does not open the menu on a short touch or a drag', () => {
    vi.useFakeTimers()
    render(<MessageRow message={msg()} canRedo={false} onDeleteMessage={vi.fn()} />)
    const row = document.querySelector('.msg-row') as HTMLElement

    fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 10, clientY: 10 })
    fireEvent.pointerUp(row)
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.pointerDown(row, { pointerType: 'touch', clientX: 10, clientY: 10 })
    fireEvent.pointerMove(row, { pointerType: 'touch', clientX: 40, clientY: 10 })
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(screen.queryByRole('menu')).toBeNull()
    vi.useRealTimers()
  })

  it('does not start a long-press on a link', () => {
    vi.useFakeTimers()
    render(
      <MessageRow
        message={msg({ content: '[site](https://example.com)' })}
        canRedo={false}
        onDeleteMessage={vi.fn()}
      />,
    )
    const link = screen.getByRole('link', { name: 'site' })

    fireEvent.pointerDown(link, {
      pointerType: 'touch',
      clientX: 10,
      clientY: 10,
    })
    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(screen.queryByRole('menu')).toBeNull()
    vi.useRealTimers()
  })

  it('opens external links in a new tab and leaves anchors alone', () => {
    render(
      <MessageRow
        message={msg({
          content: '[site](https://example.com) and [jump](#section)',
        })}
        canRedo={false}
      />,
    )

    const external = screen.getByRole('link', { name: 'site' })
    expect(external.getAttribute('target')).toBe('_blank')
    expect(external.getAttribute('rel')).toBe('noopener noreferrer')

    const anchor = screen.getByRole('link', { name: 'jump' })
    expect(anchor.getAttribute('target')).toBeNull()
  })

  it('shows a message time and hides it for invalid dates', () => {
    const { rerender } = render(
      <MessageRow message={msg()} canRedo={false} />,
    )
    const time = document.querySelector('time')
    expect(time).toBeTruthy()
    expect(time?.textContent).toMatch(/\d{1,2}:\d{2}/)
    expect(time?.getAttribute('title')).toBeTruthy()

    rerender(
      <MessageRow
        message={msg({ created_at: 'not a date' })}
        canRedo={false}
      />,
    )
    expect(document.querySelector('time')).toBeNull()
  })

  it('downloads the code block with a language extension', async () => {
    const create = vi.fn(() => 'blob:test')
    const revoke = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revoke })
    let downloaded = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(
      function (this: HTMLAnchorElement) {
        downloaded = this.download
      },
    )
    const md = ['```python', 'print("hi")', '```'].join('\n')

    render(<MessageRow message={msg({ content: md })} canRedo={false} />)
    await userEvent.click(screen.getByRole('button', { name: 'Download code' }))

    expect(downloaded).toBe('snippet.py')
  })

describe('MessageRow continue', () => {
  const name = 'Continue response'

  it('renders Continue on an interrupted assistant row and calls onContinue', async () => {
    const onContinue = vi.fn()
    render(
      <MessageRow message={msg({ status: 'interrupted' })} canRedo={false} canContinue onContinue={onContinue} />,
    )
    await userEvent.click(screen.getByRole('button', { name }))
    expect(onContinue).toHaveBeenCalledOnce()
  })

  it('renders Continue on a failed assistant row and calls onContinue', async () => {
    const onContinue = vi.fn()
    render(
      <MessageRow message={msg({ status: 'failed' })} canRedo={false} canContinue onContinue={onContinue} />,
    )
    await userEvent.click(screen.getByRole('button', { name }))
    expect(onContinue).toHaveBeenCalledOnce()
  })

  it('hides Continue unless the row is an interrupted or failed reply that can continue', () => {
    const onContinue = vi.fn()
    const cases = [
      <MessageRow message={msg()} canRedo={false} canContinue onContinue={onContinue} />,
      <MessageRow message={msg({ status: 'streaming' })} canRedo={false} canContinue onContinue={onContinue} />,
      <MessageRow message={msg({ role: 'user', status: 'interrupted' })} canRedo={false} canContinue onContinue={onContinue} />,
      <MessageRow message={msg({ role: 'user', status: 'failed' })} canRedo={false} canContinue onContinue={onContinue} />,
      <MessageRow message={msg({ status: 'interrupted' })} canRedo={false} onContinue={onContinue} />,
      <MessageRow message={msg({ status: 'interrupted' })} canRedo={false} canContinue />,
      <MessageRow message={msg({ status: 'failed' })} canRedo={false} onContinue={onContinue} />,
      <MessageRow message={msg({ status: 'failed' })} canRedo={false} canContinue />,
    ]
    for (const element of cases) {
      const { unmount } = render(element)
      expect(screen.queryByRole('button', { name })).toBeNull()
      unmount()
    }
  })
})

describe('MessageRow action hover grouping', () => {
  function expectGrouped(name: string) {
    const button = screen.getByRole('button', { name })
    expect(button.classList.contains('msg-action')).toBe(true)
    expect(button.closest('.msg-actions')).not.toBeNull()
  }

  it('groups user actions and keeps the time outside the action bar', () => {
    render(
      <MessageRow
        message={msg({ role: 'user', content: 'hi' })}
        canRedo={false}
        canEdit
        onEdit={vi.fn()}
        canFork
        onFork={vi.fn()}
      />,
    )
    expectGrouped('Copy message: hi')
    expectGrouped('Edit message')
    expectGrouped('Fork conversation from here (user message)')
    const time = document.querySelector('time') as HTMLElement
    expect(time).not.toBeNull()
    expect(time.closest('.msg-actions')).toBeNull()
  })

  it('groups assistant actions without hiding the menu trigger', () => {
    render(
      <MessageRow
        message={msg({ status: 'interrupted' })}
        canRedo
        onRedo={vi.fn()}
        canContinue
        onContinue={vi.fn()}
      />,
    )
    expectGrouped('Redo response')
    expectGrouped('Continue response')
    const trigger = screen.getByRole('button', { name: 'Message actions' })
    expect(trigger.closest('.msg-actions')).toBeNull()
  })

  it('styles the action bar to reveal on hover, focus and touch', () => {
    const css = readFileSync('src/index.css', 'utf8')
    expect(css).toMatch(/\.msg-actions \{\s*opacity: 0;\s*transition: opacity 120ms ease;/)
    expect(css).toMatch(
      /\.msg-row:hover \.msg-actions,\s*\.msg-row:focus-within \.msg-actions,\s*\.msg-actions\[data-open='true'\],\s*\.msg-actions:focus-within \{\s*opacity: 1;/,
    )
    expect(css).toMatch(
      /@media \(hover: none\), \(pointer: coarse\) \{\s*\.msg-actions \{\s*opacity: 1;/,
    )
    expect(css).toMatch(/prefers-reduced-motion[\s\S]*?\.msg-actions[^{}]*\{\s*transition: none;/)
  })
})

describe('MessageRow message timing', () => {
  const timing = { duration_ms: 1234, first_token_ms: 400 }

  it('shows the duration with a timing title outside the hover actions', () => {
    render(<MessageRow message={msg(timing)} canRedo={false} />)
    const el = screen.getByTestId('message-timing')
    expect(el.textContent).toBe('1.2 s')
    expect(el.getAttribute('title')).toBe('First token 400 ms · Total 1.2 s')
    expect(el.closest('.msg-actions')).toBeNull()
  })

  it.each([
    ['a streaming message', { status: 'streaming' as const }],
    ['a user message', { role: 'user' as const }],
  ])('shows no timing duration for %s', (_, partial) => {
    render(<MessageRow message={msg({ ...timing, ...partial })} canRedo={false} />)
    expect(screen.queryByTestId('message-timing')).toBeNull()
  })
})

describe('MessageRow search match', () => {
  it('adds data-search-match only when searchMatch is true', () => {
    const { container, rerender } = render(
      <MessageRow message={msg()} canRedo={false} searchMatch />,
    )
    const row = container.querySelector('.msg-row') as HTMLElement
    expect(row.getAttribute('data-search-match')).toBe('true')

    rerender(<MessageRow message={msg()} canRedo={false} />)
    expect(container.querySelector('.msg-row')?.hasAttribute('data-search-match')).toBe(false)
  })

  it('outlines the matched bubble using the accent variable', () => {
    const css = readFileSync('src/index.css', 'utf8')
    expect(css).toMatch(
      /\.msg-row\[data-search-match='true'\] \.msg-bubble \{\s*outline: 2px solid var\(--accent\);\s*outline-offset: 2px;\s*\}/,
    )
  })
})

describe('MessageRow search highlighting', () => {
  it('marks every occurrence in user text and uniquely marks the active occurrence', () => {
    const { container, rerender } = render(
      <MessageRow
        message={msg({ role: 'user', content: 'Needle here and NEEDLE there' })}
        canRedo={false}
        searchQuery="needle"
        searchActiveOccurrence={1}
      />,
    )
    const marks = Array.from(container.querySelectorAll('mark.search-hit'))
    expect(marks.map((mark) => mark.textContent)).toEqual(['Needle', 'NEEDLE'])
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(marks[1].classList.contains('search-hit-active')).toBe(true)
    expect(marks[0].classList.contains('search-hit-active')).toBe(false)

    rerender(
      <MessageRow
        message={msg({ role: 'user', content: 'Needle here and NEEDLE there' })}
        canRedo={false}
        searchQuery="needle"
      />,
    )
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(2)
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(0)

    rerender(
      <MessageRow
        message={msg({ role: 'user', content: 'Needle here and NEEDLE there' })}
        canRedo={false}
      />,
    )
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(0)
    expect(container.textContent).toContain('Needle here and NEEDLE there')
  })

  it('marks assistant markdown and code blocks while preserving syntax highlighting', () => {
    const content = [
      'A needle in text and `needle` inline.',
      '',
      '```python',
      'def needle():',
      '    return "needle"',
      '```',
    ].join('\n')
    const { container, rerender } = render(
      <MessageRow
        message={msg({ content })}
        canRedo={false}
        searchQuery="needle"
        searchActiveOccurrence={2}
      />,
    )
    const marks = Array.from(container.querySelectorAll('mark.search-hit'))
    expect(marks).toHaveLength(4)
    expect(marks.map((mark) => mark.textContent)).toEqual([
      'needle',
      'needle',
      'needle',
      'needle',
    ])
    expect(marks[1].closest('code')).toBeTruthy()
    expect(marks.slice(2).every((mark) => mark.closest('.codeblock pre'))).toBe(true)
    expect(container.querySelector('.codeblock .hljs-keyword')?.textContent).toBe('def')
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(marks[2].classList.contains('search-hit-active')).toBe(true)
    expect(marks[2].getAttribute('data-search-active')).toBe('true')

    rerender(
      <MessageRow
        message={msg({ content })}
        canRedo={false}
        searchQuery="needle"
        searchActiveOccurrence={3}
      />,
    )
    const updated = Array.from(container.querySelectorAll('mark.search-hit'))
    expect(updated[3].classList.contains('search-hit-active')).toBe(true)
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)

    rerender(
      <MessageRow message={msg({ content })} canRedo={false} searchQuery="needle" />,
    )
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(4)
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(0)
  })

  it('keeps code search marks while streaming and after completion', () => {
    const content = [
      '```python',
      'def needle():',
      '    return "needle"',
      '```',
    ].join('\n')
    const { container, rerender } = render(
      <MessageRow
        message={msg({ content, status: 'streaming' })}
        canRedo={false}
        searchQuery="needle"
        searchActiveOccurrence={0}
      />,
    )
    const streamingMarks = Array.from(
      container.querySelectorAll('.codeblock pre mark.search-hit'),
    )
    expect(streamingMarks.map((mark) => mark.textContent)).toEqual([
      'needle',
      'needle',
    ])
    expect(streamingMarks[0].getAttribute('data-search-active')).toBe('true')
    expect(container.querySelector('.codeblock .hljs')).toBeNull()

    rerender(
      <MessageRow
        message={msg({ content, status: 'complete' })}
        canRedo={false}
        searchQuery="needle"
        searchActiveOccurrence={1}
      />,
    )
    const settledMarks = Array.from(
      container.querySelectorAll('.codeblock pre mark.search-hit'),
    )
    expect(settledMarks).toHaveLength(2)
    expect(settledMarks[1].getAttribute('data-search-active')).toBe('true')
    expect(container.querySelector('.codeblock .hljs-keyword')?.textContent).toBe(
      'def',
    )
  })

  it('marks only the first fragment of a multi-token active occurrence in code', () => {
    const content = [
      '```python',
      'def needle():',
      '    return "needle"',
      '```',
    ].join('\n')
    const { container } = render(
      <MessageRow
        message={msg({ content })}
        canRedo={false}
        searchQuery={'return "needle"'}
        searchActiveOccurrence={0}
      />,
    )
    const code = container.querySelector('.codeblock pre') as HTMLElement
    const marks = Array.from(code.querySelectorAll('mark.search-hit'))
    expect(marks.length).toBeGreaterThan(1)
    expect(marks.map((mark) => mark.textContent).join('')).toBe('return "needle"')
    expect(marks.every((mark) => mark.getAttribute('data-search-hit') === 'true')).toBe(true)
    expect(code.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    const activeMarks = marks.filter((mark) =>
      mark.classList.contains('search-hit-active'),
    )
    expect(activeMarks).toHaveLength(1)
    expect(activeMarks[0]).toBe(marks[0])
    expect(activeMarks[0].getAttribute('data-search-active')).toBe('true')
    expect(
      marks.slice(1).every((mark) => mark.getAttribute('data-search-active') === null),
    ).toBe(true)
  })
})

describe('MessageRow memoization', () => {
  function trackedMessage(partial: Partial<Message> = {}) {
    const base = msg({ duration_ms: 1200, ...partial })
    let reads = 0
    const tracked: Message = { ...base }
    Object.defineProperty(tracked, 'duration_ms', {
      enumerable: true,
      configurable: true,
      get() {
        reads += 1
        return 1200
      },
    })
    return { message: tracked, reads: () => reads }
  }

  it('skips rerendering when the message and display props are unchanged', () => {
    const tracked = trackedMessage({ content: 'hello' })
    const { rerender } = render(
      <MessageRow
        message={tracked.message}
        canRedo={false}
        agentName="Scout"
        onReply={() => undefined}
      />,
    )
    const baseline = tracked.reads()
    expect(baseline).toBeGreaterThan(0)

    rerender(
      <MessageRow
        message={tracked.message}
        canRedo={false}
        agentName="Scout"
        onReply={() => undefined}
      />,
    )
    expect(tracked.reads()).toBe(baseline)
  })

  it('rerenders when the message reference changes', () => {
    const first = trackedMessage({ content: 'first reply' })
    const second = trackedMessage({ content: 'second reply' })
    const { rerender } = render(
      <MessageRow message={first.message} canRedo={false} />,
    )
    expect(second.reads()).toBe(0)

    rerender(<MessageRow message={second.message} canRedo={false} />)
    expect(second.reads()).toBeGreaterThan(0)
    expect(screen.getByText('second reply')).toBeTruthy()
  })

  it('rerenders when search props change', () => {
    const tracked = trackedMessage({ content: 'find the needle' })
    const { container, rerender } = render(
      <MessageRow message={tracked.message} canRedo={false} />,
    )
    const initial = tracked.reads()

    rerender(
      <MessageRow
        message={tracked.message}
        canRedo={false}
        searchQuery="needle"
      />,
    )
    expect(tracked.reads()).toBeGreaterThan(initial)
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(1)

    const afterQuery = tracked.reads()
    rerender(
      <MessageRow
        message={tracked.message}
        canRedo={false}
        searchQuery="needle"
        searchMatch
        searchActiveOccurrence={0}
      />,
    )
    expect(tracked.reads()).toBeGreaterThan(afterQuery)
    expect(container.querySelector('.msg-row')?.getAttribute('data-search-match')).toBe(
      'true',
    )
    expect(container.querySelector('[data-search-active="true"]')).toBeTruthy()

    const afterMatch = tracked.reads()
    rerender(
      <MessageRow
        message={tracked.message}
        canRedo={false}
        searchQuery="needle"
        searchMatch
        searchActiveOccurrence={1}
      />,
    )
    expect(tracked.reads()).toBeGreaterThan(afterMatch)
  })

  it('rerenders when canRedo changes', () => {
    const tracked = trackedMessage()
    const { rerender } = render(
      <MessageRow message={tracked.message} canRedo={false} />,
    )
    const initial = tracked.reads()

    rerender(
      <MessageRow
        message={tracked.message}
        canRedo
        onRedo={() => undefined}
      />,
    )
    expect(tracked.reads()).toBeGreaterThan(initial)
    expect(screen.getByRole('button', { name: 'Redo response' })).toBeTruthy()
  })

  it('rerenders when a handler appears or disappears', () => {
    const tracked = trackedMessage()
    const { rerender } = render(
      <MessageRow message={tracked.message} canRedo={false} />,
    )
    const initial = tracked.reads()

    rerender(
      <MessageRow
        message={tracked.message}
        canRedo={false}
        onReply={() => undefined}
      />,
    )
    expect(tracked.reads()).toBeGreaterThan(initial)
  })
})
