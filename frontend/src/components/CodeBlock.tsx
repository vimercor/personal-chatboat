/** Fenced code block: language tag, Copy, and theme-aware highlighting. */
import { isValidElement, memo, useMemo, type ReactNode } from 'react'
import { useCopy } from '../hooks/useCopy'
import { downloadText, extensionFor } from '../lib/codeDownload'
import { highlightCode } from '../lib/highlight'

/** Recursively extract plain text from react-markdown children. */
function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) {
    return textOf((node.props as { children?: ReactNode }).children)
  }
  return ''
}

interface SearchMarkRange {
  start: number
  end: number
  active: boolean
}

/** Collect flattened text offsets of search marks inserted by rehype. */
function collectSearchMarks(
  node: ReactNode,
  marks: SearchMarkRange[],
  state: { offset: number },
): void {
  if (node == null || typeof node === 'boolean') return
  if (typeof node === 'string' || typeof node === 'number') {
    state.offset += String(node).length
    return
  }
  if (Array.isArray(node)) {
    for (const child of node) collectSearchMarks(child, marks, state)
    return
  }
  if (isValidElement(node)) {
    const props = node.props as {
      children?: ReactNode
      'data-search-hit'?: string
      'data-search-active'?: string
    }
    if (node.type === 'mark' && props['data-search-hit'] === 'true') {
      const start = state.offset
      state.offset += textOf(props.children).length
      marks.push({
        start,
        end: state.offset,
        active: props['data-search-active'] === 'true',
      })
      return
    }
    collectSearchMarks(props.children, marks, state)
  }
}

/** Wrap text ranges in already-highlighted HTML without breaking token spans. */
function applyMarksToHtml(html: string, marks: SearchMarkRange[]): string {
  if (marks.length === 0 || typeof document === 'undefined') return html
  const container = document.createElement('div')
  container.innerHTML = html
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  const textNodes: Array<{ node: Text; start: number }> = []
  let offset = 0
  for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) {
    const textNode = current as Text
    textNodes.push({ node: textNode, start: offset })
    offset += textNode.data.length
  }
  const activatedMarks = new Set<SearchMarkRange>()
  for (const { node, start } of textNodes) {
    const end = start + node.data.length
    const overlapping = marks.filter((mark) => mark.end > start && mark.start < end)
    if (overlapping.length === 0) continue
    const fragment = document.createDocumentFragment()
    let local = 0
    for (const mark of overlapping) {
      const from = Math.max(mark.start, start) - start
      const to = Math.min(mark.end, end) - start
      if (from > local) {
        fragment.appendChild(document.createTextNode(node.data.slice(local, from)))
      }
      // An occurrence spanning token spans is split into fragments; only the
      // first fragment is the active one.
      const active = mark.active && !activatedMarks.has(mark)
      if (active) activatedMarks.add(mark)
      const element = document.createElement('mark')
      element.className = active
        ? 'search-hit search-hit-active'
        : 'search-hit'
      element.setAttribute('data-search-hit', 'true')
      if (active) element.setAttribute('data-search-active', 'true')
      element.textContent = node.data.slice(from, to)
      fragment.appendChild(element)
      local = to
    }
    if (local < node.data.length) {
      fragment.appendChild(document.createTextNode(node.data.slice(local)))
    }
    node.parentNode?.replaceChild(fragment, node)
  }
  return container.innerHTML
}

/** Pull "python" out of the language-python class react-markdown adds. */
export function languageOf(node: ReactNode): string | null {
  if (!isValidElement(node)) return null
  const className = (node.props as { className?: string }).className ?? ''
  const match = /language-([\w+#-]+)/.exec(className)
  return match ? match[1] : null
}

export const CodeBlock = memo(function CodeBlock({
  children,
  deferHighlight = false,
}: {
  children?: ReactNode
  deferHighlight?: boolean
}) {
  const { copy, copied } = useCopy()
  const language = languageOf(children)
  const code = textOf(children)
  // Markdown re-renders hand us a fresh children element even when the code is
  // unchanged; highlight by the extracted strings so only real code/language
  // changes do work.
  const highlighted = useMemo(
    () => (deferHighlight ? null : highlightCode(code, language)),
    [code, language, deferHighlight],
  )
  const searchMarks: SearchMarkRange[] = []
  collectSearchMarks(children, searchMarks, { offset: 0 })
  const marksSignature = searchMarks
    .map((mark) => `${mark.start}:${mark.end}:${mark.active ? 1 : 0}`)
    .join(',')
  const markedHtml = useMemo(
    () =>
      highlighted === null
        ? ''
        : applyMarksToHtml(highlighted, searchMarks),
    // searchMarks only matters through its serialized signature.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [highlighted, marksSignature],
  )
  // react-markdown hands us a `<code>` element as the pre child; unwrap it so
  // the deferred path still renders exactly one `<code>` while preserving any
  // search `<mark>` children.
  const codeElement =
    isValidElement(children) && children.type === 'code'
      ? (children.props as { children?: ReactNode }).children
      : children

  return (
    <div className="codeblock" data-language={language ?? undefined}>
      <div className="codeblock-toolbar">
        <span className="codeblock-lang">{language ?? 'code'}</span>
        <span className="flex gap-[var(--space-2)]">
          <button
            type="button"
            className="codeblock-copy"
            aria-label="Download code"
            onClick={() =>
              downloadText(code, `snippet.${extensionFor(language)}`)
            }
          >
            Download
          </button>
          <button type="button" className="codeblock-copy" onClick={() => void copy(code)}>
            {copied ? 'Copied!' : 'Copy'}
          </button>
        </span>
      </div>
      <pre>
        {highlighted === null ? (
          <code
            className={language ? `language-${language}` : undefined}
          >
            {codeElement}
          </code>
        ) : (
          <code
            className={`hljs language-${language}`}
            dangerouslySetInnerHTML={{ __html: markedHtml }}
          />
        )}
      </pre>
    </div>
  )
})
