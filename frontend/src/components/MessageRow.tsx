/** One conversation row: role-styled bubble, markdown body, hover redo icon. */
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Message } from '../types'

export interface MessageRowProps {
  message: Message
  onRedo?: () => void
  /** Only the last assistant message in the thread is redoable. */
  canRedo: boolean
}

const statusNote: Partial<Record<Message['status'], string>> = {
  interrupted: '· interrupted',
  failed: '· failed',
  streaming: '…',
}

export function MessageRow({ message, onRedo, canRedo }: MessageRowProps) {
  const isUser = message.role === 'user'
  const showRedo = !isUser && canRedo && onRedo !== undefined
  return (
    <div className="flex flex-col items-start gap-1 group">
      <div
        className={
          'max-w-[85%] rounded-[var(--radius-lg)] px-[var(--space-4)] py-[var(--space-2)] ' +
          (isUser
            ? 'self-end bg-[var(--accent-soft)] text-[var(--ink)]'
            : 'bg-[var(--surface)] border border-[var(--edge)] text-[var(--ink)]')
        }
        data-role={message.role}
        data-status={message.status}
      >
        {isUser ? (
          <p className="whitespace-pre-wrap">{message.content}</p>
        ) : (
          <div className="prose-sm">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>
              {message.content}
            </ReactMarkdown>
          </div>
        )}
        {message.status !== 'complete' && (
          <span className="text-xs text-[var(--ink-muted)]">
            {statusNote[message.status]}
          </span>
        )}
      </div>
      {showRedo && (
        <button
          type="button"
          aria-label="Redo response"
          onClick={onRedo}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 transition-opacity text-xs text-[var(--ink-muted)] hover:text-[var(--accent)]"
        >
          ↻ Redo
        </button>
      )}
    </div>
  )
}
