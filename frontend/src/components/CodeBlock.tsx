/** Fenced code block: language tag, Copy, and theme-aware highlighting. */
import { isValidElement, type ReactNode } from 'react'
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
  const code = textOf(children)
  const highlighted = highlightCode(code, language)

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
          children
        ) : (
          <code
            className={`hljs language-${language}`}
            dangerouslySetInnerHTML={{ __html: highlighted }}
          />
        )}
      </pre>
    </div>
  )
}
