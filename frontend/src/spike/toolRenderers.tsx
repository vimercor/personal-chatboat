import { memo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type {
  ReasoningMessagePartProps,
  TextMessagePartProps,
  ToolCallMessagePartProps,
} from '@assistant-ui/react'
import type {
  FormAnswer,
  FormRequest,
  PermissionDecision,
  PermissionRequest,
  ToolCall,
} from '../types'
import { CodeBlock } from '../components/CodeBlock'
import { FormBar } from '../components/FormBar'
import { PermissionBar } from '../components/PermissionBar'
import { TerminalBlock } from '../components/TerminalBlock'
import { ThinkingBlock } from '../components/ThinkingBlock'
import { highlightText, rehypeSearchHighlight } from '../lib/searchHighlight'
import { terminalCommand } from '../lib/toolTerminal'

/** Render an arbitrary tool payload: strings verbatim, everything else JSON. */
function stringify(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

/**
 * Collapsible card for one tool call. The header always shows the tool name
 * and its live state; args and result are revealed on click so long tool
 * payloads do not dominate the transcript.
 */
export function ToolCallRenderer(props: ToolCallMessagePartProps) {
  const [open, setOpen] = useState(false)
  const hasResult = props.result !== undefined
  const isRunning =
    props.status?.type === 'running' || (!hasResult && !props.isError)
  const hasArgs =
    props.args != null &&
    typeof props.args === 'object' &&
    Object.keys(props.args as object).length > 0
  const callStatus: ToolCall['status'] = props.isError
    ? 'failed'
    : isRunning
      ? 'running'
      : 'success'
  const command = terminalCommand({
    id: props.toolCallId,
    name: props.toolName,
    input: props.args,
    status: callStatus,
  })

  return (
    <div
      data-testid="tool-call"
      className="my-1 rounded-[var(--radius-md)] border px-[var(--space-3)] py-[var(--space-2)] text-sm"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      <button
        type="button"
        aria-expanded={open}
        className="flex w-full items-center gap-2 text-left"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span aria-hidden="true" style={{ color: 'var(--ink-muted)' }}>
          {open ? '▾' : '▸'}
        </span>
        <span style={{ fontWeight: 600, color: 'var(--ink)' }}>
          {props.toolName}
        </span>
        {isRunning && (
          <span className="text-xs" style={{ color: 'var(--accent)' }}>
            running…
          </span>
        )}
        {props.isError && (
          <span className="text-xs" style={{ color: 'var(--danger)' }}>
            Failed
          </span>
        )}
      </button>
      {open && (
        <div className="mt-1 flex flex-col gap-1">
          {command ? (
            <TerminalBlock
              command={command}
              output={
                !props.isError && hasResult ? stringify(props.result) : undefined
              }
              error={
                props.isError && hasResult ? stringify(props.result) : undefined
              }
              status={callStatus}
            />
          ) : (
            <>
              {hasArgs && (
                <pre
                  className="overflow-auto text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  {stringify(props.args)}
                </pre>
              )}
              {hasResult && (
                <pre
                  className="overflow-auto text-xs"
                  style={{
                    color: props.isError
                      ? 'var(--danger)'
                      : 'var(--ink-muted)',
                  }}
                >
                  {stringify(props.result)}
                </pre>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export interface SearchHighlightProps {
  searchQuery?: string
  searchActiveOccurrence?: number | null
}

/** Compare only the props that change the rendered text/marks. */
function textPartPropsEqual(
  prev: TextMessagePartProps & SearchHighlightProps,
  next: TextMessagePartProps & SearchHighlightProps,
): boolean {
  return (
    prev.text === next.text &&
    prev.status?.type === next.status?.type &&
    (prev.searchQuery ?? '') === (next.searchQuery ?? '') &&
    (prev.searchActiveOccurrence ?? null) ===
      (next.searchActiveOccurrence ?? null)
  )
}

/** User text: literal whitespace, matching ChatView's user bubbles. */
export const PlainTextRenderer = memo(function PlainTextRenderer({
  text,
  searchQuery = '',
  searchActiveOccurrence = null,
}: TextMessagePartProps & SearchHighlightProps) {
  const query = searchQuery.trim()
  return (
    <p className="whitespace-pre-wrap">
      {query ? highlightText(text, query, searchActiveOccurrence) : text}
    </p>
  )
}, textPartPropsEqual)

/**
 * Assistant text: markdown with fenced code blocks, matching ChatView's
 * MessageRow so replies keep their formatting under the new view.
 */
export const MarkdownTextRenderer = memo(function MarkdownTextRenderer({
  text,
  status,
  searchQuery = '',
  searchActiveOccurrence = null,
}: TextMessagePartProps & SearchHighlightProps) {
  const query = searchQuery.trim()
  const streaming = status?.type === 'running'
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={
          query
            ? [
                rehypeSearchHighlight({
                  query,
                  activeOccurrence: searchActiveOccurrence,
                }),
              ]
            : []
        }
        components={{
          pre: (props) => (
            <CodeBlock deferHighlight={streaming}>{props.children}</CodeBlock>
          ),
          table: ({ node, ...rest }) => {
            void node
            return (
              <div className="markdown-table-scroll">
                <table {...rest} />
              </div>
            )
          },
          a: ({ node, href, children, ...rest }) => {
            void node
            if (href?.startsWith('#')) {
              return (
                <a href={href} {...rest}>
                  {children}
                </a>
              )
            }
            return (
              <a href={href} {...rest} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            )
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}, textPartPropsEqual)

/** Streamed reasoning, rendered with the existing collapsible ThinkingBlock. */
export function ReasoningRenderer({ text, status }: ReasoningMessagePartProps) {
  return <ThinkingBlock text={text} streaming={status?.type === 'running'} />
}

/**
 * Permission approvals rendered inside the assistant-ui thread. Delegates to
 * the existing PermissionBar so approve/reject semantics stay identical to
 * the legacy ChatView path.
 */
export function PermissionRenderer({
  permissions,
  onReply,
}: {
  permissions: PermissionRequest[]
  onReply: (requestId: string, decision: PermissionDecision) => void
}) {
  return (
    <div
      data-testid="permission-renderer"
      className="max-h-[60dvh] overflow-y-auto"
    >
      <PermissionBar permissions={permissions} onReply={onReply} />
    </div>
  )
}

/**
 * Structured form requests rendered inside the assistant-ui thread. Delegates
 * to the existing FormBar so field types and validation stay identical to the
 * legacy ChatView path.
 */
export function FormRenderer({
  forms,
  onSubmit,
  onCancel,
}: {
  forms: FormRequest[]
  onSubmit: (formId: string, answer: FormAnswer) => void
  onCancel: (formId: string) => void
}) {
  return (
    <div
      data-testid="form-renderer"
      className="max-h-[60dvh] overflow-y-auto"
    >
      <FormBar forms={forms} onSubmit={onSubmit} onCancel={onCancel} />
    </div>
  )
}
