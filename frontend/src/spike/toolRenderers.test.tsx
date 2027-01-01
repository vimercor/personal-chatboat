import { fireEvent, render, screen } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import type {
  ReasoningMessagePartProps,
  TextMessagePartProps,
  ToolCallMessagePartProps,
} from '@assistant-ui/react'
import {
  FormRenderer,
  MarkdownTextRenderer,
  PermissionRenderer,
  PlainTextRenderer,
  ReasoningRenderer,
  ToolCallRenderer,
} from './toolRenderers'
import { highlightText, rehypeSearchHighlight } from '../lib/searchHighlight'

vi.mock('../lib/searchHighlight', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../lib/searchHighlight')>()
  return {
    ...actual,
    highlightText: vi.fn((...args: Parameters<typeof actual.highlightText>) =>
      actual.highlightText(...args),
    ),
    rehypeSearchHighlight: vi.fn(
      (...args: Parameters<typeof actual.rehypeSearchHighlight>) =>
        actual.rehypeSearchHighlight(...args),
    ),
  }
})

function toolProps(
  overrides: Partial<ToolCallMessagePartProps> = {},
): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolCallId: 'tc-1',
    toolName: 'read_file',
    args: { path: 'README.md' },
    argsText: '{"path":"README.md"}',
    result: undefined,
    isError: false,
    status: { type: 'running' },
    ...overrides,
  } as unknown as ToolCallMessagePartProps
}

describe('ToolCallRenderer', () => {
  it('shows the tool name and reveals args and result on click', () => {
    render(
      <ToolCallRenderer
        {...toolProps({
          result: { content: 'hello' },
          status: { type: 'complete' },
        })}
      />,
    )
    expect(screen.getByText('read_file')).toBeTruthy()
    // Collapsed by default: payloads are hidden.
    expect(screen.queryByText(/"README.md"/)).toBeNull()
    expect(screen.queryByText(/"hello"/)).toBeNull()

    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText(/"README.md"/)).toBeTruthy()
    expect(screen.getByText(/"hello"/)).toBeTruthy()
  })

  it('marks an in-flight call as running', () => {
    render(<ToolCallRenderer {...toolProps()} />)
    expect(screen.getByText('running…')).toBeTruthy()
  })

  it('marks a failed call as Failed instead of running', () => {
    render(
      <ToolCallRenderer
        {...toolProps({ isError: true, status: { type: 'incomplete', reason: 'error' } })}
      />,
    )
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.queryByText('running…')).toBeNull()
  })

  it('renders a string result verbatim', () => {
    render(
      <ToolCallRenderer
        {...toolProps({ result: 'plain output', status: { type: 'complete' } })}
      />,
    )
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('plain output')).toBeTruthy()
  })

  it('renders a terminal block for shell tool calls', () => {
    render(
      <ToolCallRenderer
        {...toolProps({
          toolName: 'bash',
          args: { command: 'npm test' },
          result: '10 passed',
          status: { type: 'complete' },
        })}
      />,
    )
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('$ npm test')).toBeTruthy()
    expect(screen.getByText('10 passed')).toBeTruthy()
    expect(screen.queryByText(/"command": "npm test"/)).toBeNull()
    expect(screen.getByTestId('terminal-block')).toBeTruthy()
  })

  it('renders failed shell errors in the danger colour', () => {
    render(
      <ToolCallRenderer
        {...toolProps({
          toolName: 'bash',
          args: { cmd: 'make' },
          result: 'make: *** [all] Error 2',
          isError: true,
          status: { type: 'incomplete', reason: 'error' },
        })}
      />,
    )
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('$ make')).toBeTruthy()
    const error = screen.getByText('make: *** [all] Error 2')
    expect(error.style.color).toBe('var(--danger)')
  })

  it('keeps old rendering for non-shell calls and colours failed results as danger', () => {
    render(
      <ToolCallRenderer
        {...toolProps({
          toolName: 'glob',
          args: { pattern: '**/*.ts' },
          result: 'permission denied',
          isError: true,
          status: { type: 'incomplete', reason: 'error' },
        })}
      />,
    )
    fireEvent.click(screen.getByRole('button'))
    expect(screen.queryByTestId('terminal-block')).toBeNull()
    expect(screen.getByText(/"pattern": "\*\*\/\*\.ts"/)).toBeTruthy()
    const error = screen.getByText('permission denied')
    expect(error.style.color).toBe('var(--danger)')
    expect(screen.getByText('Failed')).toBeTruthy()
  })
})

function textProps(text: string, status = 'complete'): TextMessagePartProps {
  return { text, status: { type: status } } as unknown as TextMessagePartProps
}

describe('Text renderers', () => {
  it('renders assistant markdown as formatting', () => {
    render(<MarkdownTextRenderer {...textProps('Bold **text** and `code`')} />)
    expect(screen.getByText('text').tagName).toBe('STRONG')
    expect(screen.getByText('code').tagName).toBe('CODE')
  })

  it('renders user text literally', () => {
    render(<PlainTextRenderer {...textProps('raw **text**')} />)
    expect(screen.getByText('raw **text**')).toBeTruthy()
    expect(screen.queryByText('text')).toBeNull()
  })

  it('defers code highlighting while a text part is running and highlights once complete', () => {
    const md = ['```python', 'def greet():', '    return "hi"', '```'].join('\n')
    const { container, rerender } = render(
      <MarkdownTextRenderer {...textProps(md, 'running')} />,
    )
    expect(container.querySelector('.codeblock .hljs')).toBeNull()
    expect(container.querySelector('.codeblock pre')?.textContent).toContain(
      'def greet():',
    )

    rerender(<MarkdownTextRenderer {...textProps(md, 'complete')} />)
    expect(container.querySelector('.codeblock .hljs-keyword')?.textContent).toBe(
      'def',
    )
  })

  it('keeps search marks in code while streaming and after completion', () => {
    const md = ['```python', 'def needle():', '    return "needle"', '```'].join('\n')
    const { container, rerender } = render(
      <MarkdownTextRenderer
        {...textProps(md, 'running')}
        searchQuery="needle"
        searchActiveOccurrence={0}
      />,
    )
    const streamingMarks = Array.from(
      container.querySelectorAll('.codeblock pre mark.search-hit'),
    )
    expect(streamingMarks.map((mark) => mark.textContent)).toEqual([
      'needle',
      'needle',
    ])
    expect(streamingMarks[0].getAttribute('data-search-active')).toBe('true')
    expect(container.querySelector('.codeblock .hljs')).toBeNull()

    rerender(
      <MarkdownTextRenderer
        {...textProps(md, 'complete')}
        searchQuery="needle"
        searchActiveOccurrence={1}
      />,
    )
    const settledMarks = Array.from(
      container.querySelectorAll('.codeblock pre mark.search-hit'),
    )
    expect(settledMarks).toHaveLength(2)
    expect(settledMarks[1].getAttribute('data-search-active')).toBe('true')
    expect(container.querySelector('.codeblock .hljs-keyword')?.textContent).toBe(
      'def',
    )
  })

  it('renders reasoning through the collapsible ThinkingBlock', () => {
    const props = {
      text: 'hmm',
      status: { type: 'running' },
    } as unknown as ReasoningMessagePartProps
    render(<ReasoningRenderer {...props} />)
    expect(screen.getByTestId('thinking-block')).toBeTruthy()
    expect(screen.getByText('hmm')).toBeTruthy()
  })
})

describe('Text renderer memoization', () => {
  const highlightMock = vi.mocked(highlightText)
  const rehypeMock = vi.mocked(rehypeSearchHighlight)

  it('PlainTextRenderer skips work when text, status type and search props are unchanged', () => {
    const { container, rerender } = render(
      <PlainTextRenderer
        {...textProps('find the needle', 'running')}
        searchQuery="needle"
      />,
    )
    const baseline = highlightMock.mock.calls.length
    expect(baseline).toBeGreaterThan(0)
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(1)

    // New sibling props with the same text, status type and search props.
    rerender(
      <PlainTextRenderer
        {...textProps('find the needle', 'running')}
        searchQuery="needle"
        searchActiveOccurrence={null}
      />,
    )
    expect(highlightMock.mock.calls.length).toBe(baseline)

    // A status type flip still rerenders.
    rerender(
      <PlainTextRenderer
        {...textProps('find the needle', 'complete')}
        searchQuery="needle"
      />,
    )
    expect(highlightMock.mock.calls.length).toBeGreaterThan(baseline)
  })

  it('PlainTextRenderer rerenders when search query or active occurrence changes', () => {
    const { container, rerender } = render(
      <PlainTextRenderer
        {...textProps('needle and needle')}
        searchQuery="needle"
        searchActiveOccurrence={0}
      />,
    )
    const baseline = highlightMock.mock.calls.length
    expect(container.querySelector('[data-search-active="true"]')?.textContent).toBe(
      'needle',
    )

    rerender(
      <PlainTextRenderer
        {...textProps('needle and needle')}
        searchQuery="needle"
        searchActiveOccurrence={1}
      />,
    )
    expect(highlightMock.mock.calls.length).toBeGreaterThan(baseline)
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(
      container.querySelectorAll('mark.search-hit')[1].getAttribute(
        'data-search-active',
      ),
    ).toBe('true')

    const afterActive = highlightMock.mock.calls.length
    rerender(
      <PlainTextRenderer
        {...textProps('needle and needle')}
        searchQuery="and"
        searchActiveOccurrence={0}
      />,
    )
    expect(highlightMock.mock.calls.length).toBeGreaterThan(afterActive)
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(1)
    expect(container.querySelector('mark.search-hit')?.textContent).toBe('and')
  })

  it('MarkdownTextRenderer skips markdown work when text, status type and search props are unchanged', () => {
    const { container, rerender } = render(
      <MarkdownTextRenderer
        {...textProps('find **needle**', 'running')}
        searchQuery="needle"
      />,
    )
    const baseline = rehypeMock.mock.calls.length
    expect(baseline).toBeGreaterThan(0)
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(1)

    // New sibling props with the same text, status type and search props.
    rerender(
      <MarkdownTextRenderer
        {...textProps('find **needle**', 'running')}
        searchQuery="needle"
        searchActiveOccurrence={null}
      />,
    )
    expect(rehypeMock.mock.calls.length).toBe(baseline)

    // A status type flip still rerenders.
    rerender(
      <MarkdownTextRenderer
        {...textProps('find **needle**', 'complete')}
        searchQuery="needle"
      />,
    )
    expect(rehypeMock.mock.calls.length).toBeGreaterThan(baseline)
  })

  it('MarkdownTextRenderer rerenders when search query or active occurrence changes', () => {
    const { container, rerender } = render(
      <MarkdownTextRenderer
        {...textProps('needle and needle')}
        searchQuery="needle"
        searchActiveOccurrence={0}
      />,
    )
    const baseline = rehypeMock.mock.calls.length
    expect(container.querySelector('[data-search-active="true"]')?.textContent).toBe(
      'needle',
    )

    rerender(
      <MarkdownTextRenderer
        {...textProps('needle and needle')}
        searchQuery="needle"
        searchActiveOccurrence={1}
      />,
    )
    expect(rehypeMock.mock.calls.length).toBeGreaterThan(baseline)
    expect(container.querySelectorAll('[data-search-active="true"]')).toHaveLength(1)
    expect(
      container.querySelectorAll('mark.search-hit')[1].getAttribute(
        'data-search-active',
      ),
    ).toBe('true')

    const afterActive = rehypeMock.mock.calls.length
    rerender(
      <MarkdownTextRenderer
        {...textProps('needle and needle')}
        searchQuery="and"
        searchActiveOccurrence={0}
      />,
    )
    expect(rehypeMock.mock.calls.length).toBeGreaterThan(afterActive)
    expect(container.querySelectorAll('mark.search-hit')).toHaveLength(1)
    expect(container.querySelector('mark.search-hit')?.textContent).toBe('and')
  })
})

describe('PermissionRenderer', () => {
  it('wraps the card in a bounded scroll container', () => {
    render(
      <PermissionRenderer
        permissions={[
          { id: 'p1', action: 'bash', resources: ['ls'], status: 'pending' },
        ]}
        onReply={vi.fn()}
      />,
    )
    const wrapper = screen.getByTestId('permission-renderer')
    expect(wrapper.className).toContain('max-h-[60dvh]')
    expect(wrapper.className).toContain('overflow-y-auto')
  })

  it('renders pending requests and reports a decision', () => {
    const onReply = vi.fn()
    render(
      <PermissionRenderer
        permissions={[
          {
            id: 'p1',
            action: 'Run command',
            resources: ['ls'],
            status: 'pending',
          },
        ]}
        onReply={onReply}
      />,
    )
    // Unknown actions use the raw action as the title and also show it in the
    // raw action pill.
    expect(screen.getAllByText('Run command')).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    expect(onReply).toHaveBeenCalledWith('p1', 'once')
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
    expect(onReply).toHaveBeenCalledWith('p1', 'reject')
  })
})

describe('FormRenderer', () => {
  it('wraps the card in a bounded scroll container', () => {
    render(
      <FormRenderer
        forms={[
          {
            id: 'f1',
            title: 'Pick a branch',
            fields: [{ key: 'branch', type: 'string', title: 'Branch' }],
            status: 'pending',
          },
        ]}
        onSubmit={vi.fn()}
        onCancel={() => {}}
      />,
    )
    const wrapper = screen.getByTestId('form-renderer')
    expect(wrapper.className).toContain('max-h-[60dvh]')
    expect(wrapper.className).toContain('overflow-y-auto')
  })

  it('renders form fields and submits the answer', () => {
    const onSubmit = vi.fn()
    render(
      <FormRenderer
        forms={[
          {
            id: 'f1',
            title: 'Pick a branch',
            fields: [{ key: 'branch', type: 'string', title: 'Branch' }],
            status: 'pending',
          },
        ]}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    )
    expect(screen.getByText('Pick a branch')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Branch'), {
      target: { value: 'main' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(onSubmit).toHaveBeenCalledWith('f1', { branch: 'main' })
  })
})
