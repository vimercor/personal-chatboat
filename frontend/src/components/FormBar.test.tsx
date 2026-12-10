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
          { value: 'b', label: 'Option B' },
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
  it('renders a question and submits the selected option', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(
      <FormBar forms={[form()]} onSubmit={onSubmit} onCancel={vi.fn()} />,
    )

    expect(screen.getByText('Pick a direction')).toBeTruthy()
    expect(screen.getByText('Which one?')).toBeTruthy()
    expect(screen.getByLabelText('Option A')).toBeTruthy()

    await user.click(screen.getByLabelText('Option B'))
    await user.click(screen.getByRole('button', { name: 'Submit' }))

    expect(onSubmit).toHaveBeenCalledWith('frm_1', { choice: 'b' })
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

    await user.click(screen.getByLabelText('Enable it?'))
    await user.click(screen.getByLabelText('X'))
    await user.click(screen.getByRole('button', { name: 'Submit' }))

    expect(onSubmit).toHaveBeenCalledWith('frm_2', {
      enabled: true,
      tags: ['x'],
    })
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
})
