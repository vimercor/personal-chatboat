import { render } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import { HomeIcon, PlusIcon, FolderIcon } from './icons'

describe('shell icons', () => {
  it('renders decorative inline svg icons with currentColor stroke', () => {
    const { container } = render(<><HomeIcon /><PlusIcon /><FolderIcon /></>)
    const svgs = container.querySelectorAll('svg')
    expect(svgs).toHaveLength(3)
    svgs.forEach((svg) => {
      expect(svg.getAttribute('aria-hidden')).toBe('true')
      expect(svg.getAttribute('stroke')).toBe('currentColor')
      expect(svg.getAttribute('fill')).toBe('none')
    })
    expect(container.querySelector('[data-icon="home"]')).toBeTruthy()
    expect(container.querySelector('[data-icon="plus"]')).toBeTruthy()
    expect(container.querySelector('[data-icon="folder"]')).toBeTruthy()
  })
})
