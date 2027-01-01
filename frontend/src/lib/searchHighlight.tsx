/** Search-match highlighting for plain text and markdown HAST trees. */
import type { ReactNode } from 'react'

export interface SearchHighlightOptions {
  query: string
  activeOccurrence?: number | null
}

interface HastText {
  type: 'text'
  value: string
}

interface HastElement {
  type: 'element'
  tagName: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

interface HastRoot {
  type: 'root'
  children?: HastNode[]
}

type HastNode = HastText | HastElement | HastRoot | { type: string; [key: string]: unknown }

/** Non-overlapping case-insensitive matches of the trimmed query in `text`. */
function matchRanges(text: string, query: string): Array<{ start: number; end: number }> {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const haystack = text.toLowerCase()
  const ranges: Array<{ start: number; end: number }> = []
  let from = 0
  for (;;) {
    const found = haystack.indexOf(needle, from)
    if (found === -1) break
    ranges.push({ start: found, end: found + needle.length })
    from = found + needle.length
  }
  return ranges
}

/** Wrap every occurrence in `<mark>`; the active per-text occurrence is stronger. */
export function highlightText(
  text: string,
  query: string,
  activeOccurrence?: number | null,
): ReactNode {
  const ranges = matchRanges(text, query)
  if (ranges.length === 0) return text
  const nodes: ReactNode[] = []
  let cursor = 0
  ranges.forEach((range, index) => {
    if (range.start > cursor) nodes.push(text.slice(cursor, range.start))
    const active = activeOccurrence != null && index === activeOccurrence
    nodes.push(
      <mark
        key={index}
        className={active ? 'search-hit search-hit-active' : 'search-hit'}
        data-search-hit="true"
        data-search-active={active ? 'true' : undefined}
      >
        {text.slice(range.start, range.end)}
      </mark>,
    )
    cursor = range.end
  })
  if (cursor < text.length) nodes.push(text.slice(cursor))
  return nodes
}

function markElement(value: string, active: boolean): HastElement {
  const properties: Record<string, unknown> = {
    className: active ? ['search-hit', 'search-hit-active'] : ['search-hit'],
    dataSearchHit: 'true',
  }
  if (active) properties.dataSearchActive = 'true'
  return {
    type: 'element',
    tagName: 'mark',
    properties,
    children: [{ type: 'text', value }],
  }
}

function splitTextNode(
  node: HastText,
  query: string,
  counter: { value: number },
  activeOccurrence: number | null,
): HastNode[] {
  const ranges = matchRanges(node.value, query)
  if (ranges.length === 0) return [node]
  const result: HastNode[] = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) {
      result.push({ type: 'text', value: node.value.slice(cursor, range.start) })
    }
    const active = activeOccurrence !== null && counter.value === activeOccurrence
    result.push(markElement(node.value.slice(range.start, range.end), active))
    counter.value += 1
    cursor = range.end
  }
  if (cursor < node.value.length) {
    result.push({ type: 'text', value: node.value.slice(cursor) })
  }
  return result
}

function transformTree(
  node: HastNode,
  query: string,
  activeOccurrence: number | null,
  counter: { value: number },
): void {
  const children = (node as { children?: HastNode[] }).children
  if (!Array.isArray(children)) return
  const nextChildren: HastNode[] = []
  for (const child of children) {
    if (child.type === 'text') {
      nextChildren.push(
        ...splitTextNode(child as HastText, query, counter, activeOccurrence),
      )
      continue
    }
    if (child.type === 'element') {
      const element = child as HastElement
      // Do not re-mark text inside a mark we already created.
      if (element.tagName === 'mark') {
        nextChildren.push(element)
        continue
      }
      transformTree(element, query, activeOccurrence, counter)
    } else if (Array.isArray((child as { children?: HastNode[] }).children)) {
      transformTree(child, query, activeOccurrence, counter)
    }
    nextChildren.push(child)
  }
  ;(node as { children?: HastNode[] }).children = nextChildren
}

/**
 * Rehype plugin factory: returns a unified attacher that walks HAST text nodes
 * in document order and wraps matches in `<mark>` elements. A direct call with
 * a HAST tree is also accepted for standalone testing.
 */
export function rehypeSearchHighlight(options: SearchHighlightOptions) {
  const query = options.query.trim()
  const activeOccurrence =
    options.activeOccurrence == null ? null : options.activeOccurrence
  const run = (tree: HastNode) => {
    if (!query) return
    transformTree(tree, query, activeOccurrence, { value: 0 })
  }
  return function searchHighlightPlugin(tree?: HastNode) {
    if (tree && typeof tree === 'object' && 'type' in tree) {
      run(tree)
      return
    }
    return (nextTree: HastNode) => run(nextTree)
  }
}
