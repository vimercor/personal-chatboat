import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { highlightText, rehypeSearchHighlight } from './searchHighlight'

afterEach(() => {
  cleanup()
})

describe('highlightText', () => {
  it('marks every non-overlapping occurrence case-insensitively and preserves casing', () => {
    const { container } = render(
      <p>{highlightText('Needle here and NEEDLE there, needle', 'needle')}</p>,
    )
    const marks = Array.from(container.querySelectorAll('mark.search-hit'))
    expect(marks.map((mark) => mark.textContent)).toEqual(['Needle', 'NEEDLE', 'needle'])
    expect(marks.every((mark) => mark.getAttribute('data-search-hit') === 'true')).toBe(true)
    expect(marks.every((mark) => mark.getAttribute('data-search-active') === null)).toBe(true)
    expect(marks.every((mark) => !mark.classList.contains('search-hit-active'))).toBe(true)
    expect(container.textContent).toBe('Needle here and NEEDLE there, needle')
  })

  it('marks only the matching occurrence as active', () => {
    const { container } = render(
      <p>{highlightText('needle and needle and needle', 'needle', 1)}</p>,
    )
    const marks = Array.from(container.querySelectorAll('mark.search-hit'))
    expect(marks).toHaveLength(3)
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    const active = container.querySelector('[data-search-active="true"]') as HTMLElement
    expect(active.textContent).toBe('needle')
    expect(active.classList.contains('search-hit-active')).toBe(true)
    expect(marks.filter((mark) => mark.classList.contains('search-hit-active'))).toEqual([active])
  })

  it('handles non-overlapping repeats, trimming and empty queries', () => {
    const { container, rerender } = render(<p>{highlightText('aaaa', 'aa', 0)}</p>)
    expect(
      Array.from(container.querySelectorAll('mark.search-hit')).map((m) => m.textContent),
    ).toEqual(['aa', 'aa'])
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)

    rerender(<p>{highlightText('find the needle', '  NEEDLE  ')}</p>)
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(1)

    rerender(<p>{highlightText('find the needle', '')}</p>)
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(0)
    expect(container.textContent).toBe('find the needle')
  })
})

describe('rehypeSearchHighlight', () => {
  function renderMarkdown(markdown: string, query: string, activeOccurrence?: number | null) {
    return render(
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[
          rehypeSearchHighlight({ query, activeOccurrence }),
        ]}
      >
        {markdown}
      </ReactMarkdown>,
    )
  }

  it('marks matches in markdown paragraphs, inline code and fenced code blocks in document order', () => {
    const markdown = [
      'A needle in text and `needle` inline.',
      '',
      '```python',
      'needle = "needle"',
      '```',
    ].join('\n')
    const { container } = renderMarkdown(markdown, 'needle', 2)
    const marks = Array.from(container.querySelectorAll('mark.search-hit'))
    expect(marks.map((mark) => mark.textContent)).toEqual([
      'needle',
      'needle',
      'needle',
      'needle',
    ])
    expect(marks[1].closest('code')).toBeTruthy()
    expect(marks[2].closest('pre')).toBeTruthy()
    expect(marks[3].closest('pre')).toBeTruthy()
    expect(marks.every((mark) => mark.getAttribute('data-search-hit') === 'true')).toBe(true)
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(marks[2].classList.contains('search-hit-active')).toBe(true)
    expect(marks[2].getAttribute('data-search-active')).toBe('true')
  })

  it('tracks the active occurrence across separate markdown nodes', () => {
    const markdown = 'first needle then **second needle**\n\nthird `needle`'
    const { container, rerender } = render(
      <ReactMarkdown rehypePlugins={[rehypeSearchHighlight({ query: 'needle', activeOccurrence: 1 })]}>
        {markdown}
      </ReactMarkdown>,
    )
    let marks = Array.from(container.querySelectorAll('mark.search-hit'))
    expect(marks).toHaveLength(3)
    expect(marks[1].closest('strong')).toBeTruthy()
    expect(marks[1].getAttribute('data-search-active')).toBe('true')
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)

    rerender(
      <ReactMarkdown rehypePlugins={[rehypeSearchHighlight({ query: 'needle', activeOccurrence: 2 })]}>
        {markdown}
      </ReactMarkdown>,
    )
    marks = Array.from(container.querySelectorAll('mark.search-hit'))
    expect(marks[2].closest('code')).toBeTruthy()
    expect(marks[2].classList.contains('search-hit-active')).toBe(true)
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
  })

  it('adds no marks for an empty or whitespace query', () => {
    const { container } = renderMarkdown('needle needle', '   ')
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(0)
  })
})
