import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AppRail } from './AppRail'
import type { Project } from '../types'

const project: Project = {
  id: 1,
  name: 'personal-chatbot',
  path: '/home/vito/code/personal-chatbot',
  created_at: '2026-01-01T00:00:00Z',
  last_opened_at: '2026-01-01T00:00:00Z',
}

function setup(overrides: Partial<Parameters<typeof AppRail>[0]> = {}) {
  const props = {
    projects: [project],
    selectedProjectId: null,
    section: 'home' as const,
    onHome: vi.fn(),
    onSelectProject: vi.fn(),
    onAddProject: vi.fn(),
    onSettings: vi.fn(),
    onHelp: vi.fn(),
    onDeleteProject: vi.fn(),
    ...overrides,
  }
  render(<AppRail {...props} />)
  return props
}

beforeEach(cleanup)

describe('AppRail', () => {
  it('test_lists_projects_and_navigates', async () => {
    const props = setup()

    await userEvent.click(screen.getByRole('button', { name: 'personal-chatbot' }))

    expect(props.onSelectProject).toHaveBeenCalledWith(1)
  })

  it('test_add_project_settings_and_help_actions', async () => {
    const props = setup()

    await userEvent.click(
      screen.getAllByRole('button', { name: 'Add project' })[0],
    )
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }))
    await userEvent.click(screen.getByRole('button', { name: 'Help' }))

    expect(props.onAddProject).toHaveBeenCalled()
    expect(props.onSettings).toHaveBeenCalled()
    expect(props.onHelp).toHaveBeenCalled()
  })

  it('test_removing_a_project_asks_for_confirmation', async () => {
    const props = setup()
    vi.spyOn(window, 'confirm').mockReturnValue(true)

    await userEvent.click(
      screen.getByRole('button', { name: 'Remove project personal-chatbot' }),
    )

    expect(props.onDeleteProject).toHaveBeenCalledWith(project)
  })
})
