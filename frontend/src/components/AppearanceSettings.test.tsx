import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { AppearanceSettings } from './AppearanceSettings'

afterEach(cleanup)

it('renders the three themes and marks the active one', () => {
  render(<AppearanceSettings theme="dark-warm" onChange={vi.fn()} />)
  const group = screen.getByRole('radiogroup', { name: 'Theme' })
  expect(within(group).getAllByRole('radio')).toHaveLength(3)
  expect(
    within(group)
      .getByRole('radio', { name: /Dark — warm/ })
      .getAttribute('aria-checked'),
  ).toBe('true')
})

it('reports a selection', async () => {
  const onChange = vi.fn()
  render(<AppearanceSettings theme="light" onChange={onChange} />)
  await userEvent.click(screen.getByRole('radio', { name: /Dark — neutral/ }))
  expect(onChange).toHaveBeenCalledWith('dark-neutral')
})

it('is reachable by keyboard', async () => {
  render(<AppearanceSettings theme="light" onChange={vi.fn()} />)
  await userEvent.tab()
  expect(document.activeElement?.getAttribute('role')).toBe('radio')
})

it('renders three text sizes and reports a selection', async () => {
  const onFontSizeChange = vi.fn()
  render(
    <AppearanceSettings
      theme="light"
      onChange={vi.fn()}
      fontSize="comfortable"
      onFontSizeChange={onFontSizeChange}
    />,
  )

  const group = screen.getByRole('radiogroup', { name: 'Text size' })
  expect(within(group).getAllByRole('radio')).toHaveLength(3)
  await userEvent.click(within(group).getByRole('radio', { name: 'Large' }))
  expect(onFontSizeChange).toHaveBeenCalledWith('large')
})

it('shows the inline error when a save fails', () => {
  render(
    <AppearanceSettings
      theme="light"
      onChange={vi.fn()}
      error="Could not save the theme."
    />,
  )
  expect(screen.getByRole('alert').textContent).toContain('Could not save')
})