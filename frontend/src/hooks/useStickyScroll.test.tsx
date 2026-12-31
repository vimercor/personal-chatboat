import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStickyScroll } from './useStickyScroll'

interface Row {
  id: number
  top: number
}

let api: ReturnType<typeof useStickyScroll>
let scrollTo: ReturnType<typeof vi.fn>

function Harness({
  threadKey = 1,
  signal,
  rows,
}: {
  threadKey?: number
  signal: string
  rows: Row[]
}) {
  const ref = useRef<HTMLDivElement>(null)
  api = useStickyScroll(ref, threadKey, signal)
  return (
    <div ref={ref} data-testid="scroller">
      {rows.map((row) => (
        <div key={row.id} data-message-id={row.id} data-top={row.top} />
      ))}
    </div>
  )
}

const rows: Row[] = [
  { id: 1, top: 0 },
  { id: 2, top: 300 },
]

function metrics(scrollTop: number, scrollHeight = 1000) {
  const el = screen.getByTestId('scroller')
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight })
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: 400 })
  Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: scrollTop })
  return el
}

function scrollAt(scrollTop: number) {
  const el = metrics(scrollTop)
  fireEvent.scroll(el)
  return el
}

beforeEach(() => {
  scrollTo = vi.fn()
  HTMLElement.prototype.scrollTo = scrollTo as unknown as HTMLElement['scrollTo']
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const top = this.dataset.top
    return {
      top: top === undefined ? 0 : Number(top) - (this.parentElement?.scrollTop ?? 0),
    } as DOMRect
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useStickyScroll', () => {
  it('jumps to the bottom instantly on open', () => {
    render(<Harness signal="2:a" rows={rows} />)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'auto' })
    expect(api.isNearBottom).toBe(true)
  })

  it('follows growth smoothly while pinned', () => {
    const { rerender } = render(<Harness signal="2:a" rows={rows} />)
    scrollAt(600)
    scrollTo.mockClear()
    rerender(<Harness signal="2:b" rows={rows} />)
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' })
  })

  it('jumps instantly when the transcript first loads', () => {
    const { rerender } = render(<Harness signal="0:" rows={[]} />)
    metrics(0)
    scrollTo.mockClear()
    rerender(<Harness signal="2:a" rows={rows} />)
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'auto' })
  })

  it('stays pinned through the intermediate events of its own smooth scroll', () => {
    const { rerender } = render(<Harness signal="2:a" rows={rows} />)
    scrollAt(600)
    metrics(600, 2000)
    rerender(<Harness signal="2:b" rows={rows} />)
    act(() => {
      const el = metrics(900, 2000)
      fireEvent.scroll(el)
    })
    expect(api.isNearBottom).toBe(true)

    act(() => {
      const el = metrics(700, 2000)
      fireEvent.scroll(el)
    })
    expect(api.isNearBottom).toBe(false)
  })

  it('keeps the anchor row in place for a reader who scrolled up', () => {
    const { rerender } = render(<Harness signal="2:a" rows={rows} />)
    const el = scrollAt(350)
    expect(api.isNearBottom).toBe(false)
    scrollTo.mockClear()

    // Content above the anchor (row 2, 50px past its top) grows by 120px.
    rerender(
      <Harness
        signal="2:b"
        rows={[
          { id: 1, top: 0 },
          { id: 2, top: 420 },
        ]}
      />,
    )
    expect(el.scrollTop).toBe(470)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('leaves the position alone when content grows below the anchor', () => {
    const { rerender } = render(<Harness signal="2:a" rows={rows} />)
    const el = scrollAt(100)
    scrollTo.mockClear()
    rerender(<Harness signal="3:a" rows={[...rows, { id: 3, top: 900 }]} />)
    expect(el.scrollTop).toBe(100)
    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('resets to pinned at the bottom when the thread changes', () => {
    const { rerender } = render(<Harness signal="2:a" rows={rows} />)
    scrollAt(0)
    expect(api.isNearBottom).toBe(false)
    scrollTo.mockClear()
    rerender(<Harness threadKey={2} signal="2:z" rows={rows} />)
    expect(api.isNearBottom).toBe(true)
    expect(scrollTo).toHaveBeenCalledTimes(1)
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'auto' })
  })

  it('scrollToBottom re-pins', () => {
    const { rerender } = render(<Harness signal="2:a" rows={rows} />)
    scrollAt(0)
    scrollTo.mockClear()
    act(() => api.scrollToBottom())
    expect(api.isNearBottom).toBe(true)
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' })
    scrollTo.mockClear()
    rerender(<Harness signal="2:b" rows={rows} />)
    expect(scrollTo).toHaveBeenCalledWith({ top: 1000, behavior: 'smooth' })
  })
})
