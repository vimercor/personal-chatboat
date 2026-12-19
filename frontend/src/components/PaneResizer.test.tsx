import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { PaneResizer } from './PaneResizer'

beforeEach(cleanup)

describe('PaneResizer', () => {
  it('drags and clamps', () => {
    const onChange = vi.fn()
    render(<PaneResizer width={420} min={320} max={720} side="right" onChange={onChange} onReset={() => {}} />)
    const separator = screen.getByRole('separator')
    separator.setPointerCapture = vi.fn()
    fireEvent.pointerDown(separator, { clientX: 500, pointerId: 1 })
    fireEvent.pointerMove(separator, { clientX: 450, pointerId: 1 })
    expect(onChange).toHaveBeenLastCalledWith(470)
  })

  it('supports keyboard and reset', () => {
    const onChange = vi.fn()
    const onReset = vi.fn()
    render(<PaneResizer width={420} min={320} max={720} side="right" onChange={onChange} onReset={onReset} />)
    const separator = screen.getByRole('separator')
    fireEvent.keyDown(separator, { key: 'ArrowLeft' })
    expect(onChange).toHaveBeenLastCalledWith(436)
    fireEvent.doubleClick(separator)
    expect(onReset).toHaveBeenCalled()
  })

  it('drags in the opposite direction when the code pane is on the left', () => {
    const onChange = vi.fn()
    render(<PaneResizer width={420} min={320} max={720} side="left" onChange={onChange} onReset={() => {}} />)
    const separator = screen.getByRole('separator')
    separator.setPointerCapture = vi.fn()
    fireEvent.pointerDown(separator, { clientX: 500, pointerId: 1 })
    fireEvent.pointerMove(separator, { clientX: 450, pointerId: 1 })
    expect(onChange).toHaveBeenLastCalledWith(370)
  })

  it('clamps pointer and keyboard moves to the range', () => {
    const onChange = vi.fn()
    render(<PaneResizer width={420} min={320} max={720} side="right" onChange={onChange} onReset={() => {}} />)
    const separator = screen.getByRole('separator')
    separator.setPointerCapture = vi.fn()
    fireEvent.pointerDown(separator, { clientX: 500, pointerId: 1 })
    fireEvent.pointerMove(separator, { clientX: 100, pointerId: 1 })
    expect(onChange).toHaveBeenLastCalledWith(720)
    fireEvent.pointerMove(separator, { clientX: 900, pointerId: 1 })
    expect(onChange).toHaveBeenLastCalledWith(320)
    fireEvent.pointerUp(separator, { pointerId: 1 })
    fireEvent.keyDown(separator, { key: 'ArrowLeft' })
    expect(onChange).toHaveBeenLastCalledWith(436)
    fireEvent.keyDown(separator, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenLastCalledWith(404)
  })

  it('exposes its accessible range', () => {
    render(<PaneResizer width={420} min={320} max={720} side="right" onChange={() => {}} onReset={() => {}} />)
    const separator = screen.getByRole('separator')
    expect(separator.getAttribute('aria-orientation')).toBe('vertical')
    expect(separator.getAttribute('aria-valuemin')).toBe('320')
    expect(separator.getAttribute('aria-valuemax')).toBe('720')
    expect(separator.getAttribute('aria-valuenow')).toBe('420')
  })

  it('does not require pointer capture', () => {
    const onChange = vi.fn()
    render(<PaneResizer width={420} min={320} max={720} side="right" onChange={onChange} onReset={() => {}} />)
    const separator = screen.getByRole('separator')
    expect(() =>
      fireEvent.pointerDown(separator, { clientX: 500, pointerId: 1 }),
    ).not.toThrow()
    fireEvent.pointerMove(separator, { clientX: 450, pointerId: 1 })
    expect(onChange).toHaveBeenLastCalledWith(470)
  })
})
