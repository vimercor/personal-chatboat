import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { FormBar } from './FormBar'
import type { FormRequest } from '../types'

function form(overrides: Partial<FormRequest> = {}): FormRequest {
  return {
    id: 'frm_1',
    title: 'Pick a direction',
    status: 'pending',
    fields: [
      {
        key: 'choice',
        type: 'string',
        title: 'Which one?',
        required: true,
        options: [
          { value: 'a', label: 'Option A' },
          { value: 'b', label: 'Option B', description: 'The second path' },
        ],
      },
    ],
    ...overrides,
  }
}

beforeEach(() => {
  cleanup()
})

describe('FormBar', () => {
  it('renders the question card and submits the selected option', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <FormBar forms={[form()]} onSubmit={onSubmit} onCancel={vi.fn()} />,
    )

    expect(screen.getByRole('alert').getAttribute('aria-live')).toBe(
      'assertive',
    )
    expect(screen.getByText('The assistant has a question')).toBeTruthy()
    expect(
      screen.getByText('The assistant is paused until you answer.'),
    ).toBeTruthy()
    expect(screen.getByText('Pick a direction')).toBeTruthy()
    expect(screen.getByText('Which one?')).toBeTruthy()
    expect(screen.getByText('Required')).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Option A' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Option B' })).toBeTruthy()
    expect(screen.getByText('The second path')).toBeTruthy()

    await user.click(screen.getByLabelText('Option B'))
    await user.click(screen.getByRole('button', { name: 'Submit' }))

    expect(onSubmit).toHaveBeenCalledWith('frm_1', { choice: 'b' })
  })

  it('keeps option rows keyboard-selectable', async () => {
    const user = userEvent.setup()
    render(<FormBar forms={[form()]} onSubmit={vi.fn()} onCancel={vi.fn()} />)

    const optionA = screen.getByRole('radio', {
      name: 'Option A',
    }) as HTMLInputElement
    optionA.focus()
    expect(document.activeElement).toBe(optionA)
    await user.keyboard(' ')
    expect(optionA.checked).toBe(true)
  })

  it('blocks submit until required option fields are answered', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <FormBar forms={[form()]} onSubmit={onSubmit} onCancel={vi.fn()} />,
    )

    const submit = screen.getByRole('button', { name: 'Submit' })
    expect((submit as HTMLButtonElement).disabled).toBe(true)
    await user.click(submit)
    expect(onSubmit).not.toHaveBeenCalled()

    await user.click(screen.getByRole('radio', { name: 'Option A' }))
    expect((submit as HTMLButtonElement).disabled).toBe(false)
    await user.click(submit)
    expect(onSubmit).toHaveBeenCalledWith('frm_1', { choice: 'a' })
  })

  it('supports boolean and multiselect fields', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <FormBar
        forms={[
          form({
            id: 'frm_2',
            title: 'Configure',
            fields: [
              { key: 'enabled', type: 'boolean', title: 'Enable it?' },
              {
                key: 'tags',
                type: 'multiselect',
                title: 'Tags',
                options: [
                  { value: 'x', label: 'X' },
                  { value: 'y', label: 'Y', description: 'Tag Y' },
                ],
              },
            ],
          }),
        ]}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByRole('checkbox', { name: 'Enable it?' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'X' })).toBeTruthy()
    expect(screen.getByRole('checkbox', { name: 'Y' })).toBeTruthy()
    expect(screen.getByText('Tag Y')).toBeTruthy()

    await user.click(screen.getByLabelText('Enable it?'))
    await user.click(screen.getByLabelText('X'))
    await user.click(screen.getByRole('button', { name: 'Submit' }))

    expect(onSubmit).toHaveBeenCalledWith('frm_2', {
      enabled: true,
      tags: ['x'],
    })
  })

  it('updates multiselect checkbox selections', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <FormBar
        forms={[
          form({
            id: 'frm_tags',
            fields: [
              {
                key: 'tags',
                type: 'multiselect',
                title: 'Tags',
                options: [
                  { value: 'x', label: 'X' },
                  { value: 'y', label: 'Y' },
                ],
              },
            ],
          }),
        ]}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    )

    const x = screen.getByRole('checkbox', { name: 'X' }) as HTMLInputElement
    const y = screen.getByRole('checkbox', { name: 'Y' }) as HTMLInputElement
    await user.click(x)
    await user.click(y)
    expect(x.checked).toBe(true)
    expect(y.checked).toBe(true)
    await user.click(x)
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(onSubmit).toHaveBeenCalledWith('frm_tags', { tags: ['y'] })
  })

  it('applies conditional when visibility and keeps the same payload', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <FormBar
        forms={[
          form({
            id: 'frm_when',
            fields: [
              {
                key: 'choice',
                type: 'string',
                title: 'Mode',
                required: true,
                options: [
                  { value: 'simple', label: 'Simple' },
                  { value: 'custom', label: 'Custom' },
                ],
              },
              {
                key: 'detail',
                type: 'string',
                title: 'Detail',
                required: true,
                when: [{ key: 'choice', op: 'eq', value: 'custom' }],
              },
            ],
          }),
        ]}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.queryByLabelText('Detail')).toBeNull()
    await user.click(screen.getByLabelText('Simple'))
    expect(screen.queryByLabelText('Detail')).toBeNull()
    expect(
      (screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement)
        .disabled,
    ).toBe(false)

    await user.click(screen.getByLabelText('Custom'))
    expect(screen.getByLabelText('Detail')).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)

    await user.type(screen.getByLabelText('Detail'), 'extra')
    await user.click(screen.getByRole('button', { name: 'Submit' }))
    expect(onSubmit).toHaveBeenCalledWith('frm_when', {
      choice: 'custom',
      detail: 'extra',
    })
  })

  it('renders number/integer inputs and external url notes', async () => {
    render(
      <FormBar
        forms={[
          form({
            id: 'frm_types',
            fields: [
              {
                key: 'count',
                type: 'integer',
                title: 'Count',
                minimum: 1,
                maximum: 5,
              },
              {
                key: 'ratio',
                type: 'number',
                title: 'Ratio',
              },
              {
                key: 'docs',
                type: 'external',
                title: 'Read the docs',
                url: 'https://example.test/docs',
              },
            ],
          }),
        ]}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    const count = screen.getByLabelText('Count') as HTMLInputElement
    expect(count.type).toBe('number')
    expect(count.step).toBe('1')
    expect(count.min).toBe('1')
    expect(count.max).toBe('5')
    const ratio = screen.getByLabelText('Ratio') as HTMLInputElement
    expect(ratio.type).toBe('number')
    expect(ratio.step).toBe('any')
    expect(
      screen.getByRole('link', { name: 'https://example.test/docs' }).getAttribute(
        'href',
      ),
    ).toBe('https://example.test/docs')
  })

  it('shows waiting count when there are several forms', () => {
    render(
      <FormBar
        forms={[form({ id: 'frm_1' }), form({ id: 'frm_2' })]}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.getByText(/\(2 waiting\)/)).toBeTruthy()
  })

  it('reports a skip', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    render(
      <FormBar forms={[form()]} onSubmit={vi.fn()} onCancel={onCancel} />,
    )

    await user.click(screen.getByRole('button', { name: 'Skip' }))
    expect(onCancel).toHaveBeenCalledWith('frm_1')
  })

  it('renders nothing when every form is settled', () => {
    render(
      <FormBar
        forms={[form({ status: 'resolved' })]}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />,
    )

    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('caps the card, form body and option list with internal scrolling', () => {
    const { container } = render(
      <FormBar forms={[form()]} onSubmit={vi.fn()} onCancel={vi.fn()} />,
    )

    const shell = screen.getByRole('alert')
    expect(shell.className).toContain('max-h-[40dvh]')
    expect(shell.className).toContain('overflow-y-auto')

    const body = screen.getByTestId('form-body')
    expect(body.className).toContain('max-h-[24dvh]')
    expect(body.className).toContain('overflow-y-auto')

    const optionList = container.querySelector('fieldset .overflow-y-auto')
    expect(optionList).toBeTruthy()
    expect((optionList as HTMLElement).className).toContain('max-h-[10rem]')
  })
})
