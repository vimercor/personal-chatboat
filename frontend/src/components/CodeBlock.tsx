/** Fenced code block: language tag + always-visible Copy button. */
import { isValidElement, type ReactNode } from 'react'
import { useCopy } from '../hooks/useCopy'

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

/** Pull "python" out of the language-python class react-markdown adds. */
export function languageOf(node: ReactNode): string | null {
  if (!isValidElement(node)) return null
  const className = (node.props as { className?: string }).className ?? ''
  const match = /language-([\w+#-]+)/.exec(className)
  return match ? match[1] : null
}

export function CodeBlock({ children }: { children?: ReactNode }) {
  const { copy, copied } = useCopy()
  const language = languageOf(children)

  return (
    <div className="codeblock" data-language={language ?? undefined}>
      <div className="codeblock-toolbar">
        <span className="codeblock-lang">{language ?? 'code'}</span>
        <button type="button" className="codeblock-copy" onClick={() => void copy(textOf(children))}>
          {copied ? 'Copied!' : 'Copy'}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  )
}
