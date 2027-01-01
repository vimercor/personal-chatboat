import { describe, it, expect, beforeEach, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { CodeBlock } from './CodeBlock'
import { highlightCode } from '../lib/highlight'

vi.mock('../lib/highlight', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/highlight')>()
  return { ...actual, highlightCode: vi.fn(actual.highlightCode) }
})

beforeEach(() => {
  cleanup()
  vi.mocked(highlightCode).mockClear()
})

function codeChild(children: ReactNode) {
  return <code className="language-python">{children}</code>
}

describe('CodeBlock', () => {
  it('highlights known languages by default', () => {
    render(
      <CodeBlock>
        {codeChild('def greet():\n    return "hi"')}
      </CodeBlock>,
    )
    expect(highlightCode).toHaveBeenCalled()
    expect(document.querySelector('.codeblock code.hljs')?.textContent).toContain(
      'def greet():',
    )
    expect(document.querySelector('.codeblock .hljs-keyword')?.textContent).toBe(
      'def',
    )
  })

  it('renders plain code without calling highlightCode when deferred', () => {
    render(
      <CodeBlock deferHighlight>
        {codeChild('def greet():\n    return "hi"')}
      </CodeBlock>,
    )
    expect(highlightCode).not.toHaveBeenCalled()
    expect(document.querySelector('.codeblock .hljs')).toBeNull()
    expect(document.querySelector('.codeblock [class*="hljs-"]')).toBeNull()
    const code = document.querySelector('.codeblock pre code') as HTMLElement
    expect(code).toBeTruthy()
    expect(code.textContent).toBe('def greet():\n    return "hi"')
  })

  it('preserves search marks in the deferred plain path', () => {
    render(
      <CodeBlock deferHighlight>
        {codeChild(
          <>
            def <mark className="search-hit search-hit-active" data-search-hit="true" data-search-active="true">needle</mark>():
          </>,
        )}
      </CodeBlock>,
    )
    const mark = document.querySelector('.codeblock pre mark.search-hit')
    expect(mark?.textContent).toBe('needle')
    expect(mark?.getAttribute('data-search-active')).toBe('true')
    expect(document.querySelector('.codeblock .hljs')).toBeNull()
  })

  it('preserves search marks in the highlighted path', () => {
    render(
      <CodeBlock>
        {codeChild(
          <>
            def <mark className="search-hit search-hit-active" data-search-hit="true" data-search-active="true">needle</mark>():
          </>,
        )}
      </CodeBlock>,
    )
    const mark = document.querySelector('.codeblock pre mark.search-hit')
    expect(mark?.textContent).toBe('needle')
    expect(mark?.getAttribute('data-search-active')).toBe('true')
    expect(document.querySelector('.codeblock .hljs-keyword')?.textContent).toBe(
      'def',
    )
  })
})
