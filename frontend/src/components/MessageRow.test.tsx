/** Tests for MessageRow: markdown rendering and hover redo on assistant messages. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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

beforeEach(() => cleanup())

describe('MessageRow', () => {
  it('renders markdown content in assistant messages', () => {
    render(
      <MessageRow message={msg({ content: 'Bold **text** here' })} canRedo={false} />,
    )
    expect(screen.getByText('text')).toBeTruthy()
    expect(screen.getByText((_, el) => el?.tagName === 'STRONG')).toBeTruthy()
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
