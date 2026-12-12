import { useEffect, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { enhancePrompt } from '../api/chat'
import type { Agent } from '../types'

export interface ComposerProps {
  /** Current draft text, owned by the parent. */
  draft: string
  onDraftChange: (text: string) => void
  onSend: (text: string) => void
  /** Parent hook fired alongside the internal enhance call (wiring seam). */
  onEnhance?: () => void
  agent: Agent | null
  /** Agent chip click: parent starts a NEW thread with this agent. */
  onAgentClick: (agent: Agent) => void
  disabled: boolean
  /** Optional controls above the textarea (OpenCode agent/model/commands). */
  toolbar?: React.ReactNode
  /**
   * Optional file search for typing `@`: receives the fragment after `@` and
   * resolves paths relative to the thread workspace. When omitted, no picker.
   */
  onSearchFiles?: (query: string) => Promise<string[]>
  /** OpenCode-only: trigger a manual compaction. */
  onCompact?: () => void
  /** Whether the Compact button should be disabled. */
  compactDisabled?: boolean
  /** Whether a compaction is in flight. */
  compacting?: boolean
}

/** The fragment being typed after `@` (start is the index of the `@`). */
interface Mention {
  query: string
  start: number
}

/**
 * Message composer: textarea, sparkle Enhance button (one-shot rewrite with
 * undo), the active-agent chip, and Send. Enhance never triggers send.
 */
export function Composer({
  draft,
  onDraftChange,
  onSend,
  onEnhance,
  agent,
  onAgentClick,
  disabled,
  toolbar,
  onSearchFiles,
  onCompact,
  compactDisabled,
  compacting,
}: ComposerProps) {
  const [enhancing, setEnhancing] = useState(false)
  const [original, setOriginal] = useState<string | null>(null)
  const [enhanceError, setEnhanceError] = useState<string | null>(null)
  const [mention, setMention] = useState<Mention | null>(null)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [activeIndex, setActiveIndex] = useState(0)
  /** Latest draft, so the async enhance resolution can detect mid-flight edits. */
  const draftRef = useRef(draft)
  draftRef.current = draft
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mentionSeq = useRef(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    },
    [],
  )

  function closeMention() {
    mentionSeq.current += 1
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = null
    setMention(null)
    setSuggestions([])
    setActiveIndex(0)
  }

  function updateMention(text: string, caret: number) {
    if (!onSearchFiles) return
    const match = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))
    if (!match) {
      closeMention()
      return
    }
    const query = match[2]
    const start = caret - query.length - 1
    setMention({ query, start })
    const seq = ++mentionSeq.current
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      void onSearchFiles(query)
        .then((files) => {
          if (seq !== mentionSeq.current) return
          setSuggestions(files.slice(0, 8))
          setActiveIndex(0)
        })
        .catch(() => {
          if (seq === mentionSeq.current) setSuggestions([])
        })
    }, 120)
  }

  function handleChange(event: ChangeEvent<HTMLTextAreaElement>) {
    const text = event.target.value
    onDraftChange(text)
    if (onSearchFiles) {
      updateMention(text, event.target.selectionStart ?? text.length)
    }
  }

  function selectSuggestion(path: string) {
    if (!mention) return
    const before = draft.slice(0, mention.start)
    const after = draft.slice(mention.start + 1 + mention.query.length)
    onDraftChange(`${before}@${path} ${after}`)
    closeMention()
  }

  function send() {
    const text = draft.trim()
    if (!text || disabled) return
    onSend(text)
    onDraftChange('')
    setOriginal(null)
    setEnhanceError(null)
    closeMention()
    textareaRef.current?.focus()
  }

  async function handleEnhance() {
    const text = draft.trim()
    if (!text || enhancing || disabled) return
    onEnhance?.()
    const originalDraft = draft
    setOriginal(originalDraft)
    setEnhancing(true)
    setEnhanceError(null)
    try {
      const improved = await enhancePrompt(text)
      // The user may have kept typing while the request was in flight. Only
      // apply the rewrite if the draft is unchanged; otherwise drop it rather
      // than clobbering newer edits.
      if (draftRef.current.trim() === originalDraft.trim()) {
        onDraftChange(improved)
      } else {
        setEnhanceError('Draft changed while enhancing — enhance not applied')
      }
    } catch (error) {
      setEnhanceError(error instanceof Error ? error.message : 'Enhance failed')
    } finally {
      setEnhancing(false)
    }
  }

  function handleUndo() {
    if (original !== null) {
      onDraftChange(original)
      setOriginal(null)
      setEnhanceError(null)
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const pickerOpen = mention !== null && suggestions.length > 0
    if (pickerOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((index) => (index + 1) % suggestions.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex(
          (index) => (index - 1 + suggestions.length) % suggestions.length,
        )
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        selectSuggestion(suggestions[activeIndex])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMention()
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  const enhanceDisabled = disabled || enhancing || draft.trim() === ''

  return (
    <div
      className="border-t p-[var(--space-3)]"
      style={{ borderColor: 'var(--edge)', backgroundColor: 'var(--surface)' }}
    >
      {/* Full-width band, centered content column matching the chat column. */}
      <div className="mx-auto w-full">
      {toolbar && <div className="mb-[var(--space-2)]">{toolbar}</div>}
      {agent && (
        <button
          type="button"
          className="mb-[var(--space-2)] rounded-[var(--radius-md)] px-[var(--space-2)] py-[var(--space-1)] text-xs"
          style={{
            backgroundColor: 'var(--accent-soft)',
            color: 'var(--accent)',
          }}
          title="Start a new thread with this agent"
          aria-label={`Start a new thread with ${agent.name}`}
          onClick={() => onAgentClick(agent)}
        >
          {agent.name}
        </button>
      )}
      <div className="relative">
        {mention !== null && suggestions.length > 0 && (
          <div
            className="absolute inset-x-0 bottom-full mb-[var(--space-1)] overflow-hidden rounded-[var(--radius-md)] border shadow-lg"
            style={{
              borderColor: 'var(--edge)',
              backgroundColor: 'var(--surface)',
            }}
            role="listbox"
            aria-label="Workspace files"
          >
            {suggestions.map((path, index) => (
              <button
                key={path}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className="block w-full truncate px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                style={{
                  backgroundColor:
                    index === activeIndex ? 'var(--accent-soft)' : undefined,
                  color: index === activeIndex ? 'var(--accent)' : 'var(--ink)',
                }}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => selectSuggestion(path)}
              >
                {path}
              </button>
            ))}
          </div>
        )}
        <textarea
          ref={textareaRef}
          className="w-full resize-none rounded-[var(--radius-md)] border p-[var(--space-2)] text-base outline-none focus:border-[var(--accent)]"
          style={{ borderColor: 'var(--edge)' }}
          rows={3}
          placeholder="Ask anything…"
          aria-label="Message draft"
          value={draft}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onBlur={closeMention}
        />
      </div>
      {enhanceError && (
        <p
          className="mt-[var(--space-1)] text-xs"
          style={{ color: 'var(--accent)' }}
          role="alert"
        >
          {enhanceError}
        </p>
      )}
      <div className="mt-[var(--space-2)] flex items-center justify-end gap-[var(--space-2)]">
        {original !== null && (
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-xs"
            style={{ color: 'var(--ink-muted)' }}
            onClick={handleUndo}
          >
            undo
          </button>
        )}
        {onCompact && (
          <button
            type="button"
            aria-label="Compact conversation"
            title="Summarise older messages to free context"
            disabled={compactDisabled}
            onClick={onCompact}
            className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm disabled:cursor-not-allowed disabled:opacity-40"
            style={{ borderColor: 'var(--edge)', color: 'var(--ink-muted)' }}
          >
            {compacting ? 'Compacting…' : 'Compact'}
          </button>
        )}
        <button
          type="button"
          className="rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm disabled:cursor-not-allowed disabled:opacity-40"
          style={{ borderColor: 'var(--edge)', color: 'var(--accent)' }}
          onClick={() => void handleEnhance()}
          disabled={enhanceDisabled}
          title="Enhance prompt — rewrite the draft before sending"
        >
          {enhancing ? 'Enhancing…' : '✦ Enhance'}
        </button>
        <button
          type="button"
          className="rounded-[var(--radius-sm)] px-[var(--space-3)] py-[var(--space-1)] text-sm font-medium disabled:opacity-50"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--on-accent)' }}
          onClick={send}
          disabled={disabled || draft.trim() === ''}
        >
          Send
        </button>
      </div>
      </div>
    </div>
  )
}
