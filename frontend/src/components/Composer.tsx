import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent } from 'react'
import { enhancePrompt } from '../api/chat'
import type { Agent } from '../types'
import { ContextRing } from './ContextRing'
import type { ContextSegment } from './ContextRing'
import { ArrowUpIcon, SquareIcon } from './icons'
import {
  applyPromptDraft,
  deletePrompt,
  extractTemplateVariables,
  newPromptId,
  readPrompts,
  renderTemplate,
  upsertPrompt,
  writePrompts,
} from '../lib/promptLibrary'
import type { PromptTemplate } from '../lib/promptLibrary'

export interface SlashItem {
  kind: 'command' | 'skill'
  name: string
  description?: string | null
}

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
  /** Optional controls below the textarea, in the left rail. */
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
  /** True while a response is streaming; swaps Send for Stop. */
  streaming?: boolean
  /** Abort the in-flight run (Stop button). */
  onStop?: () => void
  /** Context usage for the ring; when omitted onCompact still shows a ring. */
  contextUsage?: {
    used: number
    limit?: number | null
    segments?: ContextSegment[]
    compacted?: boolean
  }
  /** Slash commands and skills offered by the `/` menu. */
  slashItems?: SlashItem[]
  /** Non-empty when a persisted draft was restored for this thread. */
  restoredDraft?: string | null
  /** Increment to move focus to the textarea (ignored on initial mount). */
  focusRequest?: number
  /** Sent drafts for this thread, oldest first; browsed with ArrowUp/ArrowDown. */
  inputHistory?: string[]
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
  streaming = false,
  onStop,
  contextUsage,
  slashItems = [],
  restoredDraft,
  focusRequest,
  inputHistory = [],
}: ComposerProps) {
  const [enhancing, setEnhancing] = useState(false)
  const [original, setOriginal] = useState<string | null>(null)
  const [enhanceError, setEnhanceError] = useState<string | null>(null)
  const [mention, setMention] = useState<Mention | null>(null)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [mentionSettled, setMentionSettled] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [slashActive, setSlashActive] = useState(0)
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null)
  const [restoredDismissed, setRestoredDismissed] = useState(false)
  const [historyIndex, setHistoryIndex] = useState<number | null>(null)
  const [promptMenuOpen, setPromptMenuOpen] = useState(false)
  const [prompts, setPrompts] = useState<PromptTemplate[]>([])
  const [promptTitle, setPromptTitle] = useState('')
  const [promptBody, setPromptBody] = useState('')
  const [editingPromptId, setEditingPromptId] = useState<string | null>(null)
  const [variablePrompt, setVariablePrompt] = useState<PromptTemplate | null>(null)
  const [variableValues, setVariableValues] = useState<Record<string, string>>({})
  const promptMenuRef = useRef<HTMLDivElement>(null)
  const historyDraftRef = useRef('')
  /** Latest draft, so the async enhance resolution can detect mid-flight edits. */
  const draftRef = useRef(draft)
  draftRef.current = draft
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const slashMenuRef = useRef<HTMLDivElement>(null)
  const mentionMenuRef = useRef<HTMLDivElement>(null)
  const caretToEndRef = useRef(false)
  const lastFocusRequest = useRef(focusRequest)
  const mentionSeq = useRef(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    },
    [],
  )

  useEffect(() => {
    setRestoredDismissed(false)
  }, [restoredDraft])

  useEffect(() => {
    if (focusRequest === undefined || focusRequest === lastFocusRequest.current) {
      return
    }
    lastFocusRequest.current = focusRequest
    const element = textareaRef.current
    if (!element) return
    element.focus()
    const end = element.value.length
    element.setSelectionRange?.(end, end)
  }, [focusRequest])

  const resizeTextarea = useCallback(() => {
    const element = textareaRef.current
    if (!element) return
    element.style.height = 'auto'
    if (element.scrollHeight === 0) return
    element.style.height = `${Math.min(element.scrollHeight, 200)}px`
    element.style.overflowY = element.scrollHeight > 200 ? 'auto' : 'hidden'
  }, [])

  useEffect(() => {
    resizeTextarea()
  }, [draft, resizeTextarea])

  // Slash item selection inserts text through the parent; once that draft lands,
  // move the caret to the end so typing continues after the trailing space.
  useEffect(() => {
    if (!caretToEndRef.current) return
    caretToEndRef.current = false
    const element = textareaRef.current
    if (!element) return
    element.focus()
    const end = element.value.length
    element.setSelectionRange?.(end, end)
  }, [draft])

  function closeMention() {
    mentionSeq.current += 1
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = null
    setMention(null)
    setSuggestions([])
    setMentionSettled(false)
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
    setMentionSettled(false)
    const seq = ++mentionSeq.current
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      void onSearchFiles(query)
        .then((files) => {
          if (seq !== mentionSeq.current) return
          setSuggestions(files.slice(0, 8))
          setMentionSettled(true)
          setActiveIndex(0)
        })
        .catch(() => {
          if (seq !== mentionSeq.current) return
          setSuggestions([])
          setMentionSettled(true)
        })
    }, 120)
  }

  function handleChange(event: ChangeEvent<HTMLTextAreaElement>) {
    const text = event.target.value
    onDraftChange(text)
    setHistoryIndex(null)
    setSlashActive(0)
    if (onSearchFiles) {
      updateMention(text, event.target.selectionStart ?? text.length)
    }
  }

  function handleBlur() {
    closeMention()
    if (slashOpen) setSlashDismissedFor(draft)
  }

  function selectSuggestion(path: string) {
    if (!mention) return
    const before = draft.slice(0, mention.start)
    const after = draft.slice(mention.start + 1 + mention.query.length)
    onDraftChange(`${before}@${path} ${after}`)
    setHistoryIndex(null)
    historyDraftRef.current = ''
    closeMention()
  }

  function send() {
    const text = draft.trim()
    if (!text || disabled) return
    onSend(text)
    onDraftChange('')
    setHistoryIndex(null)
    historyDraftRef.current = ''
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

  function selectSlashItem(item: SlashItem) {
    onDraftChange(`/${item.name} `)
    setHistoryIndex(null)
    historyDraftRef.current = ''
    setSlashActive(0)
    setSlashDismissedFor(null)
    caretToEndRef.current = true
    textareaRef.current?.focus()
  }

  function resetPromptForm() {
    setPromptTitle('')
    setPromptBody('')
    setEditingPromptId(null)
  }

  function openPromptMenu() {
    setPrompts(readPrompts())
    setVariablePrompt(null)
    setVariableValues({})
    resetPromptForm()
    setPromptMenuOpen(true)
  }

  function closePromptMenu() {
    setPromptMenuOpen(false)
    setVariablePrompt(null)
    setVariableValues({})
    resetPromptForm()
  }

  function insertRenderedPrompt(rendered: string) {
    onDraftChange(applyPromptDraft(draftRef.current, rendered))
    setHistoryIndex(null)
    closePromptMenu()
    caretToEndRef.current = true
    textareaRef.current?.focus()
  }

  function choosePrompt(template: PromptTemplate) {
    const variables = extractTemplateVariables(template.body)
    if (variables.length === 0) {
      insertRenderedPrompt(renderTemplate(template.body, {}))
      return
    }
    setVariablePrompt(template)
    setVariableValues(Object.fromEntries(variables.map((name) => [name, ''])))
  }

  function savePrompt() {
    const title = promptTitle.trim()
    if (editingPromptId) {
      const body = promptBody.trim()
      if (!title || !body) return
      const next = upsertPrompt(prompts, { id: editingPromptId, title, body })
      setPrompts(next)
      writePrompts(next)
      resetPromptForm()
      return
    }
    if (!title || draft.trim() === '') return
    const next = upsertPrompt(prompts, {
      id: newPromptId(),
      title,
      body: draft,
    })
    setPrompts(next)
    writePrompts(next)
    resetPromptForm()
  }

  function startEditPrompt(template: PromptTemplate) {
    setEditingPromptId(template.id)
    setPromptTitle(template.title)
    setPromptBody(template.body)
    setVariablePrompt(null)
  }

  function removePrompt(id: string) {
    const next = deletePrompt(prompts, id)
    setPrompts(next)
    writePrompts(next)
    if (editingPromptId === id) resetPromptForm()
    if (variablePrompt?.id === id) {
      setVariablePrompt(null)
      setVariableValues({})
    }
  }

  useEffect(() => {
    if (!promptMenuOpen) return
    function handleDocumentKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePromptMenu()
      }
    }
    function handleDocumentMouseDown(event: MouseEvent) {
      const target = event.target as Node | null
      if (target && promptMenuRef.current?.contains(target)) return
      closePromptMenu()
    }
    document.addEventListener('keydown', handleDocumentKeyDown)
    document.addEventListener('mousedown', handleDocumentMouseDown)
    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown)
      document.removeEventListener('mousedown', handleDocumentMouseDown)
    }
  })

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (slashOpen) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSlashActive((slashIndex + 1) % slashFiltered.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSlashActive(
          (slashIndex - 1 + slashFiltered.length) % slashFiltered.length,
        )
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault()
        selectSlashItem(slashFiltered[slashIndex])
        return
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setSlashDismissedFor(draft)
        return
      }
    }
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
    }
    if (mention !== null && event.key === 'Escape') {
      event.preventDefault()
      closeMention()
      return
    }
    if (event.key === 'ArrowUp' && inputHistory.length > 0) {
      const element = event.currentTarget
      const caret = element.selectionStart ?? draft.length
      const onFirstLine = !draft.slice(0, caret).includes('\n')
      if (draft === '' || onFirstLine) {
        if (historyIndex === null) {
          historyDraftRef.current = draft
          const nextIndex = inputHistory.length - 1
          setHistoryIndex(nextIndex)
          caretToEndRef.current = true
          onDraftChange(inputHistory[nextIndex])
          event.preventDefault()
          return
        }
        if (historyIndex > 0) {
          const nextIndex = historyIndex - 1
          setHistoryIndex(nextIndex)
          caretToEndRef.current = true
          onDraftChange(inputHistory[nextIndex])
          event.preventDefault()
          return
        }
      }
    }
    if (event.key === 'ArrowDown' && historyIndex !== null) {
      const element = event.currentTarget
      const caret = element.selectionStart ?? draft.length
      const onLastLine = !draft.slice(caret).includes('\n')
      if (onLastLine) {
        caretToEndRef.current = true
        if (historyIndex < inputHistory.length - 1) {
          const nextIndex = historyIndex + 1
          setHistoryIndex(nextIndex)
          onDraftChange(inputHistory[nextIndex])
        } else {
          setHistoryIndex(null)
          onDraftChange(historyDraftRef.current)
        }
        event.preventDefault()
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  const slashPrefix = /^\/[^\s]*$/.test(draft) ? draft.slice(1).toLowerCase() : null
  const slashFiltered =
    slashPrefix !== null && slashItems.length > 0
      ? slashItems.filter((item) =>
          item.name.toLowerCase().startsWith(slashPrefix),
        )
      : []
  const slashOpen =
    slashPrefix !== null &&
    slashDismissedFor !== draft &&
    slashFiltered.length > 0
  const slashIndex = slashOpen
    ? Math.min(slashActive, slashFiltered.length - 1)
    : 0

  useEffect(() => {
    if (!slashOpen) return
    const element = slashMenuRef.current?.querySelector<HTMLElement>(
      `[data-slash-index="${slashIndex}"]`,
    )
    element?.scrollIntoView?.({ block: 'nearest' })
  }, [slashIndex, slashOpen])

  useEffect(() => {
    if (mention === null || suggestions.length === 0) return
    const element = mentionMenuRef.current?.querySelector<HTMLElement>(
      `[data-mention-index="${activeIndex}"]`,
    )
    element?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, mention, suggestions])

  const enhanceDisabled = disabled || enhancing || draft.trim() === ''
  const ringUsage =
    contextUsage ?? (onCompact ? { used: 0, limit: null } : null)
  const showRestored = Boolean(restoredDraft) && !restoredDismissed

  return (
    <div
      data-composer-shell
      className="rounded-[var(--radius-lg)] border border-[var(--edge)] p-[var(--space-3)] focus-within:border-[var(--accent)]"
      style={{ backgroundColor: 'var(--surface)' }}
    >
      {showRestored && (
        <div
          className="mb-[var(--space-2)] flex items-center justify-between gap-[var(--space-2)] text-xs"
          style={{ color: 'var(--ink-muted)' }}
        >
          <span>Draft restored</span>
          <button
            type="button"
            className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[var(--space-1)]"
            style={{ color: 'var(--ink-muted)' }}
            onClick={() => setRestoredDismissed(true)}
          >
            Dismiss
          </button>
        </div>
      )}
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
        {slashOpen && (
          <div
            ref={slashMenuRef}
            className="absolute inset-x-0 bottom-full z-20 mb-[var(--space-1)] max-h-[280px] overflow-y-auto rounded-[var(--radius-md)] border p-[var(--space-1)] shadow-lg"
            style={{
              borderColor: 'var(--edge)',
              backgroundColor: 'var(--surface)',
              boxShadow: '0 8px 24px var(--shadow)',
            }}
            role="listbox"
            aria-label="Slash commands"
          >
            {(['command', 'skill'] as const).map((kind) => {
              const entries = slashFiltered
                .map((item, index) => ({ item, index }))
                .filter(({ item }) => item.kind === kind)
              if (entries.length === 0) return null
              const label = kind === 'command' ? 'Commands' : 'Skills'
              return (
                <div key={kind} role="group" aria-label={label}>
                  <div
                    role="heading"
                    aria-level={3}
                    className="px-[var(--space-2)] py-[var(--space-1)] text-xs font-medium uppercase"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {label}
                  </div>
                  {entries.map(({ item, index }) => (
                    <button
                      key={`${item.kind}-${item.name}`}
                      type="button"
                      role="option"
                      data-slash-index={index}
                      aria-selected={index === slashIndex}
                      className="flex w-full items-baseline gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                      style={{
                        backgroundColor:
                          index === slashIndex
                            ? 'var(--accent-soft)'
                            : 'transparent',
                        color:
                          index === slashIndex ? 'var(--accent)' : 'var(--ink)',
                      }}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setSlashActive(index)}
                      onClick={() => selectSlashItem(item)}
                    >
                      <span className="truncate font-medium">/{item.name}</span>
                      {item.description && (
                        <span
                          className="truncate text-xs"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {item.description}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )
            })}
          </div>
        )}
        {mention !== null &&
          (suggestions.length > 0 || mentionSettled) && (
            <div
              ref={mentionMenuRef}
              className="absolute inset-x-0 bottom-full z-20 mb-[var(--space-1)] max-h-[280px] overflow-y-auto rounded-[var(--radius-md)] border p-[var(--space-1)] shadow-lg"
              style={{
                borderColor: 'var(--edge)',
                backgroundColor: 'var(--surface)',
                boxShadow: '0 8px 24px var(--shadow)',
              }}
              role="listbox"
              aria-label="Workspace files"
            >
              {suggestions.length > 0 ? (
                suggestions.map((path, index) => (
                  <button
                    key={path}
                    type="button"
                    role="option"
                    data-mention-index={index}
                    aria-selected={index === activeIndex}
                    className="block w-full truncate rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                    style={{
                      backgroundColor:
                        index === activeIndex
                          ? 'var(--accent-soft)'
                          : 'transparent',
                      color:
                        index === activeIndex ? 'var(--accent)' : 'var(--ink)',
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => selectSuggestion(path)}
                  >
                    {path}
                  </button>
                ))
              ) : (
                <p
                  role="status"
                  className="px-[var(--space-2)] py-[var(--space-1)] text-sm"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  No workspace files found
                </p>
              )}
            </div>
          )}
        <textarea
          ref={textareaRef}
          className="max-h-[200px] w-full resize-none overflow-y-hidden border-0 bg-transparent p-0 text-base outline-none"
          rows={1}
          placeholder="Ask anything…"
          aria-label="Message draft"
          value={draft}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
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
      <div className="mt-[var(--space-2)] flex items-end justify-between gap-[var(--space-2)]">
        <div className="flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
          <div ref={promptMenuRef} className="relative">
            <button
              type="button"
              aria-label="Prompts"
              title="Prompts"
              className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-xs"
              style={{
                backgroundColor: promptMenuOpen
                  ? 'var(--accent-soft)'
                  : 'transparent',
                color: promptMenuOpen ? 'var(--accent)' : 'var(--ink-muted)',
              }}
              onClick={() =>
                promptMenuOpen ? closePromptMenu() : openPromptMenu()
              }
            >
              Prompts
            </button>
            {promptMenuOpen && (
              <div
                className="absolute bottom-full left-0 z-30 mb-[var(--space-1)] max-h-[360px] w-[280px] overflow-y-auto rounded-[var(--radius-md)] border p-[var(--space-2)] shadow-lg"
                style={{
                  borderColor: 'var(--edge)',
                  backgroundColor: 'var(--surface)',
                  boxShadow: '0 8px 24px var(--shadow)',
                }}
                role="dialog"
                aria-label="Prompt library"
              >
                {variablePrompt ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault()
                      const variables = extractTemplateVariables(
                        variablePrompt.body,
                      )
                      if (
                        variables.some(
                          (name) => (variableValues[name] ?? '').trim() === '',
                        )
                      ) {
                        return
                      }
                      insertRenderedPrompt(
                        renderTemplate(variablePrompt.body, variableValues),
                      )
                    }}
                  >
                    <div
                      role="heading"
                      aria-level={3}
                      className="mb-[var(--space-1)] text-xs font-medium uppercase"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      {variablePrompt.title}
                    </div>
                    {extractTemplateVariables(variablePrompt.body).map(
                      (name) => (
                        <label
                          key={name}
                          className="mb-[var(--space-2)] block text-xs"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          <span>{name}</span>
                          <input
                            type="text"
                            aria-label={`Value for ${name}`}
                            className="mt-[var(--space-1)] w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none"
                            style={{
                              borderColor: 'var(--edge)',
                              backgroundColor: 'var(--surface)',
                              color: 'var(--ink)',
                            }}
                            value={variableValues[name] ?? ''}
                            onChange={(event) =>
                              setVariableValues((values) => ({
                                ...values,
                                [name]: event.target.value,
                              }))
                            }
                          />
                        </label>
                      ),
                    )}
                    <div className="flex items-center justify-end gap-[var(--space-2)]">
                      <button
                        type="button"
                        className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-xs"
                        style={{ color: 'var(--ink-muted)' }}
                        onClick={() => {
                          setVariablePrompt(null)
                          setVariableValues({})
                        }}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="shell-button text-xs disabled:cursor-not-allowed disabled:opacity-40"
                        style={{ color: 'var(--accent)' }}
                        disabled={extractTemplateVariables(
                          variablePrompt.body,
                        ).some(
                          (name) =>
                            (variableValues[name] ?? '').trim() === '',
                        )}
                      >
                        Insert prompt
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    {prompts.length > 0 && (
                      <div
                        className="mb-[var(--space-2)]"
                        role="group"
                        aria-label="Saved prompts"
                      >
                        {prompts.map((template) => (
                          <div
                            key={template.id}
                            className="flex items-center gap-[var(--space-1)]"
                          >
                            <button
                              type="button"
                              className="min-w-0 flex-1 truncate rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-left text-sm"
                              style={{ color: 'var(--ink)' }}
                              onClick={() => choosePrompt(template)}
                            >
                              {template.title}
                            </button>
                            <button
                              type="button"
                              aria-label={`Edit prompt ${template.title}`}
                              className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[var(--space-1)] text-xs"
                              style={{ color: 'var(--ink-muted)' }}
                              onClick={() => startEditPrompt(template)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete prompt ${template.title}`}
                              className="rounded-[var(--radius-sm)] px-[var(--space-1)] py-[var(--space-1)] text-xs"
                              style={{ color: 'var(--ink-muted)' }}
                              onClick={() => removePrompt(template.id)}
                            >
                              Delete
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    <div
                      className="border-t pt-[var(--space-2)]"
                      style={{ borderColor: 'var(--edge)' }}
                    >
                      <div
                        role="heading"
                        aria-level={3}
                        className="mb-[var(--space-1)] text-xs font-medium uppercase"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        Save current draft as prompt
                      </div>
                      <input
                        type="text"
                        aria-label="Prompt title"
                        placeholder="Title"
                        className="mb-[var(--space-2)] w-full rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none"
                        style={{
                          borderColor: 'var(--edge)',
                          backgroundColor: 'var(--surface)',
                          color: 'var(--ink)',
                        }}
                        value={promptTitle}
                        onChange={(event) => setPromptTitle(event.target.value)}
                      />
                      {editingPromptId && (
                        <textarea
                          aria-label="Prompt body"
                          rows={3}
                          className="mb-[var(--space-2)] w-full resize-none rounded-[var(--radius-sm)] border px-[var(--space-2)] py-[var(--space-1)] text-sm outline-none"
                          style={{
                            borderColor: 'var(--edge)',
                            backgroundColor: 'var(--surface)',
                            color: 'var(--ink)',
                          }}
                          value={promptBody}
                          onChange={(event) =>
                            setPromptBody(event.target.value)
                          }
                        />
                      )}
                      <div className="flex items-center justify-end gap-[var(--space-2)]">
                        {editingPromptId && (
                          <button
                            type="button"
                            className="rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-1)] text-xs"
                            style={{ color: 'var(--ink-muted)' }}
                            onClick={resetPromptForm}
                          >
                            Cancel
                          </button>
                        )}
                        <button
                          type="button"
                          className="shell-button text-xs disabled:cursor-not-allowed disabled:opacity-40"
                          style={{ color: 'var(--accent)' }}
                          disabled={
                            promptTitle.trim() === '' ||
                            (editingPromptId
                              ? promptBody.trim() === ''
                              : draft.trim() === '')
                          }
                          onClick={savePrompt}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
          {toolbar}
        </div>
        <div
          data-composer-right-rail
          className="flex shrink-0 items-center justify-end gap-[var(--space-2)]"
        >
          {ringUsage && (
            <ContextRing
              used={ringUsage.used}
              limit={ringUsage.limit}
              segments={ringUsage.segments}
              compacted={contextUsage?.compacted}
              onCompact={onCompact}
              compactDisabled={compactDisabled}
              compacting={compacting}
            />
          )}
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
          <button
            type="button"
            className="shell-button disabled:cursor-not-allowed disabled:opacity-40"
            style={{ color: 'var(--accent)' }}
            onClick={() => void handleEnhance()}
            disabled={enhanceDisabled}
            title="Enhance prompt — rewrite the draft before sending"
          >
            {enhancing ? 'Enhancing…' : '✦ Enhance'}
          </button>
          {streaming ? (
            <button
              type="button"
              aria-label="Stop generating"
              title="Stop generating"
              className="flex h-8 w-8 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-40"
              style={{
                backgroundColor: 'var(--ink)',
                color: 'var(--on-accent)',
              }}
              onClick={onStop}
            >
              <SquareIcon className="h-3.5 w-3.5" />
            </button>
          ) : (
            <button
              type="button"
              aria-label="Send"
              title="Send"
              className="flex h-8 w-8 items-center justify-center rounded-full disabled:cursor-not-allowed disabled:opacity-40"
              style={{
                backgroundColor: 'var(--ink)',
                color: 'var(--on-accent)',
              }}
              onClick={send}
              disabled={disabled || draft.trim() === ''}
            >
              <ArrowUpIcon />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
